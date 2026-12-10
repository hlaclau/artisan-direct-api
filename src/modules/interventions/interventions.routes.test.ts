import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from '../../app.ts'
import { db } from '../../db/index.ts'
import { trade, user, workerProfile } from '../../db/schema.ts'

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
  const email = `intervention-${role}-${crypto.randomUUID()}@example.com`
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

const payload = (overrides: Record<string, unknown> = {}) => ({
  tradeId,
  title: 'Fuite sous évier',
  description: "L'eau coule sous l'évier depuis ce matin",
  urgency: 'urgent',
  address: { street: '12 rue de la République', postalCode: '69001', city: 'Lyon' },
  ...overrides,
})

const createDraft = async (cookie: string, overrides: Record<string, unknown> = {}) => {
  const res = await call(cookie, 'POST', '/api/interventions', payload(overrides))
  expect(res.status).toBe(201)
  return (await res.json()) as { id: string; status: string }
}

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

describe('GET /api/trades', () => {
  it('lists the seeded trades for a signed-in user', async () => {
    const { cookie } = await createSession('customer')
    const res = await call(cookie, 'GET', '/api/trades')
    const body = (await res.json()) as { data: { slug: string }[] }

    expect(res.status).toBe(200)
    expect(body.data.map((t) => t.slug)).toContain('plumber')
  })

  it('rejects anonymous callers', async () => {
    expect((await call(null, 'GET', '/api/trades')).status).toBe(401)
  })
})

describe('POST /api/interventions', () => {
  it('creates a draft for a customer', async () => {
    const { cookie } = await createSession('customer')
    const res = await call(cookie, 'POST', '/api/interventions', payload())
    const body = (await res.json()) as Record<string, unknown>

    expect(res.status).toBe(201)
    expect(res.headers.get('location')).toBe(`/api/interventions/${body.id}`)
    expect(body).toMatchObject({
      tradeId,
      title: 'Fuite sous évier',
      urgency: 'urgent',
      status: 'draft',
      address: { city: 'Lyon', latitude: null, longitude: null },
    })
  })

  it('defaults the urgency to normal', async () => {
    const { cookie } = await createSession('customer')
    const res = await call(cookie, 'POST', '/api/interventions', payload({ urgency: undefined }))
    expect(((await res.json()) as { urgency: string }).urgency).toBe('normal')
  })

  it('rejects an invalid body', async () => {
    const { cookie } = await createSession('customer')
    const short = await call(cookie, 'POST', '/api/interventions', payload({ title: 'ab' }))
    const badPostalCode = await call(
      cookie,
      'POST',
      '/api/interventions',
      payload({ address: { street: 'rue', postalCode: '690', city: 'Lyon' } }),
    )
    expect(short.status).toBe(400)
    expect(badPostalCode.status).toBe(400)
  })

  it('answers 404 for an unknown trade', async () => {
    const { cookie } = await createSession('customer')
    const res = await call(cookie, 'POST', '/api/interventions', payload({ tradeId: 'nope' }))
    expect(res.status).toBe(404)
  })

  it('rejects anonymous callers and workers', async () => {
    const worker = await createSession('worker')
    expect((await call(null, 'POST', '/api/interventions', payload())).status).toBe(401)
    expect((await call(worker.cookie, 'POST', '/api/interventions', payload())).status).toBe(403)
  })
})

describe('GET /api/interventions', () => {
  it("lists only the customer's own interventions, filtered by status", async () => {
    const mine = await createSession('customer')
    const other = await createSession('customer')
    await createDraft(mine.cookie)
    await createDraft(mine.cookie)
    await createDraft(other.cookie)

    const all = (await (await call(mine.cookie, 'GET', '/api/interventions')).json()) as {
      data: unknown[]
      meta: { total: number; page: number; pageSize: number }
    }
    const submitted = (await (
      await call(mine.cookie, 'GET', '/api/interventions?status=submitted')
    ).json()) as { data: unknown[] }
    const paged = (await (
      await call(mine.cookie, 'GET', '/api/interventions?pageSize=1&page=2')
    ).json()) as { data: unknown[]; meta: { total: number } }

    expect(all.data).toHaveLength(2)
    expect(all.meta).toEqual({ page: 1, pageSize: 20, total: 2 })
    expect(submitted.data).toHaveLength(0)
    expect(paged.data).toHaveLength(1)
    expect(paged.meta.total).toBe(2)
  })

  it('shows an artisan only the requests submitted to them', async () => {
    const customer = await createSession('customer')
    const worker = await approvedWorker()
    const otherWorker = await approvedWorker()
    const sent = await createDraft(customer.cookie)
    await createDraft(customer.cookie)
    await call(customer.cookie, 'POST', `/api/interventions/${sent.id}/submissions`, {
      artisanIds: [worker.workerId],
    })

    const list = async (cookie: string) =>
      (await (await call(cookie, 'GET', '/api/interventions')).json()) as {
        data: { id: string; status: string }[]
      }

    const seen = await list(worker.cookie)
    expect(seen.data.map((i) => i.id)).toEqual([sent.id])
    expect(seen.data[0]!.status).toBe('submitted')
    expect((await list(otherWorker.cookie)).data).toEqual([])
  })

  it('rejects anonymous callers', async () => {
    expect((await call(null, 'GET', '/api/interventions')).status).toBe(401)
  })
})

