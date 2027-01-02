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
  const email = `artisan-create-${role}-${crypto.randomUUID()}@example.com`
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

const postArtisan = (cookie: string | undefined, body: unknown) =>
  app.request('/api/artisans', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost:3000',
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  })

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
}

const sessions = {} as Record<'customer' | 'worker' | 'admin', { cookie: string; userId: string }>

beforeAll(async () => {
  sessions.customer = await createSessionCookie('customer')
  sessions.worker = await createSessionCookie('worker')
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

describe('POST /api/artisans', () => {
  it('returns 401 without a session cookie', async () => {
    const res = await postArtisan(undefined, payload())

    expect(res.status).toBe(401)
  })

  it('returns 403 when the role is not worker', async () => {
    const [customer, admin] = await Promise.all([
      postArtisan(sessions.customer.cookie, payload()),
      postArtisan(sessions.admin.cookie, payload()),
    ])

    expect(customer.status).toBe(403)
    expect(admin.status).toBe(403)
  })

  it('returns 400 when the SIRET is not 14 digits', async () => {
    const res = await postArtisan(sessions.worker.cookie, payload({ siret: '123' }))

    expect(res.status).toBe(400)
  })

  it('returns 400 when a required field is missing', async () => {
    const body = payload()
    const res = await postArtisan(sessions.worker.cookie, {
      siret: body.siret,
      phone: body.phone,
      address: body.address,
      postalCode: body.postalCode,
      city: body.city,
      departureAddress: body.departureAddress,
      departurePostalCode: body.departurePostalCode,
      departureCity: body.departureCity,
    })

    expect(res.status).toBe(400)
  })

  it('returns 400 when only one coordinate is set', async () => {
    const res = await postArtisan(sessions.worker.cookie, payload({ departureLongitude: null }))

    expect(res.status).toBe(400)
  })

  it('creates a pending profile for the signed-in worker', async () => {
    const worker = await createSessionCookie('worker')
    const [initial] = await db
      .select()
      .from(workerProfile)
      .where(eq(workerProfile.userId, worker.userId))
    const body = payload({ validationStatus: 'approved' })
    const res = await postArtisan(worker.cookie, body)
    const created = (await res.json()) as Artisan

    expect(res.status).toBe(201)
    expect(created).toMatchObject({
      id: initial.id,
      userId: worker.userId,
      companyName: body.companyName,
      siret: body.siret,
      phone: body.phone,
      description: body.description,
      address: body.address,
      postalCode: body.postalCode,
      city: body.city,
      country: 'France',
      departureAddress: body.departureAddress,
      departurePostalCode: body.departurePostalCode,
      departureCity: body.departureCity,
      departureLatitude: 45.767,
      departureLongitude: 4.836,
      serviceRadiusKm: 30,
      validationStatus: 'pending',
      validationReason: null,
    })

    const [row] = await db.select().from(workerProfile).where(eq(workerProfile.id, created.id))
    expect(row?.userId).toBe(worker.userId)
    expect(row?.validationStatus).toBe('pending')
    expect(row?.siret).toBe(body.siret)
  })

  it('applies defaults when optional fields are omitted', async () => {
    const worker = await createSessionCookie('worker')
    const body = payload()
    const res = await postArtisan(worker.cookie, {
      companyName: body.companyName,
      siret: body.siret,
      phone: body.phone,
      address: body.address,
      postalCode: body.postalCode,
      city: body.city,
      departureAddress: body.departureAddress,
      departurePostalCode: body.departurePostalCode,
      departureCity: body.departureCity,
    })
    const created = (await res.json()) as Artisan

    expect(res.status).toBe(201)
    expect(created).toMatchObject({
      description: null,
      country: 'France',
      departureLatitude: null,
      departureLongitude: null,
      serviceRadiusKm: 20,
      validationStatus: 'pending',
    })
  })

  it('returns 409 when the worker already has a profile', async () => {
    const worker = await createSessionCookie('worker')
    const first = await postArtisan(worker.cookie, payload())
    expect(first.status).toBe(201)

    const res = await postArtisan(worker.cookie, payload())

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ message: 'Artisan profile already exists' })
  })

  it('returns 409 when the SIRET is already used', async () => {
    const first = await createSessionCookie('worker')
    const second = await createSessionCookie('worker')
    const sharedSiret = siret()

    const created = await postArtisan(first.cookie, payload({ siret: sharedSiret }))
    expect(created.status).toBe(201)

    const res = await postArtisan(second.cookie, payload({ siret: sharedSiret }))

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ message: 'SIRET already used' })
  })
  it('creates a profile for a historical worker with no profile', async () => {
    const worker = await createSessionCookie('worker')
    await db.delete(workerProfile).where(eq(workerProfile.userId, worker.userId))
    const res = await postArtisan(worker.cookie, payload())
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ userId: worker.userId, validationStatus: 'pending' })
  })

  it.each(['approved', 'rejected'] as const)('preserves %s profiles', async (status) => {
    const worker = await createSessionCookie('worker')
    await db
      .update(workerProfile)
      .set({ validationStatus: status, validationReason: 'preserve' })
      .where(eq(workerProfile.userId, worker.userId))
    const [before] = await db
      .select()
      .from(workerProfile)
      .where(eq(workerProfile.userId, worker.userId))
    expect((await postArtisan(worker.cookie, payload())).status).toBe(409)
    const [after] = await db
      .select()
      .from(workerProfile)
      .where(eq(workerProfile.userId, worker.userId))
    expect(after).toEqual(before)
  })

  it('accepts only one concurrent finalization and preserves the profile id', async () => {
    const worker = await createSessionCookie('worker')
    const [before] = await db
      .select()
      .from(workerProfile)
      .where(eq(workerProfile.userId, worker.userId))
    const responses = await Promise.all([
      postArtisan(worker.cookie, payload()),
      postArtisan(worker.cookie, payload()),
    ])
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409])
    const profiles = await db
      .select()
      .from(workerProfile)
      .where(eq(workerProfile.userId, worker.userId))
    expect(profiles).toHaveLength(1)
    expect(profiles[0].id).toBe(before.id)
  })

  it('shows the profile to admins only after finalization', async () => {
    const worker = await createSessionCookie('worker')
    const [profile] = await db
      .select()
      .from(workerProfile)
      .where(eq(workerProfile.userId, worker.userId))
    const list = () =>
      app.request('/api/admin/artisans', { headers: { cookie: sessions.admin.cookie } })
    const before = (await (await list()).json()) as { id: string }[]
    expect(before.some((item) => item.id === profile.id)).toBe(false)
    expect((await postArtisan(worker.cookie, payload())).status).toBe(201)
    const after = (await (await list()).json()) as { id: string }[]
    expect(after.some((item) => item.id === profile.id)).toBe(true)
  })
})

