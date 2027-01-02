import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from '../../../app.ts'
import { db } from '../../../db/index.ts'
import { user, workerProfile, workerServicePrices, workerServices } from '../../../db/schema.ts'
import type { SearchQuery } from './search.schemas.ts'
import { type Candidate, searchArtisans } from './search.service.ts'

describe('maximum distance and rating sort (service)', () => {
  const candidate = (name: string, overrides: Partial<Candidate> = {}): Candidate => ({
    id: name,
    displayName: name,
    description: null,
    city: null,
    trades: [],
    rates: { hourlyRate: null, travelFee: null },
    ratingAverage: null,
    reviewCount: 0,
    distanceKm: null,
    latitude: null,
    longitude: null,
    serviceRadiusKm: 100,
    ...overrides,
  })
  const query = (overrides: Partial<SearchQuery> = {}): SearchQuery => ({
    sort: 'relevance',
    page: 1,
    pageSize: 20,
    ...overrides,
  })
  const names = (candidates: Candidate[], overrides: Partial<SearchQuery> = {}) =>
    searchArtisans(candidates, query(overrides)).data.map((artisan) => artisan.displayName)

  // About 0, 11, 22 and 111 km north of the point (1 degree of latitude is 111.2 km)
  const point = { lat: 45, lng: 5 }
  const at = (latitude: number) => ({ latitude, longitude: 5 })
  const area = [
    candidate('Zoé', at(45)),
    candidate('Yann', at(45.1)),
    candidate('Xavier', at(45.2)),
    candidate('Wilfried', { ...at(46), serviceRadiusKm: 200 }),
  ]

  it('keeps only artisans within the maximum distance, closest first', () => {
    expect(names(area, { ...point, maxDistanceKm: 25 })).toEqual(['Zoé', 'Yann', 'Xavier'])
    expect(names(area, { ...point, maxDistanceKm: 15 })).toEqual(['Zoé', 'Yann'])
    expect(names(area, { ...point, maxDistanceKm: 0.5 })).toEqual(['Zoé'])
    expect(names(area, { ...point, maxDistanceKm: 500 })).toHaveLength(4)
  })

  it('never returns an artisan farther than the maximum distance', () => {
    const { data } = searchArtisans(area, query({ ...point, maxDistanceKm: 15 }))
    expect(data.length).toBeGreaterThan(0)
    for (const artisan of data) expect(artisan.distanceKm).toBeLessThanOrEqual(15)
  })

  it('keeps the artisan sitting exactly at the maximum distance', () => {
    const [yann] = searchArtisans(area, query({ ...point })).data.filter((a) => a.id === 'Yann')
    const limit = yann!.distanceKm!
    expect(names(area, { ...point, maxDistanceKm: limit })).toContain('Yann')
    expect(names(area, { ...point, maxDistanceKm: limit - 0.1 })).not.toContain('Yann')
  })

  it('compares the distance the client sees, rounded to one decimal', () => {
    // Raw distance is 11.1195 km: shown as 11.1, so a 11.1 km limit keeps it
    const { data } = searchArtisans(area, query({ ...point, maxDistanceKm: 11.1 }))
    expect(data.map((artisan) => [artisan.displayName, artisan.distanceKm])).toEqual([
      ['Zoé', 0],
      ['Yann', 11.1],
    ])
  })

  it('still applies the service radius on top of the maximum distance', () => {
    const narrow = [candidate('Étroit', { ...at(45.1), serviceRadiusKm: 5 }), ...area]
    expect(names(narrow, { ...point, maxDistanceKm: 25 })).toEqual(['Zoé', 'Yann', 'Xavier'])
  })

  it('drops artisans without coordinates and keeps the total of the filtered set', () => {
    const withoutArea = [candidate('Sans zone'), ...area]
    const result = searchArtisans(
      withoutArea,
      query({ ...point, maxDistanceKm: 25, page: 2, pageSize: 2 }),
    )
    expect(result.total).toBe(3)
    expect(result.data.map((artisan) => artisan.displayName)).toEqual(['Xavier'])
  })

  it('combines with the other filters and with sorts', () => {
    const priced = [
      candidate('Zoé', { ...at(45), rates: { hourlyRate: 80, travelFee: null } }),
      candidate('Yann', { ...at(45.1), rates: { hourlyRate: 40, travelFee: null } }),
      candidate('Xavier', { ...at(45.2), rates: { hourlyRate: 20, travelFee: null } }),
    ]
    expect(names(priced, { ...point, maxDistanceKm: 15, sort: 'price' })).toEqual(['Yann', 'Zoé'])
    expect(names(priced, { ...point, maxDistanceKm: 25, maxHourlyRate: 50 })).toEqual([
      'Yann',
      'Xavier',
    ])
    expect(names(priced, { ...point, maxDistanceKm: 25, sort: 'distance' })).toEqual([
      'Zoé',
      'Yann',
      'Xavier',
    ])
  })

  it('does not change the results when no maximum distance is given', () => {
    expect(names(area, point)).toEqual(['Zoé', 'Yann', 'Xavier', 'Wilfried'])
    expect(names(area)).toEqual(['Wilfried', 'Xavier', 'Yann', 'Zoé'])
  })

  it('sorts by rating, best first, artisans without a rating last', () => {
    const rated = [
      candidate('Bruno'),
      candidate('Alice', { ratingAverage: 3.5, reviewCount: 2 }),
      candidate('Chloé', { ratingAverage: 4.8, reviewCount: 10 }),
      candidate('David', { ratingAverage: 4.8, reviewCount: 3 }),
    ]
    expect(names(rated, { sort: 'rating' })).toEqual(['Chloé', 'David', 'Alice', 'Bruno'])
  })

  it('sorts by name for the rating sort while nobody has a rating', () => {
    expect(names(area, { sort: 'rating' })).toEqual(['Wilfried', 'Xavier', 'Yann', 'Zoé'])
  })

  it('combines the rating sort with the maximum distance and a minimum rating', () => {
    const rated = [
      candidate('Zoé', { ...at(45), ratingAverage: 3 }),
      candidate('Yann', { ...at(45.1), ratingAverage: 5 }),
      candidate('Xavier', { ...at(45.2), ratingAverage: 4 }),
      candidate('Wilfried', { ...at(46), ratingAverage: 5 }),
    ]
    expect(names(rated, { ...point, maxDistanceKm: 25, sort: 'rating' })).toEqual([
      'Yann',
      'Xavier',
      'Zoé',
    ])
    expect(names(rated, { ...point, maxDistanceKm: 25, sort: 'rating', minRating: 4 })).toEqual([
      'Yann',
      'Xavier',
    ])
  })
})

