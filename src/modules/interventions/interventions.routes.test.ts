import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from '../../app.ts'
import { db } from '../../db/index.ts'
import { intervention, trade, user, workerProfile } from '../../db/schema.ts'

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
  it('answers 201 with the draft and its Location', async () => {
    const { cookie } = await createSession('customer')
    const res = await call(cookie, 'POST', '/api/interventions', payload())
    const body = (await res.json()) as Record<string, unknown>

    expect(res.status).toBe(201)
    expect(res.headers.get('location')).toBe(`/api/interventions/${body.id}`)
    expect(body).toMatchObject({ tradeId, status: 'draft', urgency: 'urgent' })
  })

  it('defaults the urgency to normal', async () => {
    const { cookie } = await createSession('customer')
    const res = await call(cookie, 'POST', '/api/interventions', payload({ urgency: undefined }))
    expect(((await res.json()) as { urgency: string }).urgency).toBe('normal')
  })

  it('answers 400 for an invalid body', async () => {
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

  it('answers 401 without a session and 403 to a worker', async () => {
    const worker = await createSession('worker')
    expect((await call(null, 'POST', '/api/interventions', payload())).status).toBe(401)
    expect((await call(worker.cookie, 'POST', '/api/interventions', payload())).status).toBe(403)
  })
})

describe('GET /api/interventions', () => {
  it('answers a page for a customer and for a worker', async () => {
    const customer = await createSession('customer')
    const worker = await createSession('worker')
    await createDraft(customer.cookie)

    const mine = (await (await call(customer.cookie, 'GET', '/api/interventions')).json()) as {
      data: unknown[]
      meta: { total: number; page: number; pageSize: number }
    }
    const received = await call(worker.cookie, 'GET', '/api/interventions')

    expect(mine.data).toHaveLength(1)
    expect(mine.meta).toEqual({ page: 1, pageSize: 20, total: 1 })
    expect(received.status).toBe(200)
  })

  it('answers 400 for an invalid query', async () => {
    const { cookie } = await createSession('customer')
    expect((await call(cookie, 'GET', '/api/interventions?pageSize=0')).status).toBe(400)
    expect((await call(cookie, 'GET', '/api/interventions?status=bogus')).status).toBe(400)
  })

  it('answers 401 without a session', async () => {
    expect((await call(null, 'GET', '/api/interventions')).status).toBe(401)
  })

  it('lets an admin read every request but turns other roles away', async () => {
    const customer = await createSession('customer')
    const draft = await createDraft(customer.cookie)
    const admin = await createSession('customer')
    await db.update(user).set({ role: 'admin' }).where(eq(user.id, admin.userId))

    const list = await call(admin.cookie, 'GET', '/api/interventions?pageSize=100')
    const page = (await list.json()) as { data: { id: string }[] }
    expect(list.status).toBe(200)
    expect(page.data.some((item) => item.id === draft.id)).toBe(true)
    expect((await call(admin.cookie, 'GET', `/api/interventions/${draft.id}`)).status).toBe(200)

    await db.update(user).set({ role: 'guest' }).where(eq(user.id, admin.userId))
    expect((await call(admin.cookie, 'GET', '/api/interventions')).status).toBe(403)
  })
})

describe('GET /api/interventions/artisans', () => {
  it('answers the list to a customer', async () => {
    const customer = await createSession('customer')
    const res = await call(customer.cookie, 'GET', '/api/interventions/artisans')
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: unknown[] }).data).toBeInstanceOf(Array)
  })

  it('is reserved to customers', async () => {
    const worker = await createSession('worker')
    expect((await call(null, 'GET', '/api/interventions/artisans')).status).toBe(401)
    expect((await call(worker.cookie, 'GET', '/api/interventions/artisans')).status).toBe(403)
  })
})