const getMe = (cookie: string | undefined) =>
  app.request('/api/artisans/me', { headers: cookie ? { cookie } : {} })

describe('GET /api/artisans/me', () => {
  it('returns 401 without a session cookie', async () => {
    const res = await getMe(undefined)

    expect(res.status).toBe(401)
  })

  it('returns 403 when the role is not worker', async () => {
    const [customer, admin] = await Promise.all([
      getMe(sessions.customer.cookie),
      getMe(sessions.admin.cookie),
    ])

    expect(customer.status).toBe(403)
    expect(admin.status).toBe(403)
  })

  it('returns 404 when the worker has no profile', async () => {
    const worker = await createSessionCookie('worker')
    await db.delete(workerProfile).where(eq(workerProfile.userId, worker.userId))

    const res = await getMe(worker.cookie)

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ message: 'Artisan profile not found' })
  })

  it('returns 404 while the initial profile is still incomplete', async () => {
    const worker = await createSessionCookie('worker')

    const res = await getMe(worker.cookie)

    expect(res.status).toBe(404)
  })

  it('returns the pending profile like the create route serialized it', async () => {
    const worker = await createSessionCookie('worker')
    const created = (await (await postArtisan(worker.cookie, payload())).json()) as Artisan

    const res = await getMe(worker.cookie)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(created)
    expect(created).toMatchObject({
      userId: worker.userId,
      departureLatitude: 45.767,
      departureLongitude: 4.836,
      serviceRadiusKm: 30,
      validationStatus: 'pending',
      validationReason: null,
    })
  })

  it('returns an approved profile', async () => {
    const worker = await createSessionCookie('worker')
    await postArtisan(worker.cookie, payload())
    await db
      .update(workerProfile)
      .set({ validationStatus: 'approved' })
      .where(eq(workerProfile.userId, worker.userId))

    const res = await getMe(worker.cookie)

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ validationStatus: 'approved', validationReason: null })
  })

  it('returns the rejection reason of a rejected profile', async () => {
    const worker = await createSessionCookie('worker')
    await postArtisan(worker.cookie, payload())
    await db
      .update(workerProfile)
      .set({ validationStatus: 'rejected', validationReason: 'SIRET not found' })
      .where(eq(workerProfile.userId, worker.userId))

    const res = await getMe(worker.cookie)

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      validationStatus: 'rejected',
      validationReason: 'SIRET not found',
    })
  })

  it('only returns the profile of the signed-in worker', async () => {
    const [first, second] = await Promise.all([
      createSessionCookie('worker'),
      createSessionCookie('worker'),
    ])
    await Promise.all([postArtisan(first.cookie, payload()), postArtisan(second.cookie, payload())])
    await db
      .update(workerProfile)
      .set({ validationStatus: 'rejected', validationReason: 'first only' })
      .where(eq(workerProfile.userId, first.userId))

    const [firstRes, secondRes] = await Promise.all([getMe(first.cookie), getMe(second.cookie)])
    const firstProfile = (await firstRes.json()) as Artisan
    const secondProfile = (await secondRes.json()) as Artisan

    expect(firstProfile).toMatchObject({ userId: first.userId, validationReason: 'first only' })
    expect(secondProfile).toMatchObject({
      userId: second.userId,
      validationStatus: 'pending',
      validationReason: null,
    })
    expect(secondProfile.id).not.toBe(firstProfile.id)
  })
})

