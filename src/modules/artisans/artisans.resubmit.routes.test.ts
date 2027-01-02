import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from '../../app.ts'
import { db } from '../../db/index.ts'
import { user, workerProfile } from '../../db/schema.ts'
import type { Role } from '../../middlewares/require-role.ts'

// ADP-118: after a rejection the artisan corrects the profile (PUT /me) and asks for a new
// validation (POST /me/resubmit). Only the admin decides again.

const password = 'correct-horse-battery'
const emails: string[] = []
const reason = 'Documents illisibles'

const postAuth = (path: string, body: unknown) =>
  app.request(`/api/auth${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost:3000',
    },
    body: JSON.stringify(body),
  })

const cookieHeader = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ')

const createSessionCookie = async (role: Role) => {
  const email = `artisan-resubmit-${role}-${crypto.randomUUID()}@example.com`
  emails.push(email)

  await postAuth('/sign-up/email', {
    email,
    password,
    name: role,
    signupRole: role === 'admin' ? 'customer' : role,
  })
  if (role === 'admin') {
    await db.update(user).set({ role }).where(eq(user.email, email))
  }

  const res = await postAuth('/sign-in/email', { email, password })
  expect(res.status).toBe(200)

  const [row] = await db.select({ id: user.id }).from(user).where(eq(user.email, email))
  return { cookie: cookieHeader(res), userId: row!.id }
}

const siret = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(14)), (byte) => String(byte % 10)).join('')

// Tests share one database: the tag in the company name isolates our artisans in the search
const newTag = () => `t${crypto.randomUUID().slice(0, 8)}`

const payload = (overrides: Record<string, unknown> = {}) => ({
  companyName: 'Dupont Plomberie',
  siret: siret(),
  phone: '0612345678',
  description: 'Plombier depuis 15 ans',
  address: '12 rue de la République',
  postalCode: '69001',
  city: 'Lyon',
  country: 'France',
  departureAddress: '12 rue de la République',
  departurePostalCode: '69001',
  departureCity: 'Lyon',
  departureLatitude: 45.767,
  departureLongitude: 4.836,
  serviceRadiusKm: 30,
  ...overrides,
})

const call = async (
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  cookie?: string,
  body?: unknown,
) =>
  app.request(path, {
    method,
    headers: {
      origin: 'http://localhost:3000',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

const resubmit = (cookie?: string) => call('POST', '/api/artisans/me/resubmit', cookie)
const getMe = (cookie: string) => call('GET', '/api/artisans/me', cookie)
const putMe = (cookie: string, body: unknown) => call('PUT', '/api/artisans/me', cookie, body)

const findProfile = async (userId: string) => {
  const [row] = await db.select().from(workerProfile).where(eq(workerProfile.userId, userId))
  return row!
}

const setStatus = (
  userId: string,
  validationStatus: 'pending' | 'approved' | 'rejected',
  validationReason: string | null = null,
) =>
  db
    .update(workerProfile)
    .set({ validationStatus, validationReason })
    .where(eq(workerProfile.userId, userId))

// A worker with a complete profile, rejected by default
const createWorker = async (
  overrides: Record<string, unknown> = {},
  status: 'pending' | 'approved' | 'rejected' = 'rejected',
) => {
  const worker = await createSessionCookie('worker')
  const body = payload(overrides)
  const res = await call('POST', '/api/artisans', worker.cookie, body)
  expect(res.status).toBe(201)
  const { id } = (await res.json()) as { id: string }
  if (status !== 'pending') {
    await setStatus(worker.userId, status, status === 'rejected' ? reason : null)
  }
  return { ...worker, id, body }
}

type Artisan = {
  id: string
  userId: string
  phone: string
  validationStatus: string
  validationReason: string | null
  updatedAt: string
}

const sessions = {} as Record<'customer' | 'admin', { cookie: string; userId: string }>

const adminList = async (status: 'pending' | 'approved' | 'rejected') => {
  const res = await call('GET', `/api/admin/artisans?status=${status}`, sessions.admin.cookie)
  expect(res.status).toBe(200)
  return ((await res.json()) as Artisan[]).map((artisan) => artisan.id)
}

const adminApprove = (id: string) =>
  call('POST', `/api/admin/artisans/${id}/approve`, sessions.admin.cookie)

const adminReject = (id: string, why: string) =>
  call('POST', `/api/admin/artisans/${id}/reject`, sessions.admin.cookie, { reason: why })

// What the public sees: the search results and the public profile
const searchIds = async (tag: string) => {
  const res = await call('GET', `/api/artisans?${new URLSearchParams({ q: tag })}`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { data: { id: string }[] }).data.map((artisan) => artisan.id)
}

const publicProfileStatus = async (id: string) => (await call('GET', `/api/artisans/${id}`)).status

beforeAll(async () => {
  sessions.customer = await createSessionCookie('customer')
  sessions.admin = await createSessionCookie('admin')
})

afterAll(async () => {
  if (emails.length === 0) return

  const owners = await db.select({ id: user.id }).from(user).where(inArray(user.email, emails))
  const ids = owners.map((owner) => owner.id)

  if (ids.length === 0) return

  await db.delete(workerProfile).where(inArray(workerProfile.userId, ids))
  await db.delete(user).where(inArray(user.id, ids))
})

describe('POST /api/artisans/me/resubmit', () => {
  it('returns 401 without a session cookie', async () => {
    const res = await resubmit()

    expect(res.status).toBe(401)
  })

  it('returns 403 when the role is not worker', async () => {
    const [customer, admin] = await Promise.all([
      resubmit(sessions.customer.cookie),
      resubmit(sessions.admin.cookie),
    ])

    expect(customer.status).toBe(403)
    expect(admin.status).toBe(403)
  })

  it('returns 404 when the worker has no profile', async () => {
    const worker = await createSessionCookie('worker')
    await db.delete(workerProfile).where(eq(workerProfile.userId, worker.userId))

    const res = await resubmit(worker.cookie)

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ message: 'Artisan profile not found' })
  })

  it.each(['pending', 'rejected'] as const)(
    'returns 404 and changes nothing while the initial profile is incomplete (%s)',
    async (status) => {
      const worker = await createSessionCookie('worker')
      await setStatus(worker.userId, status, status === 'rejected' ? reason : null)
      const before = await findProfile(worker.userId)

      const res = await resubmit(worker.cookie)

      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ message: 'Artisan profile not found' })
      expect(await findProfile(worker.userId)).toEqual(before)
    },
  )

  it.each(['pending', 'approved'] as const)(
    'returns 409 and changes nothing when the profile is %s',
    async (status) => {
      const worker = await createWorker({}, status)
      const before = await findProfile(worker.userId)

      const res = await resubmit(worker.cookie)

      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({ message: 'Only a rejected profile can be resubmitted' })
      // The whole row, updatedAt included: the conditional update matched nothing
      expect(await findProfile(worker.userId)).toEqual(before)
    },
  )

  it('puts a rejected profile back to pending and clears the reason', async () => {
    const worker = await createWorker()
    const before = await findProfile(worker.userId)
    expect(before).toMatchObject({ validationStatus: 'rejected', validationReason: reason })

    const res = await resubmit(worker.cookie)
    const resubmitted = (await res.json()) as Artisan

    expect(res.status).toBe(200)
    expect(resubmitted).toMatchObject({
      id: worker.id,
      userId: worker.userId,
      validationStatus: 'pending',
      validationReason: null,
    })
    const after = await findProfile(worker.userId)
    expect(after.validationStatus).toBe('pending')
    expect(after.validationReason).toBeNull()
  })

  it('changes nothing else than the status and the reason', async () => {
    const worker = await createWorker({
      description: null,
      departureLatitude: null,
      departureLongitude: null,
    })
    const before = await findProfile(worker.userId)

    const res = await resubmit(worker.cookie)
    const after = await findProfile(worker.userId)

    expect(res.status).toBe(200)
    expect(after).toEqual({
      ...before,
      validationStatus: 'pending',
      validationReason: null,
      updatedAt: after.updatedAt,
    })
    expect(after.updatedAt.getTime()).toBeGreaterThanOrEqual(before.updatedAt.getTime())
  })

  it('responds with what GET /me returns afterwards', async () => {
    const worker = await createWorker()

    const res = await resubmit(worker.cookie)
    const me = await getMe(worker.cookie)

    expect(res.status).toBe(200)
    expect(me.status).toBe(200)
    expect(await res.json()).toEqual(await me.json())
  })

  it('returns 409 on a second call once the first one succeeded', async () => {
    const worker = await createWorker()

    const first = await resubmit(worker.cookie)
    const second = await resubmit(worker.cookie)

    expect(first.status).toBe(200)
    expect(second.status).toBe(409)
    expect(await second.json()).toEqual({ message: 'Only a rejected profile can be resubmitted' })
    expect(await findProfile(worker.userId)).toMatchObject({
      validationStatus: 'pending',
      validationReason: null,
    })
  })

  it('only affects the profile of the signed-in worker', async () => {
    const owner = await createWorker()
    const otherRejected = await createWorker()
    const otherApproved = await createWorker({}, 'approved')
    const rejectedBefore = await findProfile(otherRejected.userId)
    const approvedBefore = await findProfile(otherApproved.userId)

    const res = await resubmit(owner.cookie)

    expect(res.status).toBe(200)
    expect(((await res.json()) as Artisan).userId).toBe(owner.userId)
    expect(await findProfile(otherRejected.userId)).toEqual(rejectedBefore)
    expect(await findProfile(otherApproved.userId)).toEqual(approvedBefore)
  })

  it('lets exactly one of two simultaneous calls through', async () => {
    const worker = await createWorker()

    const responses = await Promise.all([resubmit(worker.cookie), resubmit(worker.cookie)])

    expect(responses.map((res) => res.status).sort()).toEqual([200, 409])
    expect(await findProfile(worker.userId)).toMatchObject({
      validationStatus: 'pending',
      validationReason: null,
    })
  })

  it('lets exactly one of many simultaneous calls through, round after round', async () => {
    const worker = await createWorker()

    for (let round = 0; round < 3; round++) {
      await setStatus(worker.userId, 'rejected', reason)

      const responses = await Promise.all(Array.from({ length: 6 }, () => resubmit(worker.cookie)))

      expect(responses.map((res) => res.status).sort()).toEqual([200, 409, 409, 409, 409, 409])
    }
  })
})

describe('the admin decides again after a resubmission', () => {
  it('moves the profile from the rejected list to the pending queue', async () => {
    const worker = await createWorker()
    expect(await adminList('rejected')).toContain(worker.id)
    expect(await adminList('pending')).not.toContain(worker.id)

    expect((await resubmit(worker.cookie)).status).toBe(200)

    expect(await adminList('pending')).toContain(worker.id)
    expect(await adminList('rejected')).not.toContain(worker.id)
  })

  it('lets the admin approve the resubmitted profile', async () => {
    const worker = await createWorker()
    await resubmit(worker.cookie)

    const res = await adminApprove(worker.id)

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      id: worker.id,
      validationStatus: 'approved',
      validationReason: null,
    })
    expect(await getMe(worker.cookie).then((me) => me.json())).toMatchObject({
      validationStatus: 'approved',
    })
    expect(await adminList('pending')).not.toContain(worker.id)
  })

  it('lets the admin reject it again with a new reason, and the artisan can resubmit again', async () => {
    const worker = await createWorker()
    await resubmit(worker.cookie)

    const rejected = await adminReject(worker.id, 'SIRET introuvable')

    expect(rejected.status).toBe(200)
    expect(await rejected.json()).toMatchObject({
      validationStatus: 'rejected',
      validationReason: 'SIRET introuvable',
    })
    expect(await getMe(worker.cookie).then((me) => me.json())).toMatchObject({
      validationStatus: 'rejected',
      validationReason: 'SIRET introuvable',
    })

    const again = await resubmit(worker.cookie)

    expect(again.status).toBe(200)
    expect(await again.json()).toMatchObject({
      validationStatus: 'pending',
      validationReason: null,
    })
  })
})

describe('a rejected artisan stays out of the search until an admin approves it', () => {
  it('is not searchable before the resubmission, nor right after it, only once approved', async () => {
    const tag = newTag()
    const worker = await createWorker({ companyName: `${tag} Plomberie` })
    const expectVisible = async (visible: boolean) => {
      expect(await searchIds(tag)).toEqual(visible ? [worker.id] : [])
      expect(await publicProfileStatus(worker.id)).toBe(visible ? 200 : 404)
    }

    await expectVisible(false)

    expect((await resubmit(worker.cookie)).status).toBe(200)
    await expectVisible(false)

    expect((await adminApprove(worker.id)).status).toBe(200)
    await expectVisible(true)
  })

  it('leaves the search unchanged when the resubmission is refused', async () => {
    const tag = newTag()
    const approved = await createWorker({ companyName: `${tag} Approuvé` }, 'approved')

    expect((await resubmit(approved.cookie)).status).toBe(409)

    expect(await searchIds(tag)).toEqual([approved.id])
  })
})

describe('the whole path after a rejection', () => {
  it('rejects, corrects, resubmits, approves, then shows up in the search', async () => {
    const tag = newTag()
    const worker = await createWorker({ companyName: `${tag} Plomberie` }, 'pending')

    // The admin rejects the new profile
    expect((await adminReject(worker.id, reason)).status).toBe(200)
    expect(await searchIds(tag)).toEqual([])

    // The artisan sees the reason and corrects the profile: this alone does not ask for a new
    // validation, the profile stays rejected and hidden
    const corrected = await putMe(
      worker.cookie,
      payload({ ...worker.body, phone: '0698765432', description: 'Documents mis à jour' }),
    )
    expect(corrected.status).toBe(200)
    expect(await corrected.json()).toMatchObject({
      phone: '0698765432',
      validationStatus: 'rejected',
      validationReason: reason,
    })
    expect(await adminList('pending')).not.toContain(worker.id)
    expect(await searchIds(tag)).toEqual([])

    // The artisan asks for a new validation: the corrections are kept
    const resubmitted = await resubmit(worker.cookie)
    expect(resubmitted.status).toBe(200)
    expect(await resubmitted.json()).toMatchObject({
      phone: '0698765432',
      description: 'Documents mis à jour',
      validationStatus: 'pending',
      validationReason: null,
    })
    expect(await adminList('pending')).toContain(worker.id)
    expect(await searchIds(tag)).toEqual([])

    // The admin approves: the artisan is now public
    expect((await adminApprove(worker.id)).status).toBe(200)
    expect(await searchIds(tag)).toEqual([worker.id])
    expect(await publicProfileStatus(worker.id)).toBe(200)
  })

  it('never sends an approved artisan back to pending when they edit their profile', async () => {
    const worker = await createWorker({}, 'approved')

    const edited = await putMe(worker.cookie, payload({ ...worker.body, phone: '0698765432' }))

    expect(edited.status).toBe(200)
    expect(await edited.json()).toMatchObject({
      phone: '0698765432',
      validationStatus: 'approved',
    })
    expect(await adminList('pending')).not.toContain(worker.id)
  })
})
