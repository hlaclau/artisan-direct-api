import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from '../../app.ts'
import { db } from '../../db/index.ts'
import { user, workerProfile } from '../../db/schema.ts'
import type { Role } from '../../middlewares/require-role.ts'

const password = 'correct-horse-battery'
const emails: string[] = []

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
  const email = `artisan-update-${role}-${crypto.randomUUID()}@example.com`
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

const request = (
  method: 'POST' | 'PATCH',
  path: string,
  cookie: string | undefined,
  body: unknown,
) =>
  app.request(path, {
    method,
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost:3000',
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  })

const patchMe = (cookie: string | undefined, body: unknown) =>
  request('PATCH', '/api/artisans/me', cookie, body)

const createWorker = async (overrides: Record<string, unknown> = {}) => {
  const worker = await createSessionCookie('worker')
  const body = payload(overrides)
  const res = await request('POST', '/api/artisans', worker.cookie, body)
  expect(res.status).toBe(201)
  return { ...worker, body }
}

const findProfile = async (userId: string) => {
  const [row] = await db.select().from(workerProfile).where(eq(workerProfile.userId, userId))
  return row!
}

type Artisan = {
  id: string
  userId: string
  companyName: string
  siret: string
  phone: string
  description: string | null
  address: string
  postalCode: string
  city: string
  country: string
  departureAddress: string
  departurePostalCode: string
  departureCity: string
  departureLatitude: number | null
  departureLongitude: number | null
  serviceRadiusKm: number
  validationStatus: string
  validationReason: string | null
  updatedAt: string
}

const sessions = {} as Record<'customer' | 'admin', { cookie: string; userId: string }>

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

