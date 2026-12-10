import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from '../../../app.ts'
import { db } from '../../../db/index.ts'
import {
  user,
  workerPhotos,
  workerProfile,
  workerServicePrices,
  workerServices,
} from '../../../db/schema.ts'

// Tests share one database: every artisan carries this tag so searches only see ours
const tag = `t${crypto.randomUUID().slice(0, 8)}`
const emails: string[] = []

type Fixture = {
  name: string
  status?: string
  latitude?: number
  longitude?: number
  radiusKm?: number
  jobs?: string[]
  hourlyRate?: number
}

const lyon = { latitude: 45.767, longitude: 4.836 }
const paris = { latitude: 48.857, longitude: 2.352 }

const createArtisan = async ({
  name,
  status = 'approved',
  latitude,
  longitude,
  radiusKm = 30,
  jobs = [],
  hourlyRate,
}: Fixture) => {
  const email = `search-${crypto.randomUUID()}@example.com`
  emails.push(email)
  const res = await app.request('/api/auth/sign-up/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
    body: JSON.stringify({ email, password: 'correct-horse-battery', name, signupRole: 'worker' }),
  })
  expect(res.status).toBe(200)
  const { user: created } = (await res.json()) as { user: { id: string } }

  // Signing up as a worker already creates an empty pending profile: complete it
  const [existing] = await db
    .select({ id: workerProfile.id })
    .from(workerProfile)
    .where(eq(workerProfile.userId, created.id))
  const id = existing!.id
  await db
    .update(workerProfile)
    .set({
      companyName: `${tag} ${name}`,
      siret: Array.from({ length: 14 }, () => Math.floor(Math.random() * 10)).join(''),
      phone: '0612345678',
      description: `Description de ${name}`,
      address: '1 rue du Test',
      postalCode: '69001',
      city: 'Lyon',
      departureAddress: '1 rue du Test',
      departureLatitude: latitude === undefined ? null : latitude.toFixed(7),
      departureLongitude: longitude === undefined ? null : longitude.toFixed(7),
      serviceRadiusKm: radiusKm,
      validationStatus: status,
      validationReason: status === 'rejected' ? 'Documents illisibles' : null,
    })
    .where(eq(workerProfile.id, id))

  for (const job of jobs) {
    const serviceId = crypto.randomUUID()
    await db.insert(workerServices).values({ id: serviceId, workerId: id, name: job, job })
    if (hourlyRate !== undefined) {
      await db.insert(workerServicePrices).values({
        id: crypto.randomUUID(),
        serviceId,
        pricingType: 'hourly',
        amount: hourlyRate.toFixed(2),
      })
    }
  }
  return id
}

type Summary = {
  id: string
  displayName: string
  trades: { slug: string; name: string }[]
  rates: { hourlyRate: number | null; travelFee: number | null }
  distanceKm: number | null
}
type Page = { data: Summary[]; meta: { page: number; pageSize: number; total: number } }

const search = async (params: Record<string, string | number> = {}) => {
  const query = new URLSearchParams({ q: tag, ...params } as Record<string, string>)
  const res = await app.request(`/api/artisans?${query}`)
  return { res, body: (await res.json()) as Page }
}

const names = ({ data }: Page) => data.map((artisan) => artisan.displayName.replace(`${tag} `, ''))

const ids = {} as Record<
  'plumber' | 'electrician' | 'nearby' | 'pending' | 'rejected' | 'noArea',
  string
>