const getStatus = (cookie: string | undefined, id: string) =>
  app.request(`/api/artisans/${id}/status`, { headers: cookie ? { cookie } : {} })

describe('GET /api/artisans/:id/status', () => {
  it('returns 401 without a session cookie', async () => {
    const res = await getStatus(undefined, 'any-id')

    expect(res.status).toBe(401)
  })

  it('returns 403 when the role is not worker', async () => {
    const [customer, admin] = await Promise.all([
      getStatus(sessions.customer.cookie, 'any-id'),
      getStatus(sessions.admin.cookie, 'any-id'),
    ])

    expect(customer.status).toBe(403)
    expect(admin.status).toBe(403)
  })

  it('returns 404 for an unknown id', async () => {
    const worker = await createSessionCookie('worker')

    const res = await getStatus(worker.cookie, 'does-not-exist')

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ message: 'Artisan profile not found' })
  })

  it('returns 404 while the initial profile is still incomplete', async () => {
    const worker = await createSessionCookie('worker')
    const [row] = await db
      .select({ id: workerProfile.id })
      .from(workerProfile)
      .where(eq(workerProfile.userId, worker.userId))

    const res = await getStatus(worker.cookie, row?.id ?? 'missing')

    expect(res.status).toBe(404)
  })

  it('returns pending for a freshly created profile', async () => {
    const worker = await createSessionCookie('worker')
    const created = (await (await postArtisan(worker.cookie, payload())).json()) as Artisan

    const res = await getStatus(worker.cookie, created.id)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      id: created.id,
      validationStatus: 'pending',
      validationReason: null,
    })
  })

  it('returns approved once an admin approved the profile', async () => {
    const worker = await createSessionCookie('worker')
    const created = (await (await postArtisan(worker.cookie, payload())).json()) as Artisan
    await db
      .update(workerProfile)
      .set({ validationStatus: 'approved' })
      .where(eq(workerProfile.userId, worker.userId))

    const res = await getStatus(worker.cookie, created.id)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      id: created.id,
      validationStatus: 'approved',
      validationReason: null,
    })
  })

  it('returns rejected with the reason', async () => {
    const worker = await createSessionCookie('worker')
    const created = (await (await postArtisan(worker.cookie, payload())).json()) as Artisan
    await db
      .update(workerProfile)
      .set({ validationStatus: 'rejected', validationReason: 'SIRET not found' })
      .where(eq(workerProfile.userId, worker.userId))

    const res = await getStatus(worker.cookie, created.id)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      id: created.id,
      validationStatus: 'rejected',
      validationReason: 'SIRET not found',
    })
  })

  it("answers 404 for another worker's profile, whatever its status", async () => {
    const [owner, other] = await Promise.all([
      createSessionCookie('worker'),
      createSessionCookie('worker'),
    ])
    const created = (await (await postArtisan(owner.cookie, payload())).json()) as Artisan
    await db
      .update(workerProfile)
      .set({ validationStatus: 'rejected', validationReason: 'private' })
      .where(eq(workerProfile.userId, owner.userId))

    const res = await getStatus(other.cookie, created.id)

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ message: 'Artisan profile not found' })
  })
})