describe('PATCH /api/artisans/me', () => {
  it('returns 401 without a session cookie', async () => {
    const res = await patchMe(undefined, { phone: '0698765432' })

    expect(res.status).toBe(401)
  })

  it('returns 403 when the role is not worker', async () => {
    const [customer, admin] = await Promise.all([
      patchMe(sessions.customer.cookie, { phone: '0698765432' }),
      patchMe(sessions.admin.cookie, { phone: '0698765432' }),
    ])

    expect(customer.status).toBe(403)
    expect(admin.status).toBe(403)
  })

  it('returns 404 when the worker has no profile', async () => {
    const worker = await createSessionCookie('worker')
    await db.delete(workerProfile).where(eq(workerProfile.userId, worker.userId))

    const res = await patchMe(worker.cookie, { phone: '0698765432' })

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ message: 'Artisan profile not found' })
  })

  it('returns 409 and changes nothing while the profile is not finalized', async () => {
    const worker = await createSessionCookie('worker')
    const before = await findProfile(worker.userId)

    const res = await patchMe(worker.cookie, { phone: '0698765432' })

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ message: 'Artisan profile is incomplete' })
    expect(await findProfile(worker.userId)).toEqual(before)
  })

  it.each([
    ['siret', 'generated'],
    ['phone', '0698765432'],
    ['address', '4 impasse des Lilas'],
    ['description', 'Spécialiste chauffage'],
    ['companyName', 'Dupont et Fils'],
    ['postalCode', '69002'],
    ['city', 'Villeurbanne'],
    ['country', 'Belgique'],
    ['departureAddress', '8 quai Perrache'],
    ['departurePostalCode', '69002'],
    ['departureCity', 'Villeurbanne'],
    ['serviceRadiusKm', 55],
  ])('updates %s alone and leaves the other fields unchanged', async (field, value) => {
    const worker = await createWorker()
    const before = await findProfile(worker.userId)
    const newValue = field === 'siret' ? siret() : value

    const res = await patchMe(worker.cookie, { [field]: newValue })
    const updated = (await res.json()) as Artisan

    expect(res.status).toBe(200)
    expect(updated).toMatchObject({ id: before.id, userId: worker.userId, [field]: newValue })

    const after = await findProfile(worker.userId)
    expect({ ...after, [field]: before[field as keyof typeof before], updatedAt: null }).toEqual({
      ...before,
      updatedAt: null,
    })
    expect(after[field as keyof typeof after]).toBe(newValue)
    expect(after.updatedAt.getTime()).toBeGreaterThanOrEqual(before.updatedAt.getTime())
  })

  it('updates several fields at once', async () => {
    const worker = await createWorker()
    const body = {
      siret: siret(),
      address: '4 impasse des Lilas',
      phone: '+33698765432',
      description: 'Spécialiste chauffage',
    }

    const res = await patchMe(worker.cookie, body)

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      ...body,
      companyName: worker.body.companyName,
      city: worker.body.city,
      validationStatus: 'pending',
    })
  })

  it('trims the text fields', async () => {
    const worker = await createWorker()

    const res = await patchMe(worker.cookie, { address: '  4 impasse des Lilas  ' })

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ address: '4 impasse des Lilas' })
  })

  it('updates both coordinates together and clears them together', async () => {
    const worker = await createWorker()

    const set = await patchMe(worker.cookie, {
      departureLatitude: 48.8566,
      departureLongitude: 2.3522,
    })
    expect(set.status).toBe(200)
    expect(await set.json()).toMatchObject({
      departureLatitude: 48.8566,
      departureLongitude: 2.3522,
    })

    const cleared = await patchMe(worker.cookie, {
      departureLatitude: null,
      departureLongitude: null,
    })
    expect(cleared.status).toBe(200)
    expect(await cleared.json()).toMatchObject({
      departureLatitude: null,
      departureLongitude: null,
    })
    const row = await findProfile(worker.userId)
    expect(row.departureLatitude).toBeNull()
    expect(row.departureLongitude).toBeNull()
  })

  it.each([null, '', '   '])('clears the description when it is %j', async (description) => {
    const worker = await createWorker()

    const res = await patchMe(worker.cookie, { description })

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ description: null })
    expect((await findProfile(worker.userId)).description).toBeNull()
  })

  it('accepts the current SIRET again', async () => {
    const worker = await createWorker()

    const res = await patchMe(worker.cookie, { siret: worker.body.siret })

    expect(res.status).toBe(200)
  })

  it.each(['approved', 'rejected'] as const)(
    'keeps the %s status and reason after an edit',
    async (status) => {
      const worker = await createWorker()
      await db
        .update(workerProfile)
        .set({ validationStatus: status, validationReason: 'reviewed' })
        .where(eq(workerProfile.userId, worker.userId))

      const res = await patchMe(worker.cookie, { phone: '0698765432' })

      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({
        phone: '0698765432',
        validationStatus: status,
        validationReason: 'reviewed',
      })
      expect(await findProfile(worker.userId)).toMatchObject({
        validationStatus: status,
        validationReason: 'reviewed',
      })
    },
  )

  it('returns 400 when the SIRET is not 14 digits', async () => {
    const worker = await createWorker()

    const responses = await Promise.all(
      ['123', '1234567890123a', '123456789012345'].map((value) =>
        patchMe(worker.cookie, { siret: value }),
      ),
    )

    expect(responses.map((res) => res.status)).toEqual([400, 400, 400])
    expect((await findProfile(worker.userId)).siret).toBe(worker.body.siret)
  })

  it('returns 400 when the body is empty', async () => {
    const worker = await createWorker()

    const res = await patchMe(worker.cookie, {})

    expect(res.status).toBe(400)
  })

  it.each([
    ['companyName', '   '],
    ['siret', ''],
    ['phone', '123'],
    ['phone', 'x'.repeat(21)],
    ['address', '  '],
    ['postalCode', ''],
    ['city', ''],
    ['country', ' '],
    ['departureAddress', ''],
    ['departurePostalCode', '12345678901'],
    ['departureCity', ' '],
    ['description', 'x'.repeat(2001)],
    ['serviceRadiusKm', 0],
    ['serviceRadiusKm', 101],
    ['serviceRadiusKm', 1.5],
  ])('returns 400 for an invalid %s (%j)', async (field, value) => {
    const worker = await createWorker()

    const res = await patchMe(worker.cookie, { [field]: value })

    expect(res.status).toBe(400)
  })

  it.each(['companyName', 'siret', 'phone', 'address', 'postalCode', 'city', 'country'])(
    'returns 400 when %s is set to null',
    async (field) => {
      const worker = await createWorker()

      const res = await patchMe(worker.cookie, { [field]: null })

      expect(res.status).toBe(400)
      expect((await findProfile(worker.userId))[field as 'phone']).not.toBeNull()
    },
  )

  it.each([
    { departureLatitude: 45 },
    { departureLongitude: 4 },
    { departureLatitude: 45, departureLongitude: null },
    { departureLatitude: null, departureLongitude: 4 },
    { departureLatitude: null },
    { departureLongitude: null },
    { departureLatitude: 91, departureLongitude: 4 },
    { departureLatitude: 45, departureLongitude: 181 },
  ])('returns 400 for the coordinates %j', async (body) => {
    const worker = await createWorker()

    const res = await patchMe(worker.cookie, body)

    expect(res.status).toBe(400)
    expect(await findProfile(worker.userId)).toMatchObject({
      departureLatitude: '45.7670000',
      departureLongitude: '4.8360000',
    })
  })

  it.each([
    { validationStatus: 'approved' },
    { validationReason: 'trust me' },
    { userId: 'someone-else' },
    { id: 'another-id' },
    { createdAt: '2020-01-01T00:00:00.000Z' },
    { updatedAt: '2020-01-01T00:00:00.000Z' },
    { phone: '0698765432', validationStatus: 'approved' },
  ])('returns 400 and changes nothing for the forbidden fields %j', async (body) => {
    const worker = await createWorker()
    const before = await findProfile(worker.userId)

    const res = await patchMe(worker.cookie, body)

    expect(res.status).toBe(400)
    expect(await findProfile(worker.userId)).toEqual(before)
  })

  it('returns 409 when the SIRET is already used by another artisan', async () => {
    const first = await createWorker()
    const second = await createWorker()

    const res = await patchMe(second.cookie, { siret: first.body.siret })

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ message: 'SIRET already used' })
    expect((await findProfile(second.userId)).siret).toBe(second.body.siret)
  })

  it('never touches another artisan', async () => {
    const owner = await createWorker()
    const other = await createWorker()
    const otherBefore = await findProfile(other.userId)

    const res = await patchMe(owner.cookie, {
      companyName: 'Nouvelle enseigne',
      siret: siret(),
      phone: '0698765432',
      description: null,
    })
    const updated = (await res.json()) as Artisan

    expect(res.status).toBe(200)
    expect(updated.userId).toBe(owner.userId)
    expect(updated.id).not.toBe(otherBefore.id)
    expect(await findProfile(other.userId)).toEqual(otherBefore)
  })
})