beforeAll(async () => {
  ids.plumber = await createArtisan({
    name: 'Martin Plomberie',
    ...lyon,
    jobs: ['Plomberie'],
    hourlyRate: 50,
  })
  ids.electrician = await createArtisan({
    name: 'Durand Électricité',
    ...paris,
    radiusKm: 100,
    jobs: ['Électricité'],
    hourlyRate: 70,
  })
  ids.nearby = await createArtisan({
    name: 'Rhône Électricité',
    latitude: 45.8,
    longitude: 4.84,
    jobs: ['Électricité'],
  })
  ids.pending = await createArtisan({ name: 'Attente', status: 'pending', ...lyon })
  ids.rejected = await createArtisan({ name: 'Refusé', status: 'rejected', ...lyon })
  ids.noArea = await createArtisan({ name: 'Sans zone', jobs: ['Plomberie'] })

  await db.insert(workerPhotos).values({
    id: crypto.randomUUID(),
    workerId: ids.plumber,
    name: 'chantier.jpg',
    fileUrl: 'https://example.com/chantier.jpg',
  })
})

afterAll(async () => {
  const owners = await db.select({ id: user.id }).from(user).where(inArray(user.email, emails))
  const userIds = owners.map((owner) => owner.id)
  if (userIds.length === 0) return

  // Services, prices and photos are deleted with the profile
  await db.delete(workerProfile).where(inArray(workerProfile.userId, userIds))
  await db.delete(user).where(inArray(user.id, userIds))
})

describe('GET /api/artisans', () => {
  it('is public and only lists approved artisans', async () => {
    const { res, body } = await search()
    expect(res.status).toBe(200)
    expect(names(body)).toEqual([
      'Durand Électricité',
      'Martin Plomberie',
      'Rhône Électricité',
      'Sans zone',
    ])
    expect(body.meta).toEqual({ page: 1, pageSize: 20, total: 4 })
  })

  it('never exposes private fields', async () => {
    const { body } = await search()
    const json = JSON.stringify(body)
    for (const secret of ['siret', 'phone', 'validationReason', 'validationStatus', 'userId']) {
      expect(json).not.toContain(secret)
    }
  })

  it('exposes trades from the services and the lowest hourly rate', async () => {
    const { body } = await search({ trade: 'plomberie' })
    const martin = body.data.find((artisan) => artisan.id === ids.plumber)!
    expect(martin.trades).toEqual([{ slug: 'plomberie', name: 'Plomberie' }])
    expect(martin.rates).toEqual({ hourlyRate: 50, travelFee: null })
  })

  it('filters by trade, ignoring case and accents', async () => {
    expect(names((await search({ trade: 'ÉLECTRICITE' })).body)).toEqual([
      'Durand Électricité',
      'Rhône Électricité',
    ])
    expect(names((await search({ trade: 'plomberie' })).body).sort()).toEqual([
      'Martin Plomberie',
      'Sans zone',
    ])
    expect((await search({ trade: 'serrurerie' })).body.data).toEqual([])
  })

  it('filters by free text and by maximum hourly rate', async () => {
    expect(names((await search({ q: `${tag} durand` })).body)).toEqual(['Durand Électricité'])
    expect(names((await search({ maxHourlyRate: 60 })).body)).toEqual(['Martin Plomberie'])
  })

  it('keeps artisans whose area covers the point, closest first, with their distance', async () => {
    const { body } = await search({ lat: 45.75, lng: 4.85 })
    expect(names(body)).toEqual(['Martin Plomberie', 'Rhône Électricité'])
    const [martin, rhone] = body.data
    expect(martin!.distanceKm).toBeGreaterThan(0)
    expect(martin!.distanceKm).toBeLessThan(rhone!.distanceKm!)
  })

  it('only keeps artisans whose radius reaches the point', async () => {
    // Paris is 400 km away from Lyon: only the electrician, whose radius is 100 km, covers a point near it
    expect(names((await search({ lat: 48.5, lng: 2.5, sort: 'distance' })).body)).toEqual([
      'Durand Électricité',
    ])
    expect((await search({ lat: 43.3, lng: 5.4 })).body.data).toEqual([])
  })

  it('sorts by price with artisans without a rate last, and by name for the rating sort', async () => {
    expect(names((await search({ sort: 'price' })).body)).toEqual([
      'Martin Plomberie',
      'Durand Électricité',
      'Rhône Électricité',
      'Sans zone',
    ])
    // There are no ratings yet: the rating sort falls back to the name order
    expect(names((await search({ sort: 'rating' })).body)).toEqual([
      'Durand Électricité',
      'Martin Plomberie',
      'Rhône Électricité',
      'Sans zone',
    ])
  })

  it('returns nothing for a minimum rating while there are no reviews', async () => {
    const { res, body } = await search({ minRating: 3 })
    expect(res.status).toBe(200)
    expect(body.data).toEqual([])
    expect(body.meta.total).toBe(0)
  })

  it('does not keep artisans without a rate when a maximum hourly rate is set', async () => {
    expect(names((await search({ maxHourlyRate: 1000 })).body)).toEqual([
      'Durand Électricité',
      'Martin Plomberie',
    ])
  })

  it('paginates', async () => {
    const { body } = await search({ pageSize: 2, page: 2 })
    expect(body.meta).toEqual({ page: 2, pageSize: 2, total: 4 })
    expect(names(body)).toEqual(['Rhône Électricité', 'Sans zone'])
  })

  it('rejects lat without lng and sort=distance without a position', async () => {
    expect((await search({ lat: 45 })).res.status).toBe(400)
    expect((await search({ sort: 'distance' })).res.status).toBe(400)
    expect((await search({ pageSize: 500 })).res.status).toBe(400)
  })
})