describe('GET /api/interventions/artisans', () => {
  it('lists approved artisans with a complete profile only', async () => {
    const customer = await createSession('customer')
    const complete = await approvedWorker()
    const incomplete = await approvedWorker()
    await db
      .update(workerProfile)
      .set({
        companyName: 'Dupont Plomberie',
        siret: Array.from({ length: 14 }, () => Math.floor(Math.random() * 10)).join(''),
        phone: '0612345678',
        address: '12 rue de la République',
        postalCode: '69001',
        city: 'Lyon',
        departureAddress: '12 rue de la République',
        departurePostalCode: '69001',
        departureCity: 'Lyon',
      })
      .where(eq(workerProfile.id, complete.workerId))

    const res = await call(customer.cookie, 'GET', '/api/interventions/artisans')
    const body = (await res.json()) as { data: { id: string; companyName: string; city: string }[] }
    const ids = body.data.map((a) => a.id)

    expect(res.status).toBe(200)
    expect(ids).toContain(complete.workerId)
    expect(ids).not.toContain(incomplete.workerId)
    expect(body.data.find((a) => a.id === complete.workerId)).toMatchObject({
      companyName: 'Dupont Plomberie',
      city: 'Lyon',
    })
  })

  it('is reserved to customers', async () => {
    const worker = await createSession('worker')
    expect((await call(null, 'GET', '/api/interventions/artisans')).status).toBe(401)
    expect((await call(worker.cookie, 'GET', '/api/interventions/artisans')).status).toBe(403)
  })
})

describe('GET /api/interventions/:id', () => {
  it('returns the intervention to its owner and 404 when unknown', async () => {
    const { cookie } = await createSession('customer')
    const draft = await createDraft(cookie)

    expect((await call(cookie, 'GET', `/api/interventions/${draft.id}`)).status).toBe(200)
    expect((await call(cookie, 'GET', '/api/interventions/unknown')).status).toBe(404)
  })

  it("forbids another customer or an artisan it wasn't sent to", async () => {
    const owner = await createSession('customer')
    const stranger = await createSession('customer')
    const worker = await approvedWorker()
    const draft = await createDraft(owner.cookie)

    expect((await call(stranger.cookie, 'GET', `/api/interventions/${draft.id}`)).status).toBe(403)
    expect((await call(worker.cookie, 'GET', `/api/interventions/${draft.id}`)).status).toBe(403)
  })

  it('lets a targeted artisan read it', async () => {
    const owner = await createSession('customer')
    const worker = await approvedWorker()
    const draft = await createDraft(owner.cookie)
    await call(owner.cookie, 'POST', `/api/interventions/${draft.id}/submissions`, {
      artisanIds: [worker.workerId],
    })

    expect((await call(worker.cookie, 'GET', `/api/interventions/${draft.id}`)).status).toBe(200)
  })
})

describe('PATCH /api/interventions/:id', () => {
  it('updates a draft partially', async () => {
    const { cookie } = await createSession('customer')
    const draft = await createDraft(cookie)
    const res = await call(cookie, 'PATCH', `/api/interventions/${draft.id}`, {
      title: 'Fuite sous le lavabo',
      address: { street: '1 place Bellecour', postalCode: '69002', city: 'Lyon' },
    })
    const body = (await res.json()) as { title: string; urgency: string; address: { city: string } }

    expect(res.status).toBe(200)
    expect(body.title).toBe('Fuite sous le lavabo')
    expect(body.urgency).toBe('urgent')
    expect(body.address).toMatchObject({ street: '1 place Bellecour', postalCode: '69002' })
  })

  it('rejects an empty body', async () => {
    const { cookie } = await createSession('customer')
    const draft = await createDraft(cookie)
    expect((await call(cookie, 'PATCH', `/api/interventions/${draft.id}`, {})).status).toBe(400)
  })

  it('refuses once submitted, for strangers, and for unknown ids', async () => {
    const owner = await createSession('customer')
    const stranger = await createSession('customer')
    const worker = await approvedWorker()
    const draft = await createDraft(owner.cookie)

    expect(
      (await call(stranger.cookie, 'PATCH', `/api/interventions/${draft.id}`, { title: 'Hello' }))
        .status,
    ).toBe(403)
    expect(
      (await call(owner.cookie, 'PATCH', '/api/interventions/unknown', { title: 'Hello' })).status,
    ).toBe(404)

    await call(owner.cookie, 'POST', `/api/interventions/${draft.id}/submissions`, {
      artisanIds: [worker.workerId],
    })
    expect(
      (await call(owner.cookie, 'PATCH', `/api/interventions/${draft.id}`, { title: 'Hello' }))
        .status,
    ).toBe(409)
  })
})