describe('GET /api/interventions/:id', () => {
  it('answers 200, 404 and 403', async () => {
    const owner = await createSession('customer')
    const stranger = await createSession('customer')
    const draft = await createDraft(owner.cookie)

    expect((await call(owner.cookie, 'GET', `/api/interventions/${draft.id}`)).status).toBe(200)
    expect((await call(owner.cookie, 'GET', '/api/interventions/unknown')).status).toBe(404)
    expect((await call(stranger.cookie, 'GET', `/api/interventions/${draft.id}`)).status).toBe(403)
    expect((await call(null, 'GET', `/api/interventions/${draft.id}`)).status).toBe(401)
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
  it('answers 200 with the updated request', async () => {
    const { cookie } = await createSession('customer')
    const draft = await createDraft(cookie)
    const res = await call(cookie, 'PATCH', `/api/interventions/${draft.id}`, {
      title: 'Fuite sous le lavabo',
    })

    expect(res.status).toBe(200)
    expect(((await res.json()) as { title: string }).title).toBe('Fuite sous le lavabo')
  })

  it('answers 400 for an empty body', async () => {
    const { cookie } = await createSession('customer')
    const draft = await createDraft(cookie)
    expect((await call(cookie, 'PATCH', `/api/interventions/${draft.id}`, {})).status).toBe(400)
  })

  it('answers 403, 404 and 409', async () => {
    const owner = await createSession('customer')
    const stranger = await createSession('customer')
    const worker = await approvedWorker()
    const draft = await createDraft(owner.cookie)
    const patch = (cookie: string, id: string) =>
      call(cookie, 'PATCH', `/api/interventions/${id}`, { title: 'Hello' })

    expect((await patch(stranger.cookie, draft.id)).status).toBe(403)
    expect((await patch(owner.cookie, 'unknown')).status).toBe(404)
    await call(owner.cookie, 'POST', `/api/interventions/${draft.id}/submissions`, {
      artisanIds: [worker.workerId],
    })
    // Still editable while submitted, locked once accepted.
    expect((await patch(owner.cookie, draft.id)).status).toBe(200)
    await db.update(intervention).set({ status: 'accepted' }).where(eq(intervention.id, draft.id))
    expect((await patch(owner.cookie, draft.id)).status).toBe(409)
  })
})

describe('DELETE /api/interventions/:id', () => {
  it('answers 204 for a draft', async () => {
    const { cookie } = await createSession('customer')
    const draft = await createDraft(cookie)

    expect((await call(cookie, 'DELETE', `/api/interventions/${draft.id}`)).status).toBe(204)
    expect((await call(cookie, 'GET', `/api/interventions/${draft.id}`)).status).toBe(404)
  })

  it('answers 403, 404 and 409', async () => {
    const owner = await createSession('customer')
    const stranger = await createSession('customer')
    const worker = await approvedWorker()
    const draft = await createDraft(owner.cookie)

    expect((await call(stranger.cookie, 'DELETE', `/api/interventions/${draft.id}`)).status).toBe(
      403,
    )
    expect((await call(owner.cookie, 'DELETE', '/api/interventions/unknown')).status).toBe(404)
    await call(owner.cookie, 'POST', `/api/interventions/${draft.id}/submissions`, {
      artisanIds: [worker.workerId],
    })
    expect((await call(owner.cookie, 'DELETE', `/api/interventions/${draft.id}`)).status).toBe(409)
  })
})

describe('POST /api/interventions/:id/submissions', () => {
  it('answers 201 with one submission per artisan and a Location', async () => {
    const owner = await createSession('customer')
    const first = await approvedWorker()
    const second = await approvedWorker()
    const draft = await createDraft(owner.cookie)

    const res = await call(owner.cookie, 'POST', `/api/interventions/${draft.id}/submissions`, {
      artisanIds: [first.workerId, second.workerId],
    })
    const body = (await res.json()) as { data: { artisanId: string; status: string }[] }

    expect(res.status).toBe(201)
    expect(res.headers.get('location')).toBe(`/api/interventions/${draft.id}`)
    expect(body.data).toHaveLength(2)
    expect(body.data.every((s) => s.status === 'pending')).toBe(true)
  })

  it('answers 400 for a bad artisan count', async () => {
    const owner = await createSession('customer')
    const draft = await createDraft(owner.cookie)
    const url = `/api/interventions/${draft.id}/submissions`

    expect((await call(owner.cookie, 'POST', url, { artisanIds: [] })).status).toBe(400)
    expect(
      (await call(owner.cookie, 'POST', url, { artisanIds: ['a', 'b', 'c', 'd', 'e', 'f'] }))
        .status,
    ).toBe(400)
  })

  it('answers 403, 404 and 409', async () => {
    const owner = await createSession('customer')
    const stranger = await createSession('customer')
    const worker = await approvedWorker()
    const draft = await createDraft(owner.cookie)
    const send = (cookie: string, id: string, artisanIds: string[]) =>
      call(cookie, 'POST', `/api/interventions/${id}/submissions`, { artisanIds })

    expect((await send(stranger.cookie, draft.id, [worker.workerId])).status).toBe(403)
    expect((await send(owner.cookie, 'unknown', [worker.workerId])).status).toBe(404)
    expect((await send(owner.cookie, draft.id, ['nope'])).status).toBe(404)
    expect((await send(owner.cookie, draft.id, [worker.workerId])).status).toBe(201)
    expect((await send(owner.cookie, draft.id, [worker.workerId])).status).toBe(409)
  })
})

const sendTo = async (workerId: string) => {
  const owner = await createSession('customer')
  const draft = await createDraft(owner.cookie)
  await call(owner.cookie, 'POST', `/api/interventions/${draft.id}/submissions`, {
    artisanIds: [workerId],
  })
  return { owner, id: draft.id }
}

describe('POST /api/interventions/:id/cancel', () => {
  it('cancels, then answers 409 on a second attempt', async () => {
    const owner = await createSession('customer')
    const draft = await createDraft(owner.cookie)
    const url = `/api/interventions/${draft.id}/cancel`

    const res = await call(owner.cookie, 'POST', url)
    expect(res.status).toBe(200)
    expect(((await res.json()) as { status: string }).status).toBe('cancelled')
    expect((await call(owner.cookie, 'POST', url)).status).toBe(409)
  })

  it('answers 401, 403 and 404', async () => {
    const owner = await createSession('customer')
    const stranger = await createSession('customer')
    const worker = await approvedWorker()
    const draft = await createDraft(owner.cookie)
    const url = `/api/interventions/${draft.id}/cancel`

    expect((await call(null, 'POST', url)).status).toBe(401)
    expect((await call(stranger.cookie, 'POST', url)).status).toBe(403)
    expect((await call(worker.cookie, 'POST', url)).status).toBe(403)
    expect((await call(owner.cookie, 'POST', '/api/interventions/unknown/cancel')).status).toBe(404)
  })
})

describe.each(['accept', 'decline'] as const)('POST /api/interventions/:id/%s', (action) => {
  it('records the answer once', async () => {
    const worker = await approvedWorker()
    const { id } = await sendTo(worker.workerId)
    const url = `/api/interventions/${id}/${action}`

    const res = await call(worker.cookie, 'POST', url)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      interventionId: id,
      status: action === 'accept' ? 'accepted' : 'declined',
    })
    expect((await call(worker.cookie, 'POST', url)).status).toBe(409)
  })

  it('answers 409 on a cancelled request', async () => {
    const worker = await approvedWorker()
    const { owner, id } = await sendTo(worker.workerId)
    await call(owner.cookie, 'POST', `/api/interventions/${id}/cancel`)
    expect((await call(worker.cookie, 'POST', `/api/interventions/${id}/${action}`)).status).toBe(
      409,
    )
  })

  it('answers 401, 403 and 404', async () => {
    const worker = await approvedWorker()
    const other = await approvedWorker()
    const { owner, id } = await sendTo(worker.workerId)
    const url = `/api/interventions/${id}/${action}`

    expect((await call(null, 'POST', url)).status).toBe(401)
    expect((await call(owner.cookie, 'POST', url)).status).toBe(403)
    expect((await call(other.cookie, 'POST', url)).status).toBe(403)
    expect((await call(worker.cookie, 'POST', `/api/interventions/unknown/${action}`)).status).toBe(
      404,
    )
  })
})
