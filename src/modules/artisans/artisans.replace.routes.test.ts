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
  const email = `artisan-replace-${role}-${crypto.randomUUID()}@example.com`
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

const request = (method: 'POST' | 'PUT', path: string, cookie: string | undefined, body: unknown) =>
  app.request(path, {
    method,
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost:3000',
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  })

const putMe = (cookie: string | undefined, body: unknown) =>
  request('PUT', '/api/artisans/me', cookie, body)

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

describe('PUT /api/artisans/me', () => {
  it('returns 401 without a session cookie', async () => {
    const res = await putMe(undefined, payload())

    expect(res.status).toBe(401)
  })

  it('returns 403 when the role is not worker', async () => {
    const [customer, admin] = await Promise.all([
      putMe(sessions.customer.cookie, payload()),
      putMe(sessions.admin.cookie, payload()),
    ])

    expect(customer.status).toBe(403)
    expect(admin.status).toBe(403)
  })

  it('returns 404 when the worker has no profile', async () => {
    const worker = await createSessionCookie('worker')
    await db.delete(workerProfile).where(eq(workerProfile.userId, worker.userId))

    const res = await putMe(worker.cookie, payload())

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ message: 'Artisan profile not found' })
  })

  it('returns 409 and changes nothing while the profile is not finalized', async () => {
    const worker = await createSessionCookie('worker')
    const before = await findProfile(worker.userId)

    const res = await putMe(worker.cookie, payload())

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ message: 'Artisan profile is incomplete' })
    expect(await findProfile(worker.userId)).toEqual(before)
  })

  it('replaces every editable field', async () => {
    const worker = await createWorker()
    const before = await findProfile(worker.userId)
    const body = {
      companyName: 'Dupont et Fils',
      siret: siret(),
      phone: '+33698765432',
      description: 'Spécialiste chauffage',
      address: '4 impasse des Lilas',
      postalCode: '69002',
      city: 'Villeurbanne',
      country: 'Belgique',
      departureAddress: '8 quai Perrache',
      departurePostalCode: '69003',
      departureCity: 'Caluire',
      departureLatitude: 48.8566,
      departureLongitude: 2.3522,
      serviceRadiusKm: 55,
    }

    const res = await putMe(worker.cookie, body)
    const replaced = (await res.json()) as Artisan

    expect(res.status).toBe(200)
    expect(replaced).toMatchObject({
      ...body,
      id: before.id,
      userId: worker.userId,
      validationStatus: 'pending',
      validationReason: null,
    })
    const after = await findProfile(worker.userId)
    expect(after).toMatchObject({
      ...body,
      departureLatitude: '48.8566000',
      departureLongitude: '2.3522000',
      id: before.id,
      userId: worker.userId,
      createdAt: before.createdAt,
    })
    expect(after.updatedAt.getTime()).toBeGreaterThanOrEqual(before.updatedAt.getTime())
  })

  it('trims the text fields', async () => {
    const worker = await createWorker()

    const res = await putMe(worker.cookie, payload({ address: '  4 impasse des Lilas  ' }))

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ address: '4 impasse des Lilas' })
  })

  it.each([
    ['omitted', undefined],
    ['null', null],
  ])('resets the optional fields to their defaults when they are %s', async (_label, value) => {
    const worker = await createWorker({ country: 'Belgique' })
    const body: Record<string, unknown> = payload()
    for (const field of [
      'description',
      'country',
      'departureLatitude',
      'departureLongitude',
      'serviceRadiusKm',
    ]) {
      if (value === undefined) delete body[field]
      else body[field] = value
    }

    const res = await putMe(worker.cookie, body)
    const defaults = {
      description: null,
      country: 'France',
      departureLatitude: null,
      departureLongitude: null,
      serviceRadiusKm: 20,
    }

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject(defaults)
    expect(await findProfile(worker.userId)).toMatchObject(defaults)
  })

  it.each([null, '', '   '])('clears the description when it is %j', async (description) => {
    const worker = await createWorker()

    const res = await putMe(worker.cookie, payload({ description }))

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ description: null })
    expect((await findProfile(worker.userId)).description).toBeNull()
  })

  it('is idempotent: sending the same body twice gives the same result', async () => {
    const worker = await createWorker()
    const body = payload({ phone: '0698765432' })

    const first = await putMe(worker.cookie, body)
    const afterFirst = await findProfile(worker.userId)
    const second = await putMe(worker.cookie, body)
    const afterSecond = await findProfile(worker.userId)

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect({ ...afterSecond, updatedAt: null }).toEqual({ ...afterFirst, updatedAt: null })
    const firstBody = (await first.json()) as Artisan
    const secondBody = (await second.json()) as Artisan
    expect({ ...secondBody, updatedAt: null }).toEqual({ ...firstBody, updatedAt: null })
  })

  it('accepts the current SIRET again', async () => {
    const worker = await createWorker()

    const res = await putMe(worker.cookie, payload({ siret: worker.body.siret }))

    expect(res.status).toBe(200)
  })

  it.each(['pending', 'approved', 'rejected'] as const)(
    'keeps the %s status and reason after a replacement',
    async (status) => {
      const worker = await createWorker()
      await db
        .update(workerProfile)
        .set({ validationStatus: status, validationReason: 'reviewed' })
        .where(eq(workerProfile.userId, worker.userId))

      const res = await putMe(worker.cookie, payload({ phone: '0698765432' }))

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

  it.each([
    'companyName',
    'siret',
    'phone',
    'address',
    'postalCode',
    'city',
    'departureAddress',
    'departurePostalCode',
    'departureCity',
  ])('returns 400 when the required %s is missing or null', async (field) => {
    const worker = await createWorker()
    const missing: Record<string, unknown> = payload()
    delete missing[field]

    const [omitted, nulled] = await Promise.all([
      putMe(worker.cookie, missing),
      putMe(worker.cookie, payload({ [field]: null })),
    ])

    expect([omitted.status, nulled.status]).toEqual([400, 400])
    expect((await findProfile(worker.userId)).siret).toBe(worker.body.siret)
  })

  it('returns 400 when the body is empty', async () => {
    const worker = await createWorker()

    const res = await putMe(worker.cookie, {})

    expect(res.status).toBe(400)
  })

  it('returns 400 when the SIRET is not 14 digits', async () => {
    const worker = await createWorker()

    const responses = await Promise.all(
      ['123', '1234567890123a', '123456789012345'].map((value) =>
        putMe(worker.cookie, payload({ siret: value })),
      ),
    )

    expect(responses.map((res) => res.status)).toEqual([400, 400, 400])
    expect((await findProfile(worker.userId)).siret).toBe(worker.body.siret)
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

    const res = await putMe(worker.cookie, payload({ [field]: value }))

    expect(res.status).toBe(400)
  })

  it.each([
    { departureLatitude: 45, departureLongitude: undefined },
    { departureLatitude: undefined, departureLongitude: 4 },
    { departureLatitude: 45, departureLongitude: null },
    { departureLatitude: null, departureLongitude: 4 },
    { departureLatitude: 91, departureLongitude: 4 },
    { departureLatitude: 45, departureLongitude: 181 },
  ])('returns 400 for the coordinates %j', async (coordinates) => {
    const worker = await createWorker()

    const res = await putMe(worker.cookie, payload(coordinates))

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
    { unknown: 'field' },
  ])('returns 400 and changes nothing for the unknown fields %j', async (extra) => {
    const worker = await createWorker()
    const before = await findProfile(worker.userId)

    const res = await putMe(worker.cookie, payload({ phone: '0698765432', ...extra }))

    expect(res.status).toBe(400)
    expect(await findProfile(worker.userId)).toEqual(before)
  })

  it('returns 409 when the SIRET is already used by another artisan', async () => {
    const first = await createWorker()
    const second = await createWorker()

    const res = await putMe(second.cookie, payload({ siret: first.body.siret }))

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ message: 'SIRET already used' })
    expect((await findProfile(second.userId)).siret).toBe(second.body.siret)
  })

  it('never touches another artisan', async () => {
    const owner = await createWorker()
    const other = await createWorker()
    const otherBefore = await findProfile(other.userId)

    const res = await putMe(
      owner.cookie,
      payload({ companyName: 'Nouvelle enseigne', phone: '0698765432', description: null }),
    )
    const replaced = (await res.json()) as Artisan

    expect(res.status).toBe(200)
    expect(replaced.userId).toBe(owner.userId)
    expect(replaced.id).not.toBe(otherBefore.id)
    expect(await findProfile(other.userId)).toEqual(otherBefore)
  })
})
