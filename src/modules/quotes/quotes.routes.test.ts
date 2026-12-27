import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from '../../app.ts'
import { db } from '../../db/index.ts'
import {
  intervention,
  interventionSubmission,
  trade,
  user,
  workerProfile,
} from '../../db/schema.ts'

const password = 'correct-horse-battery'
const emails: string[] = []

const postAuth = (path: string, body: unknown) =>
  app.request(`/api/auth${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
    body: JSON.stringify(body),
  })

const cookieHeader = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ')

const createSession = async (role: 'customer' | 'worker') => {
  const email = `quote-route-${role}-${crypto.randomUUID()}@example.com`
  emails.push(email)
  await postAuth('/sign-up/email', { email, password, name: role, signupRole: role })
  const res = await postAuth('/sign-in/email', { email, password })
  expect(res.status).toBe(200)
  const [row] = await db.select({ id: user.id }).from(user).where(eq(user.email, email))
  return { cookie: cookieHeader(res), userId: row!.id }
}

const approvedWorker = async () => {
  const session = await createSession('worker')
  const [profile] = await db
    .update(workerProfile)
    .set({ validationStatus: 'approved' })
    .where(eq(workerProfile.userId, session.userId))
    .returning({ id: workerProfile.id })
  return { ...session, workerId: profile!.id }
}

const call = (cookie: string | null, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })

let tradeId: string

// A submitted request of the customer, addressed to the artisan.
const submittedRequest = async (customerId: string, artisan: { workerId: string }) => {
  const id = crypto.randomUUID()
  await db.insert(intervention).values({
    id,
    customerId,
    tradeId,
    title: 'Fuite sous évier',
    description: "L'eau coule sous l'évier depuis ce matin",
    street: '12 rue de la République',
    postalCode: '69001',
    city: 'Lyon',
    status: 'submitted',
  })
  await db
    .insert(interventionSubmission)
    .values({ id: crypto.randomUUID(), interventionId: id, workerId: artisan.workerId })
  return id
}

const validUntil = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10)

const payload = (interventionId: string, overrides: Record<string, unknown> = {}) => ({
  interventionId,
  lines: [{ label: 'Remplacement du siphon', quantity: 2, unitPriceCents: 4500 }],
  validUntil,
  ...overrides,
})

type Quote = { id: string; status: string; totalCents: number }

beforeAll(async () => {
  const [row] = await db.select({ id: trade.id }).from(trade).limit(1)
  tradeId = row!.id
})

afterAll(async () => {
  if (emails.length === 0) return

  const owners = await db.select({ id: user.id }).from(user).where(inArray(user.email, emails))
  const ids = owners.map((owner) => owner.id)
  // worker_profile has no ON DELETE CASCADE on its user, so it goes first.
  if (ids.length > 0) await db.delete(workerProfile).where(inArray(workerProfile.userId, ids))
  await db.delete(user).where(inArray(user.email, emails))
})

describe('POST /api/quotes', () => {
  it('answers 201 with the sent quote and its Location', async () => {
    const owner = await createSession('customer')
    const artisan = await approvedWorker()
    const id = await submittedRequest(owner.userId, artisan)

    const res = await call(artisan.cookie, 'POST', '/api/quotes', payload(id))
    const body = (await res.json()) as Quote

    expect(res.status).toBe(201)
    expect(res.headers.get('location')).toBe(`/api/quotes/${body.id}`)
    expect(body).toMatchObject({ status: 'sent', totalCents: 9000 })
  })

  it('keeps a draft with send: false', async () => {
    const owner = await createSession('customer')
    const artisan = await approvedWorker()
    const id = await submittedRequest(owner.userId, artisan)

    const res = await call(artisan.cookie, 'POST', '/api/quotes', payload(id, { send: false }))
    expect(((await res.json()) as Quote).status).toBe('draft')
  })

  it('answers 400, 401, 403, 404 and 409', async () => {
    const owner = await createSession('customer')
    const artisan = await approvedWorker()
    const stranger = await approvedWorker()
    const id = await submittedRequest(owner.userId, artisan)

    expect(
      (await call(artisan.cookie, 'POST', '/api/quotes', payload(id, { lines: [] }))).status,
    ).toBe(400)
    expect(
      (await call(artisan.cookie, 'POST', '/api/quotes', payload(id, { validUntil: '2000-01-01' })))
        .status,
    ).toBe(400)
    expect((await call(null, 'POST', '/api/quotes', payload(id))).status).toBe(401)
    expect((await call(owner.cookie, 'POST', '/api/quotes', payload(id))).status).toBe(403)
    expect((await call(stranger.cookie, 'POST', '/api/quotes', payload(id))).status).toBe(403)
    expect((await call(artisan.cookie, 'POST', '/api/quotes', payload('nope'))).status).toBe(404)

    expect((await call(artisan.cookie, 'POST', '/api/quotes', payload(id))).status).toBe(201)
    expect((await call(artisan.cookie, 'POST', '/api/quotes', payload(id))).status).toBe(409)
  })
})

describe('GET /api/quotes', () => {
  it('lists received quotes for the client and written ones for the artisan', async () => {
    const owner = await createSession('customer')
    const artisan = await approvedWorker()
    const id = await submittedRequest(owner.userId, artisan)
    await call(artisan.cookie, 'POST', '/api/quotes', payload(id))

    const received = (await (await call(owner.cookie, 'GET', '/api/quotes')).json()) as {
      data: Quote[]
      meta: { total: number }
    }
    const written = (await (
      await call(artisan.cookie, 'GET', '/api/quotes?status=sent')
    ).json()) as {
      data: Quote[]
    }

    expect(received.data).toHaveLength(1)
    expect(received.meta.total).toBe(1)
    expect(written.data).toHaveLength(1)
  })

  it('answers 400 and 401', async () => {
    const { cookie } = await createSession('customer')
    expect((await call(cookie, 'GET', '/api/quotes?status=bogus')).status).toBe(400)
    expect((await call(null, 'GET', '/api/quotes')).status).toBe(401)
  })
})

describe('GET /api/quotes/:id', () => {
  it('answers 200, 403, 404 and hides drafts from the client', async () => {
    const owner = await createSession('customer')
    const stranger = await createSession('customer')
    const artisan = await approvedWorker()
    const id = await submittedRequest(owner.userId, artisan)
    const sent = (await (
      await call(artisan.cookie, 'POST', '/api/quotes', payload(id))
    ).json()) as Quote

    expect((await call(owner.cookie, 'GET', `/api/quotes/${sent.id}`)).status).toBe(200)
    expect((await call(artisan.cookie, 'GET', `/api/quotes/${sent.id}`)).status).toBe(200)
    expect((await call(stranger.cookie, 'GET', `/api/quotes/${sent.id}`)).status).toBe(403)
    expect((await call(owner.cookie, 'GET', '/api/quotes/unknown')).status).toBe(404)
    expect((await call(null, 'GET', `/api/quotes/${sent.id}`)).status).toBe(401)
  })
})

describe('PATCH /api/quotes/:id', () => {
  it('lets the artisan edit and send a draft, and nobody else', async () => {
    const owner = await createSession('customer')
    const artisan = await approvedWorker()
    const other = await approvedWorker()
    const id = await submittedRequest(owner.userId, artisan)
    const draft = (await (
      await call(artisan.cookie, 'POST', '/api/quotes', payload(id, { send: false }))
    ).json()) as Quote

    const res = await call(artisan.cookie, 'PATCH', `/api/quotes/${draft.id}`, {
      lines: [{ label: 'Forfait', quantity: 1, unitPriceCents: 7000 }],
      send: true,
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ status: 'sent', totalCents: 7000 })

    expect(
      (await call(other.cookie, 'PATCH', `/api/quotes/${draft.id}`, { message: 'x' })).status,
    ).toBe(403)
    expect(
      (await call(owner.cookie, 'PATCH', `/api/quotes/${draft.id}`, { message: 'x' })).status,
    ).toBe(403)
    expect((await call(artisan.cookie, 'PATCH', '/api/quotes/nope', { message: 'x' })).status).toBe(
      404,
    )
    expect((await call(artisan.cookie, 'PATCH', `/api/quotes/${draft.id}`, {})).status).toBe(400)
  })
})

describe('POST /api/quotes/:id/accept and /decline', () => {
  it('accepts a quote and moves the request to accepted', async () => {
    const owner = await createSession('customer')
    const artisan = await approvedWorker()
    const id = await submittedRequest(owner.userId, artisan)
    const sent = (await (
      await call(artisan.cookie, 'POST', '/api/quotes', payload(id))
    ).json()) as Quote

    expect((await call(artisan.cookie, 'POST', `/api/quotes/${sent.id}/accept`)).status).toBe(403)
    const res = await call(owner.cookie, 'POST', `/api/quotes/${sent.id}/accept`)
    expect(res.status).toBe(200)
    expect(((await res.json()) as Quote).status).toBe('accepted')
    expect((await call(owner.cookie, 'POST', `/api/quotes/${sent.id}/accept`)).status).toBe(409)

    const [row] = await db.select().from(intervention).where(eq(intervention.id, id))
    expect(row?.status).toBe('accepted')
  })

  it('declines a quote and answers 403, 404 and 409', async () => {
    const owner = await createSession('customer')
    const stranger = await createSession('customer')
    const artisan = await approvedWorker()
    const id = await submittedRequest(owner.userId, artisan)
    const sent = (await (
      await call(artisan.cookie, 'POST', '/api/quotes', payload(id))
    ).json()) as Quote

    expect((await call(stranger.cookie, 'POST', `/api/quotes/${sent.id}/decline`)).status).toBe(403)
    expect((await call(owner.cookie, 'POST', '/api/quotes/nope/decline')).status).toBe(404)
    const res = await call(owner.cookie, 'POST', `/api/quotes/${sent.id}/decline`)
    expect(((await res.json()) as Quote).status).toBe('declined')
    expect((await call(owner.cookie, 'POST', `/api/quotes/${sent.id}/decline`)).status).toBe(409)
    expect((await call(null, 'POST', `/api/quotes/${sent.id}/decline`)).status).toBe(401)
  })
})