describe('GET /api/artisans/{id}', () => {
  const get = (id: string) => app.request(`/api/artisans/${id}`)

  it('is public and returns the service area and photos', async () => {
    const res = await get(ids.plumber)
    expect(res.status).toBe(200)
    const body = (await res.json()) as Summary & {
      serviceArea: { latitude: number; longitude: number; radiusKm: number } | null
      photos: { url: string }[]
    }
    expect(body.displayName).toBe(`${tag} Martin Plomberie`)
    expect(body.serviceArea).toMatchObject({ latitude: 45.767, longitude: 4.836, radiusKm: 30 })
    expect(body.photos.map((photo) => photo.url)).toEqual(['https://example.com/chantier.jpg'])
    expect(JSON.stringify(body)).not.toContain('siret')
  })

  it('has no service area when the artisan did not set one', async () => {
    const body = (await (await get(ids.noArea)).json()) as { serviceArea: unknown }
    expect(body.serviceArea).toBeNull()
  })

  it('returns 404 for an unknown, pending or rejected artisan', async () => {
    for (const id of [crypto.randomUUID(), ids.pending, ids.rejected]) {
      const res = await get(id)
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ message: 'Artisan not found' })
    }
  })

  it('leaves /me to the routes behind it instead of answering 404', async () => {
    // No GET /me route exists yet: the worker middleware answers 401 without a session
    expect((await get('me')).status).toBe(401)
  })
})

describe('incomplete approved profiles', () => {
  it('falls back to the account name and to the company address', async () => {
    const id = await createArtisan({ name: 'Sans société', ...lyon })
    await db
      .update(workerProfile)
      .set({ companyName: '  ', departureAddress: null })
      .where(eq(workerProfile.id, id))

    const body = (await (await app.request(`/api/artisans/${id}`)).json()) as Summary & {
      serviceArea: { address: string }
    }
    expect(body.displayName).toBe('Sans société')
    expect(body.serviceArea.address).toBe('1 rue du Test')

    await db.update(workerProfile).set({ address: null }).where(eq(workerProfile.id, id))
    const again = (await (await app.request(`/api/artisans/${id}`)).json()) as {
      serviceArea: { address: string }
    }
    expect(again.serviceArea.address).toBe('')
  })
})

describe('artisan routes mounted next to the search', () => {
  it('still protects the creation route', async () => {
    const res = await app.request('/api/artisans', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
      body: '{}',
    })
    expect(res.status).toBe(401)
  })
})
