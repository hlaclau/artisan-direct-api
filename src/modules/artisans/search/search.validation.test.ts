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

// ADP-143: the search never takes artisans that are not validated (pending, rejected) into account.
// Every fixture below is a complete profile that matches every filter, so the validation status is
// the only thing that can keep an artisan out of the results.

// Tests share one database: each group of artisans carries its own tag so searches only see ours
const newTag = () => `t${crypto.randomUUID().slice(0, 8)}`
const tag = newTag()
const lifecycleTag = newTag()
const password = 'correct-horse-battery'
const userIds: string[] = []
const emails: string[] = []

const lyon = { latitude: '45.7670000', longitude: '4.8360000' }
const nearLyon = { lat: 45.75, lng: 4.85 }

const siret = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(14)), (byte) => String(byte % 10)).join('')

// A complete profile offering plumbing at 40 EUR/h around Lyon: it matches every search below.
const createArtisan = async (
  label: string,
  fixtureTag: string,
  overrides: Partial<typeof workerProfile.$inferInsert> = {},
) => {
  const userId = crypto.randomUUID()
  userIds.push(userId)
  await db.insert(user).values({
    id: userId,
    name: label,
    email: `search-validation-${userId}@example.com`,
    role: 'worker',
  })

  // The signup trigger already created the (pending) profile row: fill it in
  const [profile] = await db
    .update(workerProfile)
    .set({
      companyName: `${fixtureTag} ${label}`,
      siret: siret(),
      phone: '0612345678',
      description: `Description de ${label}`,
      address: '1 rue du Test',
      postalCode: '69001',
      city: 'Lyon',
      departureAddress: '1 rue du Test',
      departurePostalCode: '69001',
      departureCity: 'Lyon',
      departureLatitude: lyon.latitude,
      departureLongitude: lyon.longitude,
      serviceRadiusKm: 30,
      ...overrides,
    })
    .where(eq(workerProfile.userId, userId))
    .returning({ id: workerProfile.id })
  const id = profile!.id

  const serviceId = crypto.randomUUID()
  await db
    .insert(workerServices)
    .values({ id: serviceId, workerId: id, name: 'Plomberie', job: 'Plomberie' })
  await db
    .insert(workerServicePrices)
    .values({ id: crypto.randomUUID(), serviceId, pricingType: 'hourly', amount: '40.00' })
  await db.insert(workerPhotos).values({
    id: crypto.randomUUID(),
    workerId: id,
    name: 'chantier.jpg',
    fileUrl: 'https://example.com/chantier.jpg',
  })
  return id
}

type Summary = { id: string; displayName: string }
type Page = { data: Summary[]; meta: { page: number; pageSize: number; total: number } }

const search = async (params: Record<string, string | number> = {}, searchTag = tag) => {
  const query = new URLSearchParams({ q: searchTag, ...params } as Record<string, string>)
  const res = await app.request(`/api/artisans?${query}`)
  expect(res.status).toBe(200)
  return (await res.json()) as Page
}

const getProfile = (id: string) => app.request(`/api/artisans/${id}`)

const ids = {} as Record<'approved' | 'pending' | 'rejected', string>

beforeAll(async () => {
  ids.approved = await createArtisan('Approuvé', tag, { validationStatus: 'approved' })
  ids.pending = await createArtisan('En attente', tag, { validationStatus: 'pending' })
  ids.rejected = await createArtisan('Refusé', tag, {
    validationStatus: 'rejected',
    validationReason: 'Documents illisibles',
  })
})

afterAll(async () => {
  const owners = emails.length
    ? await db.select({ id: user.id }).from(user).where(inArray(user.email, emails))
    : []
  const allIds = [...userIds, ...owners.map((owner) => owner.id)]
  if (allIds.length === 0) return

  // Services, prices and photos are deleted with the profile
  await db.delete(workerProfile).where(inArray(workerProfile.userId, allIds))
  await db.delete(user).where(inArray(user.id, allIds))
})

