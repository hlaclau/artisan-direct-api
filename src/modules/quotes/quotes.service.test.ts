import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '../../db/index.ts'
import {
  intervention,
  interventionSubmission,
  quote,
  trade,
  user,
  workerProfile,
} from '../../db/schema.ts'
import type { CreateBody } from './quotes.schemas.ts'
import * as service from './quotes.service.ts'

const userIds: string[] = []
let tradeId: string

const createUser = async (role: 'customer' | 'worker') => {
  const id = crypto.randomUUID()
  userIds.push(id)
  await db.insert(user).values({ id, name: role, email: `quote-${role}-${id}@example.com`, role })
  return id
}

const customer = async () => ({ id: await createUser('customer'), role: 'customer' as const })

// The signup trigger creates the worker profile row.
const worker = async () => {
  const id = await createUser('worker')
  const [profile] = await db
    .update(workerProfile)
    .set({ validationStatus: 'approved' })
    .where(eq(workerProfile.userId, id))
    .returning({ id: workerProfile.id })
  return { id, role: 'worker' as const, workerId: profile!.id }
}

// A submitted intervention of the customer, sent to the given artisans.
const submitted = async (owner: { id: string }, artisans: { workerId: string }[]) => {
  const id = crypto.randomUUID()
  await db.insert(intervention).values({
    id,
    customerId: owner.id,
    tradeId,
    title: 'Fuite sous évier',
    description: "L'eau coule sous l'évier depuis ce matin",
    street: '12 rue de la République',
    postalCode: '69001',
    city: 'Lyon',
    status: 'submitted',
  })
  if (artisans.length > 0)
    await db.insert(interventionSubmission).values(
      artisans.map((artisan) => ({
        id: crypto.randomUUID(),
        interventionId: id,
        workerId: artisan.workerId,
      })),
    )
  return id
}

const daysFromNow = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)

const body = (interventionId: string, overrides: Partial<CreateBody> = {}): CreateBody => ({
  interventionId,
  lines: [
    { label: 'Remplacement du siphon', quantity: 1, unitPriceCents: 4500 },
    { label: "Main d'oeuvre (h)", quantity: 1.5, unitPriceCents: 5000 },
  ],
  validUntil: daysFromNow(30),
  send: true,
  ...overrides,
})

const query = { page: 1, pageSize: 20 }

const interventionStatus = async (id: string) =>
  (await db.select().from(intervention).where(eq(intervention.id, id)))[0]?.status

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: string }) => {
  if (!result.ok) throw new Error(`unexpected failure: ${result.error}`)
  return result.value
}

beforeAll(async () => {
  const [row] = await db.select({ id: trade.id }).from(trade).limit(1)
  tradeId = row!.id
})

afterAll(async () => {
  if (userIds.length === 0) return
  // worker_profile has no ON DELETE CASCADE on its user, so it goes first.
  await db.delete(workerProfile).where(inArray(workerProfile.userId, userIds))
  await db.delete(user).where(inArray(user.id, userIds))
})

describe('create', () => {
  it('computes the total, sends the quote and marks the request quoted', async () => {
    const owner = await customer()
    const artisan = await worker()
    const id = await submitted(owner, [artisan])

    const created = unwrap(await service.create(artisan.id, body(id)))

    expect(created).toMatchObject({
      interventionId: id,
      artisanId: artisan.workerId,
      totalCents: 12000,
      currency: 'EUR',
      status: 'sent',
      message: null,
    })
    expect(created.lines).toHaveLength(2)
    expect(await interventionStatus(id)).toBe('quoted')
    const [submission] = await db
      .select()
      .from(interventionSubmission)
      .where(eq(interventionSubmission.interventionId, id))
    expect(submission?.status).toBe('quoted')
  })

  it('keeps a draft private and leaves the request untouched', async () => {
    const owner = await customer()
    const artisan = await worker()
    const id = await submitted(owner, [artisan])

    const draft = unwrap(await service.create(artisan.id, body(id, { send: false })))

    expect(draft.status).toBe('draft')
    expect(await interventionStatus(id)).toBe('submitted')
  })

  it('refuses a request that was not sent to the artisan', async () => {
    const owner = await customer()
    const addressed = await worker()
    const stranger = await worker()
    const id = await submitted(owner, [addressed])

    expect(await service.create(stranger.id, body(id))).toEqual({
      ok: false,
      error: 'not_addressed',
    })
  })

  it('refuses unknown interventions, past dates, duplicates and closed requests', async () => {
    const owner = await customer()
    const artisan = await worker()
    const id = await submitted(owner, [artisan])

    expect(await service.create(artisan.id, body('nope'))).toEqual({
      ok: false,
      error: 'not_found',
    })
    expect(await service.create(artisan.id, body(id, { validUntil: daysFromNow(-1) }))).toEqual({
      ok: false,
      error: 'invalid_date',
    })
    unwrap(await service.create(artisan.id, body(id)))
    expect(await service.create(artisan.id, body(id))).toEqual({
      ok: false,
      error: 'already_quoted',
    })

    await db.update(intervention).set({ status: 'cancelled' }).where(eq(intervention.id, id))
    const other = await worker()
    await db
      .insert(interventionSubmission)
      .values({ id: crypto.randomUUID(), interventionId: id, workerId: other.workerId })
    expect(await service.create(other.id, body(id))).toEqual({
      ok: false,
      error: 'intervention_closed',
    })
  })
})