describe('DELETE /api/interventions/:id', () => {
  it('deletes a draft', async () => {
    const { cookie } = await createSession('customer')
    const draft = await createDraft(cookie)

    expect((await call(cookie, 'DELETE', `/api/interventions/${draft.id}`)).status).toBe(204)
    expect((await call(cookie, 'GET', `/api/interventions/${draft.id}`)).status).toBe(404)
  })

  it('refuses once submitted and for strangers', async () => {
    const owner = await createSession('customer')
    const stranger = await createSession('customer')
    const worker = await approvedWorker()
    const draft = await createDraft(owner.cookie)

    expect((await call(stranger.cookie, 'DELETE', `/api/interventions/${draft.id}`)).status).toBe(
      403,
    )
    await call(owner.cookie, 'POST', `/api/interventions/${draft.id}/submissions`, {
      artisanIds: [worker.workerId],
    })
    expect((await call(owner.cookie, 'DELETE', `/api/interventions/${draft.id}`)).status).toBe(409)
  })
})

describe('POST /api/interventions/:id/submissions', () => {
  it('sends a draft to several artisans and moves it to submitted', async () => {
    const owner = await createSession('customer')
    const first = await approvedWorker()
    const second = await approvedWorker()
    const draft = await createDraft(owner.cookie)

    const res = await call(owner.cookie, 'POST', `/api/interventions/${draft.id}/submissions`, {
      artisanIds: [first.workerId, second.workerId],
    })
    const body = (await res.json()) as { data: { artisanId: string; status: string }[] }

    expect(res.status).toBe(201)
    expect(body.data.map((s) => s.artisanId).sort()).toEqual(
      [first.workerId, second.workerId].sort(),
    )
    expect(body.data.every((s) => s.status === 'pending')).toBe(true)

    const after = (await (
      await call(owner.cookie, 'GET', `/api/interventions/${draft.id}`)
    ).json()) as {
      status: string
    }
    expect(after.status).toBe('submitted')
  })

  it('answers 409 when sent twice', async () => {
    const owner = await createSession('customer')
    const worker = await approvedWorker()
    const draft = await createDraft(owner.cookie)
    const send = () =>
      call(owner.cookie, 'POST', `/api/interventions/${draft.id}/submissions`, {
        artisanIds: [worker.workerId],
      })

    expect((await send()).status).toBe(201)
    expect((await send()).status).toBe(409)
  })

  it('answers 404 for an unknown or not yet approved artisan and keeps the draft', async () => {
    const owner = await createSession('customer')
    const pending = await createSession('worker')
    const [pendingProfile] = await db
      .select({ id: workerProfile.id })
      .from(workerProfile)
      .where(eq(workerProfile.userId, pending.userId))
    const draft = await createDraft(owner.cookie)

    const unknown = await call(owner.cookie, 'POST', `/api/interventions/${draft.id}/submissions`, {
      artisanIds: ['nope'],
    })
    const notApproved = await call(
      owner.cookie,
      'POST',
      `/api/interventions/${draft.id}/submissions`,
      { artisanIds: [pendingProfile!.id] },
    )
    const after = (await (
      await call(owner.cookie, 'GET', `/api/interventions/${draft.id}`)
    ).json()) as {
      status: string
    }

    expect(unknown.status).toBe(404)
    expect(notApproved.status).toBe(404)
    expect(after.status).toBe('draft')
  })

  it('validates the artisan count', async () => {
    const owner = await createSession('customer')
    const draft = await createDraft(owner.cookie)
    const url = `/api/interventions/${draft.id}/submissions`

    expect((await call(owner.cookie, 'POST', url, { artisanIds: [] })).status).toBe(400)
    expect(
      (await call(owner.cookie, 'POST', url, { artisanIds: ['a', 'b', 'c', 'd', 'e', 'f'] }))
        .status,
    ).toBe(400)
  })

  it('forbids strangers', async () => {
    const owner = await createSession('customer')
    const stranger = await createSession('customer')
    const worker = await approvedWorker()
    const draft = await createDraft(owner.cookie)

    const res = await call(stranger.cookie, 'POST', `/api/interventions/${draft.id}/submissions`, {
      artisanIds: [worker.workerId],
    })
    expect(res.status).toBe(403)
  })
})