// Tests share one database: every artisan carries this tag so searches only see ours
const tag = `d${crypto.randomUUID().slice(0, 8)}`
const emails: string[] = []

// The searched point, and artisans due north of it (1 degree of latitude is 111.2 km)
const point = { lat: 45.767, lng: 4.836 }
const northOf = (km: number) => (point.lat + km / 111.195).toFixed(7)

const createArtisan = async (
  name: string,
  {
    km,
    radiusKm = 50,
    job,
    hourlyRate,
  }: { km?: number; radiusKm?: number; job?: string; hourlyRate?: number },
) => {
  const email = `distance-${crypto.randomUUID()}@example.com`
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
      departureLatitude: km === undefined ? null : northOf(km),
      departureLongitude: km === undefined ? null : point.lng.toFixed(7),
      serviceRadiusKm: radiusKm,
      validationStatus: 'approved',
    })
    .where(eq(workerProfile.id, id))

  if (job) {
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

type Summary = { id: string; displayName: string; distanceKm: number | null }
type Page = { data: Summary[]; meta: { page: number; pageSize: number; total: number } }

const search = async (params: Record<string, string | number> = {}) => {
  const query = new URLSearchParams({ q: tag, ...params } as Record<string, string>)
  const res = await app.request(`/api/artisans?${query}`)
  return { res, body: (await res.json()) as Page }
}
const names = ({ data }: Page) => data.map((artisan) => artisan.displayName.replace(`${tag} `, ''))

beforeAll(async () => {
  await createArtisan('Proche', { km: 2, job: 'Plomberie', hourlyRate: 60 })
  await createArtisan('Moyen', { km: 8, job: 'Plomberie', hourlyRate: 40 })
  await createArtisan('Loin', { km: 15, job: 'Électricité', hourlyRate: 30 })
  // 5 km away but working within 3 km only: never found from the point
  await createArtisan('Rayon court', { km: 5, radiusKm: 3, job: 'Plomberie', hourlyRate: 10 })
  await createArtisan('Sans zone', { job: 'Plomberie', hourlyRate: 20 })
})

afterAll(async () => {
  const owners = await db.select({ id: user.id }).from(user).where(inArray(user.email, emails))
  const userIds = owners.map((owner) => owner.id)
  if (userIds.length === 0) return

  // Services and prices are deleted with the profile
  await db.delete(workerProfile).where(inArray(workerProfile.userId, userIds))
  await db.delete(user).where(inArray(user.id, userIds))
})

describe('GET /api/artisans with maxDistanceKm', () => {
  it('keeps the artisans within the maximum distance, closest first', async () => {
    const { res, body } = await search({ ...point, maxDistanceKm: 10 })
    expect(res.status).toBe(200)
    expect(names(body)).toEqual(['Proche', 'Moyen'])
    expect(body.meta).toEqual({ page: 1, pageSize: 20, total: 2 })
    for (const artisan of body.data) expect(artisan.distanceKm).toBeLessThanOrEqual(10)

    expect(names((await search({ ...point, maxDistanceKm: 5 })).body)).toEqual(['Proche'])
    expect(names((await search({ ...point, maxDistanceKm: 20 })).body)).toEqual([
      'Proche',
      'Moyen',
      'Loin',
    ])
  })

  it('returns nothing, with a zero total, when nobody is close enough', async () => {
    const { res, body } = await search({ ...point, maxDistanceKm: 0.5 })
    expect(res.status).toBe(200)
    expect(body.data).toEqual([])
    expect(body.meta.total).toBe(0)
  })

  it('includes an artisan sitting exactly at the maximum distance', async () => {
    const { body: all } = await search({ ...point })
    const moyen = all.data.find((artisan) => artisan.displayName.endsWith('Moyen'))!
    expect(moyen.distanceKm).toBeCloseTo(8, 0)

    expect(names((await search({ ...point, maxDistanceKm: moyen.distanceKm! })).body)).toEqual([
      'Proche',
      'Moyen',
    ])
    expect(
      names((await search({ ...point, maxDistanceKm: moyen.distanceKm! - 0.1 })).body),
    ).toEqual(['Proche'])
  })

  it('does not change the results when it is left out', async () => {
    expect(names((await search({ ...point })).body)).toEqual(['Proche', 'Moyen', 'Loin'])
    // Without a point, artisans with no area are still listed
    expect((await search()).body.meta.total).toBe(5)
  })

  it('combines with the other filters and sorts', async () => {
    expect(names((await search({ ...point, maxDistanceKm: 10, trade: 'plomberie' })).body)).toEqual(
      ['Proche', 'Moyen'],
    )
    expect(names((await search({ ...point, maxDistanceKm: 20, maxHourlyRate: 50 })).body)).toEqual([
      'Moyen',
      'Loin',
    ])
    expect(names((await search({ ...point, maxDistanceKm: 20, sort: 'price' })).body)).toEqual([
      'Loin',
      'Moyen',
      'Proche',
    ])
    expect(names((await search({ ...point, maxDistanceKm: 20, sort: 'distance' })).body)).toEqual([
      'Proche',
      'Moyen',
      'Loin',
    ])
    expect(names((await search({ ...point, maxDistanceKm: 20, sort: 'rating' })).body)).toEqual([
      'Loin',
      'Moyen',
      'Proche',
    ])
    // No ratings yet: the minimum rating keeps nobody, whatever the distance
    expect((await search({ ...point, maxDistanceKm: 20, minRating: 1 })).body.meta.total).toBe(0)
  })

  it('reports the filtered total across pages', async () => {
    const first = (await search({ ...point, maxDistanceKm: 20, pageSize: 2 })).body
    expect(first.meta).toEqual({ page: 1, pageSize: 2, total: 3 })
    expect(names(first)).toEqual(['Proche', 'Moyen'])

    const second = (await search({ ...point, maxDistanceKm: 20, pageSize: 2, page: 2 })).body
    expect(second.meta).toEqual({ page: 2, pageSize: 2, total: 3 })
    expect(names(second)).toEqual(['Loin'])

    const past = (await search({ ...point, maxDistanceKm: 20, pageSize: 2, page: 3 })).body
    expect(past.data).toEqual([])
    expect(past.meta.total).toBe(3)
  })

  it('needs a searched point', async () => {
    const { res, body } = await search({ maxDistanceKm: 10 })
    expect(res.status).toBe(400)
    expect(JSON.stringify(body)).toContain('maxDistanceKm needs lat and lng')

    // A half point is refused too, by the lat and lng rule
    expect((await search({ maxDistanceKm: 10, lat: point.lat })).res.status).toBe(400)
    expect((await search({ maxDistanceKm: 10, lng: point.lng })).res.status).toBe(400)
  })

  it('rejects a distance that is not a positive number', async () => {
    for (const value of ['0', '-5', 'abc', '']) {
      const query = new URLSearchParams({ q: tag, lat: '45', lng: '4', maxDistanceKm: value })
      expect((await app.request(`/api/artisans?${query}`)).status).toBe(400)
    }
  })

  it('is documented in the OpenAPI contract', async () => {
    const doc = (await (await app.request('/openapi.json')).json()) as {
      paths: Record<
        string,
        {
          get: {
            parameters: { name: string; in: string; required?: boolean; description?: string }[]
          }
        }
      >
    }
    const parameter = doc.paths['/api/artisans']!.get.parameters.find(
      ({ name }) => name === 'maxDistanceKm',
    )
    expect(parameter).toMatchObject({ in: 'query' })
    expect(parameter!.required).toBeFalsy()
    expect(parameter!.description).toContain('lat')
  })
})