describe('GET /api/artisans never lists an artisan that is not validated', () => {
  const searches: [string, Record<string, string | number>][] = [
    ['without filter', {}],
    ['by trade', { trade: 'plomberie' }],
    ['by maximum hourly rate', { maxHourlyRate: 100 }],
    ['by position', nearLyon],
    ['by position, closest first', { ...nearLyon, sort: 'distance' }],
    ['sorted by price', { sort: 'price' }],
    ['sorted by rating', { sort: 'rating' }],
    ['with the largest page', { pageSize: 100 }],
    [
      'with every filter at once',
      { trade: 'plomberie', maxHourlyRate: 100, ...nearLyon, sort: 'distance', pageSize: 100 },
    ],
  ]

  it.each(searches)('%s: only the approved artisan is returned', async (_label, params) => {
    const body = await search(params)

    expect(body.data.map((artisan) => artisan.id)).toEqual([ids.approved])
    expect(body.meta.total).toBe(1)
  })

  it('does not find a pending or a rejected artisan by its exact name either', async () => {
    for (const label of ['En attente', 'Refusé']) {
      const body = await search({ q: `${tag} ${label}` })
      expect(body.data).toEqual([])
      expect(body.meta.total).toBe(0)
    }
  })

  it('only counts approved artisans in the pagination', async () => {
    const first = await search({ pageSize: 1, page: 1 })
    expect(first.data.map((artisan) => artisan.id)).toEqual([ids.approved])
    expect(first.meta).toEqual({ page: 1, pageSize: 1, total: 1 })

    const second = await search({ pageSize: 1, page: 2 })
    expect(second.data).toEqual([])
    expect(second.meta.total).toBe(1)
  })
})

describe('GET /api/artisans/{id} only shows a validated artisan', () => {
  it('returns the profile of an approved artisan', async () => {
    const res = await getProfile(ids.approved)
    expect(res.status).toBe(200)
    expect(((await res.json()) as Summary).id).toBe(ids.approved)
  })

  it.each(['pending', 'rejected'] as const)('answers 404 for a %s artisan', async (status) => {
    const res = await getProfile(ids[status])
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ message: 'Artisan not found' })
  })
})

describe('the search follows the decision of the admin', () => {
  const postAuth = (path: string, body: unknown) =>
    app.request(`/api/auth${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
      body: JSON.stringify(body),
    })

  const adminCookie = async () => {
    const email = `search-validation-admin-${crypto.randomUUID()}@example.com`
    emails.push(email)
    await postAuth('/sign-up/email', { email, password, name: 'Admin', signupRole: 'customer' })
    await db.update(user).set({ role: 'admin' }).where(eq(user.email, email))
    const res = await postAuth('/sign-in/email', { email, password })
    expect(res.status).toBe(200)
    return res.headers
      .getSetCookie()
      .map((cookie) => cookie.split(';')[0])
      .join('; ')
  }

  it('shows the artisan only while the profile is approved', async () => {
    const cookie = await adminCookie()
    const id = await createArtisan('Décidé', lifecycleTag)
    const decide = (action: 'approve' | 'reject') =>
      app.request(`/api/admin/artisans/${id}/${action}`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: action === 'reject' ? JSON.stringify({ reason: 'Documents illisibles' }) : undefined,
      })
    const expectVisible = async (visible: boolean) => {
      const body = await search({}, lifecycleTag)
      expect(body.data.map((artisan) => artisan.id)).toEqual(visible ? [id] : [])
      expect((await getProfile(id)).status).toBe(visible ? 200 : 404)
    }

    // A new profile waits for the admin
    await expectVisible(false)

    expect((await decide('approve')).status).toBe(200)
    await expectVisible(true)

    // Rejecting an artisan that was already approved takes it out right away
    expect((await decide('reject')).status).toBe(200)
    await expectVisible(false)

    expect((await decide('approve')).status).toBe(200)
    await expectVisible(true)
  })
})
