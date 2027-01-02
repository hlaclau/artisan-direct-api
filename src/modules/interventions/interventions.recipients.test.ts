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

// ADP-143: an artisan that is not validated can neither be proposed to a customer nor receive a request.

const password = 'correct-horse-battery'
const workerUserIds: string[] = []
const customerEmails: string[] = []

const siret = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(14)), (byte) => String(byte % 10)).join('')

const completeFields = (companyName: string) => ({
  companyName,
  siret: siret(),
  phone: '0612345678',
  address: '12 rue de la République',
  postalCode: '69001',
  city: 'Lyon',
  departureAddress: '12 rue de la République',
  departurePostalCode: '69001',
  departureCity: 'Lyon',
})

const createWorker = async (
  label: string,
  overrides: Partial<typeof workerProfile.$inferInsert> = {},
) => {
  const userId = crypto.randomUUID()
  workerUserIds.push(userId)
  await db.insert(user).values({
    id: userId,
    name: label,
    email: `recipients-${userId}@example.com`,
    role: 'worker',
  })
  // The signup trigger already created the (pending) profile row: fill it in
  const [profile] = await db
    .update(workerProfile)
    .set(overrides)
    .where(eq(workerProfile.userId, userId))
    .returning({ id: workerProfile.id })
  return profile!.id
}

const setStatus = (id: string, validationStatus: 'pending' | 'approved' | 'rejected') =>
  db
    .update(workerProfile)
    .set({
      validationStatus,
      validationReason: validationStatus === 'rejected' ? 'Documents illisibles' : null,
    })
    .where(eq(workerProfile.id, id))

const postAuth = (path: string, body: unknown) =>
  app.request(`/api/auth${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
    body: JSON.stringify(body),
  })

const customerCookie = async () => {
  const email = `recipients-customer-${crypto.randomUUID()}@example.com`
  customerEmails.push(email)
  await postAuth('/sign-up/email', { email, password, name: 'Client', signupRole: 'customer' })
  const res = await postAuth('/sign-in/email', { email, password })
  expect(res.status).toBe(200)
  return res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ')
}

const call = (cookie: string, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })

let tradeId: string
const ids = {} as Record<
  'approved' | 'pending' | 'rejected' | 'approvedEmpty' | 'approvedNoSiret' | 'approvedBlankName',
  string
>

beforeAll(async () => {
  const [row] = await db.select({ id: trade.id }).from(trade).limit(1)
  tradeId = row!.id

  ids.approved = await createWorker('Approuvé', {
    ...completeFields('Approuvé Plomberie'),
    validationStatus: 'approved',
  })
  ids.pending = await createWorker('En attente', {
    ...completeFields('Attente Plomberie'),
    validationStatus: 'pending',
  })
  ids.rejected = await createWorker('Refusé', {
    ...completeFields('Refusé Plomberie'),
    validationStatus: 'rejected',
    validationReason: 'Documents illisibles',
  })
  // Approved but the profile lacks what the shared completeness predicate requires
  ids.approvedEmpty = await createWorker('Vide', { validationStatus: 'approved' })
  ids.approvedNoSiret = await createWorker('Sans SIRET', {
    ...completeFields('Sans SIRET Plomberie'),
    siret: null,
    validationStatus: 'approved',
  })
  ids.approvedBlankName = await createWorker('Sans nom', {
    ...completeFields('   '),
    validationStatus: 'approved',
  })
})

afterAll(async () => {
  const customers = customerEmails.length
    ? await db.select({ id: user.id }).from(user).where(inArray(user.email, customerEmails))
    : []
  const customerIds = customers.map((customer) => customer.id)

  // Requests and submissions are deleted with their user or profile. worker_profile has no
  // ON DELETE CASCADE on its user, so it goes first.
  if (workerUserIds.length > 0) {
    await db.delete(workerProfile).where(inArray(workerProfile.userId, workerUserIds))
  }
  await db.delete(user).where(inArray(user.id, [...workerUserIds, ...customerIds]))
})

describe('GET /api/interventions/artisans', () => {
  // The list holds every artisan of the database: keep the given ones
  const listed = async (cookie: string, among: string[]) => {
    const res = await call(cookie, 'GET', '/api/interventions/artisans')
    expect(res.status).toBe(200)
    const { data } = (await res.json()) as { data: { id: string }[] }
    return data.map((artisan) => artisan.id).filter((id) => among.includes(id))
  }

  it('only proposes approved artisans with a complete profile', async () => {
    expect(await listed(await customerCookie(), Object.values(ids))).toEqual([ids.approved])
  })

  it('follows the validation status of the profile', async () => {
    const cookie = await customerCookie()
    const id = await createWorker('Décidé', {
      ...completeFields('Décidé Plomberie'),
      validationStatus: 'approved',
    })
    expect(await listed(cookie, [id])).toEqual([id])

    await setStatus(id, 'rejected')
    expect(await listed(cookie, [id])).toEqual([])

    await setStatus(id, 'pending')
    expect(await listed(cookie, [id])).toEqual([])

    await setStatus(id, 'approved')
    expect(await listed(cookie, [id])).toEqual([id])
  })
})

describe('POST /api/interventions/{id}/submissions', () => {
  const createDraft = async (cookie: string) => {
    const res = await call(cookie, 'POST', '/api/interventions', {
      tradeId,
      title: 'Fuite sous évier',
      description: "L'eau coule sous l'évier depuis ce matin",
      urgency: 'normal',
      address: { street: '12 rue de la République', postalCode: '69001', city: 'Lyon' },
    })
    expect(res.status).toBe(201)
    return ((await res.json()) as { id: string }).id
  }

  const untouched = async (id: string) => {
    const [row] = await db
      .select({ status: intervention.status })
      .from(intervention)
      .where(eq(intervention.id, id))
    const submissions = await db
      .select({ id: interventionSubmission.id })
      .from(interventionSubmission)
      .where(eq(interventionSubmission.interventionId, id))
    return { status: row?.status, submissions: submissions.length }
  }

  it.each([
    ['pending', () => [ids.pending]],
    ['rejected', () => [ids.rejected]],
    ['approved next to a pending one', () => [ids.approved, ids.pending]],
    ['approved next to a rejected one', () => [ids.approved, ids.rejected]],
  ])('refuses %s artisan(s) and keeps the request a draft', async (_label, artisanIds) => {
    const cookie = await customerCookie()
    const id = await createDraft(cookie)

    const res = await call(cookie, 'POST', `/api/interventions/${id}/submissions`, {
      artisanIds: artisanIds(),
    })

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ message: 'Artisan not found' })
    expect(await untouched(id)).toEqual({ status: 'draft', submissions: 0 })
  })

  it('refuses an artisan rejected after being approved', async () => {
    const cookie = await customerCookie()
    const id = await createDraft(cookie)
    const target = await createWorker('Révoqué', {
      ...completeFields('Révoqué Plomberie'),
      validationStatus: 'approved',
    })
    await setStatus(target, 'rejected')

    const res = await call(cookie, 'POST', `/api/interventions/${id}/submissions`, {
      artisanIds: [target],
    })

    expect(res.status).toBe(404)
    expect(await untouched(id)).toEqual({ status: 'draft', submissions: 0 })
  })

  it('sends the request to an approved artisan with a complete profile', async () => {
    const cookie = await customerCookie()
    const id = await createDraft(cookie)

    const res = await call(cookie, 'POST', `/api/interventions/${id}/submissions`, {
      artisanIds: [ids.approved],
    })

    expect(res.status).toBe(201)
    expect(await untouched(id)).toEqual({ status: 'submitted', submissions: 1 })
  })
})