describe('update', () => {
  it('replaces the lines, recomputes the total and sends a draft', async () => {
    const owner = await customer()
    const artisan = await worker()
    const id = await submitted(owner, [artisan])
    const draft = unwrap(await service.create(artisan.id, body(id, { send: false })))

    const updated = unwrap(
      await service.update(artisan.id, draft.id, {
        lines: [{ label: 'Forfait', quantity: 2, unitPriceCents: 1000 }],
        message: 'Merci',
        send: true,
      }),
    )

    expect(updated).toMatchObject({ totalCents: 2000, message: 'Merci', status: 'sent' })
    expect(updated.lines).toEqual([{ label: 'Forfait', quantity: 2, unitPriceCents: 1000 }])
    expect(await interventionStatus(id)).toBe('quoted')
  })

  it('is reserved to the owning artisan and to editable quotes', async () => {
    const owner = await customer()
    const artisan = await worker()
    const other = await worker()
    const id = await submitted(owner, [artisan])
    const sent = unwrap(await service.create(artisan.id, body(id)))

    expect(await service.update(other.id, sent.id, { message: 'x' })).toEqual({
      ok: false,
      error: 'forbidden',
    })
    expect(await service.update(artisan.id, 'nope', { message: 'x' })).toEqual({
      ok: false,
      error: 'not_found',
    })
    // A sent quote cannot go back to draft
    expect(await service.update(artisan.id, sent.id, { send: false })).toEqual({
      ok: false,
      error: 'not_editable',
    })

    unwrap(await service.decline(owner.id, sent.id))
    expect(await service.update(artisan.id, sent.id, { message: 'x' })).toEqual({
      ok: false,
      error: 'not_editable',
    })
  })
})

describe('listFor and findVisible', () => {
  it('shows a customer the received quotes only, never drafts', async () => {
    const owner = await customer()
    const stranger = await customer()
    const first = await worker()
    const second = await worker()
    const id = await submitted(owner, [first, second])
    const sent = unwrap(await service.create(first.id, body(id)))
    const draft = unwrap(await service.create(second.id, body(id, { send: false })))

    const mine = await service.listFor(owner, query)
    expect(mine.data.map((q) => q.id)).toEqual([sent.id])
    expect(mine.meta.total).toBe(1)
    expect((await service.listFor(stranger, query)).data).toEqual([])

    expect(unwrap(await service.findVisible(owner, sent.id)).id).toBe(sent.id)
    expect(await service.findVisible(owner, draft.id)).toEqual({ ok: false, error: 'not_found' })
    expect(await service.findVisible(stranger, sent.id)).toEqual({ ok: false, error: 'forbidden' })
  })

  it('shows an artisan their own quotes, drafts included', async () => {
    const owner = await customer()
    const first = await worker()
    const second = await worker()
    const id = await submitted(owner, [first, second])
    const draft = unwrap(await service.create(first.id, body(id, { send: false })))
    unwrap(await service.create(second.id, body(id)))

    const own = await service.listFor(first, { ...query, status: 'draft' })
    expect(own.data.map((q) => q.id)).toEqual([draft.id])
    expect(await service.findVisible(second, draft.id)).toEqual({ ok: false, error: 'forbidden' })
    expect(unwrap(await service.findVisible(first, draft.id)).status).toBe('draft')
  })
})

describe('accept and decline', () => {
  it('accepts a quote, declines the others and moves the request to accepted', async () => {
    const owner = await customer()
    const first = await worker()
    const second = await worker()
    const id = await submitted(owner, [first, second])
    const winner = unwrap(await service.create(first.id, body(id)))
    const loser = unwrap(await service.create(second.id, body(id)))

    expect(unwrap(await service.accept(owner.id, winner.id)).status).toBe('accepted')

    expect(unwrap(await service.findVisible(owner, loser.id)).status).toBe('declined')
    expect(await interventionStatus(id)).toBe('accepted')
    expect(await service.accept(owner.id, winner.id)).toEqual({ ok: false, error: 'not_sent' })
  })

  it('declines a quote once, without touching the request', async () => {
    const owner = await customer()
    const artisan = await worker()
    const id = await submitted(owner, [artisan])
    const sent = unwrap(await service.create(artisan.id, body(id)))

    expect(unwrap(await service.decline(owner.id, sent.id)).status).toBe('declined')
    expect(await interventionStatus(id)).toBe('quoted')
    expect(await service.decline(owner.id, sent.id)).toEqual({ ok: false, error: 'not_sent' })
  })

  it('only lets the receiving customer decide, and hides drafts', async () => {
    const owner = await customer()
    const stranger = await customer()
    const artisan = await worker()
    const id = await submitted(owner, [artisan])
    const sent = unwrap(await service.create(artisan.id, body(id)))

    expect(await service.accept(stranger.id, sent.id)).toEqual({ ok: false, error: 'forbidden' })
    expect(await service.decline(stranger.id, sent.id)).toEqual({ ok: false, error: 'forbidden' })
    expect(await service.accept(owner.id, 'nope')).toEqual({ ok: false, error: 'not_found' })

    await db.update(quote).set({ status: 'draft' }).where(eq(quote.id, sent.id))
    expect(await service.accept(owner.id, sent.id)).toEqual({ ok: false, error: 'not_found' })
  })

  it('expires outdated quotes and refuses to accept them', async () => {
    const owner = await customer()
    const artisan = await worker()
    const id = await submitted(owner, [artisan])
    const sent = unwrap(await service.create(artisan.id, body(id)))
    await db
      .update(quote)
      .set({ validUntil: daysFromNow(-1) })
      .where(eq(quote.id, sent.id))

    expect(await service.accept(owner.id, sent.id)).toEqual({ ok: false, error: 'expired' })
    expect(unwrap(await service.findVisible(owner, sent.id)).status).toBe('expired')
    expect(await interventionStatus(id)).toBe('quoted')
  })
})
