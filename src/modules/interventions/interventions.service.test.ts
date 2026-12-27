import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '../../db/index.ts'
import {
  intervention,
  interventionSubmission,
  trade,
  user,
  workerProfile,
} from '../../db/schema.ts'
import * as service from './interventions.service.ts'
import type { CreateBody } from './interventions.schemas.ts'

const userIds: string[] = []
let tradeId: string

const createUser = async (role: 'customer' | 'worker') => {
  const id = crypto.randomUUID()
  userIds.push(id)
  await db.insert(user).values({ id, name: role, email: `svc-${role}-${id}@example.com`, role })
  return id
}

const customer = async () => ({ id: await createUser('customer'), role: 'customer' as const })

// The signup trigger creates the worker profile row: it only has to be approved.
const worker = async (overrides: Partial<typeof workerProfile.$inferInsert> = {}) => {
  const id = await createUser('worker')
  const [profile] = await db
    .update(workerProfile)
    .set({ validationStatus: 'approved', ...overrides })
    .where(eq(workerProfile.userId, id))
    .returning({ id: workerProfile.id })
  return { id, role: 'worker' as const, workerId: profile!.id }
}

const completeProfileFields = (companyName: string) => ({
  companyName,
  siret: Array.from({ length: 14 }, () => Math.floor(Math.random() * 10)).join(''),
  phone: '0612345678',
  address: '12 rue de la République',
  postalCode: '69001',
  city: 'Lyon',
  departureAddress: '12 rue de la République',
  departurePostalCode: '69001',
  departureCity: 'Lyon',
})

const body = (overrides: Partial<CreateBody> = {}): CreateBody => ({
  tradeId,
  title: 'Fuite sous évier',
  description: "L'eau coule sous l'évier depuis ce matin",
  urgency: 'normal',
  address: { street: '12 rue de la République', postalCode: '69001', city: 'Lyon' },
  ...overrides,
})

const query = (overrides: Partial<{ status: 'draft'; page: number; pageSize: number }> = {}) => ({
  page: 1,
  pageSize: 20,
  ...overrides,
})

const statusOf = async (id: string) => {
  const [row] = await db
    .select({ status: intervention.status })
    .from(intervention)
    .where(eq(intervention.id, id))
  return row?.status
}

const submissionCount = async (interventionId: string) =>
  (
    await db
      .select({ id: interventionSubmission.id })
      .from(interventionSubmission)
      .where(eq(interventionSubmission.interventionId, interventionId))
  ).length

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

describe('tradeExists', () => {
  it('tells known and unknown trades apart', async () => {
    expect(await service.tradeExists(tradeId)).toBe(true)
    expect(await service.tradeExists('nope')).toBe(false)
  })
})

describe('createDraft', () => {
  it('stores a draft owned by the customer', async () => {
    const owner = await customer()
    const created = await service.createDraft(owner.id, body({ urgency: 'urgent' }))

    expect(created).toMatchObject({
      tradeId,
      title: 'Fuite sous évier',
      urgency: 'urgent',
      status: 'draft',
      address: { city: 'Lyon', latitude: null, longitude: null },
    })
    const [row] = await db.select().from(intervention).where(eq(intervention.id, created.id))
    expect(row?.customerId).toBe(owner.id)
  })

  it('round-trips the coordinates as numbers', async () => {
    const owner = await customer()
    const created = await service.createDraft(
      owner.id,
      body({
        address: {
          street: 'rue',
          postalCode: '69001',
          city: 'Lyon',
          latitude: 45.767,
          longitude: 4.836,
        },
      }),
    )
    expect(created.address).toMatchObject({ latitude: 45.767, longitude: 4.836 })
  })
})

describe('listFor', () => {
  it("only returns the customer's own requests, newest first, with the total", async () => {
    const mine = await customer()
    const other = await customer()
    const first = await service.createDraft(mine.id, body({ title: 'Première demande' }))
    const second = await service.createDraft(mine.id, body({ title: 'Deuxième demande' }))
    await service.createDraft(other.id, body())

    const page = await service.listFor(mine, query())

    expect(page.data.map((i) => i.id)).toEqual([second.id, first.id])
    expect(page.meta).toEqual({ page: 1, pageSize: 20, total: 2 })
  })

  it('filters by status', async () => {
    const mine = await customer()
    const target = await worker()
    const sent = await service.createDraft(mine.id, body())
    const draft = await service.createDraft(mine.id, body())
    await service.submitDraft(mine.id, sent.id, [target.workerId])

    const drafts = await service.listFor(mine, query({ status: 'draft' }))

    expect(drafts.data.map((i) => i.id)).toEqual([draft.id])
    expect(drafts.meta.total).toBe(1)
  })

  it('paginates', async () => {
    const mine = await customer()
    for (let i = 0; i < 3; i++) await service.createDraft(mine.id, body())

    const second = await service.listFor(mine, query({ page: 2, pageSize: 2 }))

    expect(second.data).toHaveLength(1)
    expect(second.meta).toEqual({ page: 2, pageSize: 2, total: 3 })
  })

  it('gives an artisan only the requests sent to them', async () => {
    const owner = await customer()
    const target = await worker()
    const bystander = await worker()
    const sent = await service.createDraft(owner.id, body())
    await service.createDraft(owner.id, body())
    await service.submitDraft(owner.id, sent.id, [target.workerId])

    expect((await service.listFor(target, query())).data.map((i) => i.id)).toEqual([sent.id])
    expect((await service.listFor(bystander, query())).data).toEqual([])
  })

  it('gives an empty page to an artisan without a profile', async () => {
    const orphan = { id: await createUser('customer'), role: 'worker' as const }
    const page = await service.listFor(orphan, query())
    expect(page).toEqual({ data: [], meta: { page: 1, pageSize: 20, total: 0 } })
  })
})

describe('findVisible', () => {
  it('shows a request to its customer and to the artisans it was sent to', async () => {
    const owner = await customer()
    const target = await worker()
    const draft = await service.createDraft(owner.id, body())
    await service.submitDraft(owner.id, draft.id, [target.workerId])

    expect(await service.findVisible(owner, draft.id)).toMatchObject({ ok: true })
    expect(await service.findVisible(target, draft.id)).toMatchObject({ ok: true })
  })

  it('shows any request to an admin', async () => {
    const owner = await customer()
    const draft = await service.createDraft(owner.id, body())

    expect(await service.findVisible({ id: 'admin-id', role: 'admin' }, draft.id)).toMatchObject({
      ok: true,
    })
  })

  it('refuses another customer and an artisan it was not sent to', async () => {
    const owner = await customer()
    const stranger = await customer()
    const bystander = await worker()
    const draft = await service.createDraft(owner.id, body())

    expect(await service.findVisible(stranger, draft.id)).toEqual({ ok: false, error: 'forbidden' })
    expect(await service.findVisible(bystander, draft.id)).toEqual({
      ok: false,
      error: 'forbidden',
    })
  })

  it('reports an unknown request', async () => {
    const owner = await customer()
    expect(await service.findVisible(owner, 'nope')).toEqual({ ok: false, error: 'not_found' })
  })
})

describe('updateRequest', () => {
  it('changes only the given fields', async () => {
    const owner = await customer()
    const draft = await service.createDraft(owner.id, body({ urgency: 'urgent' }))

    const result = await service.updateRequest(owner.id, draft.id, {
      title: 'Fuite sous le lavabo',
    })

    expect(result).toMatchObject({
      ok: true,
      value: { title: 'Fuite sous le lavabo', urgency: 'urgent', address: { city: 'Lyon' } },
    })
  })

  it('replaces the whole address when one is given', async () => {
    const owner = await customer()
    const draft = await service.createDraft(owner.id, body())

    const result = await service.updateRequest(owner.id, draft.id, {
      address: {
        street: '1 place Bellecour',
        postalCode: '69002',
        city: 'Lyon',
        latitude: 45.7578,
        longitude: 4.832,
      },
    })

    expect(result).toMatchObject({
      ok: true,
      value: { address: { street: '1 place Bellecour', postalCode: '69002', latitude: 45.7578 } },
    })
  })

  it('still allows editing a submitted request', async () => {
    const owner = await customer()
    const target = await worker()
    const draft = await service.createDraft(owner.id, body())
    await service.submitDraft(owner.id, draft.id, [target.workerId])

    expect(
      await service.updateRequest(owner.id, draft.id, { title: 'Nouveau titre' }),
    ).toMatchObject({ ok: true, value: { title: 'Nouveau titre', status: 'submitted' } })
  })

  it('refuses an accepted or cancelled request', async () => {
    const owner = await customer()
    const draft = await service.createDraft(owner.id, body())

    for (const status of ['accepted', 'cancelled'] as const) {
      await db.update(intervention).set({ status }).where(eq(intervention.id, draft.id))
      expect(await service.updateRequest(owner.id, draft.id, { title: 'Nouveau titre' })).toEqual({
        ok: false,
        error: 'not_editable',
      })
    }
  })

  it("refuses someone else's request and an unknown one", async () => {
    const owner = await customer()
    const stranger = await customer()
    const draft = await service.createDraft(owner.id, body())

    expect(await service.updateRequest(stranger.id, draft.id, { title: 'Hello' })).toEqual({
      ok: false,
      error: 'forbidden',
    })
    expect(await service.updateRequest(owner.id, 'nope', { title: 'Hello' })).toEqual({
      ok: false,
      error: 'not_found',
    })
  })
})

describe('deleteDraft', () => {
  it('removes a draft', async () => {
    const owner = await customer()
    const draft = await service.createDraft(owner.id, body())

    expect(await service.deleteDraft(owner.id, draft.id)).toEqual({ ok: true, value: true })
    expect(await statusOf(draft.id)).toBeUndefined()
  })

  it('keeps a request that was already sent', async () => {
    const owner = await customer()
    const target = await worker()
    const draft = await service.createDraft(owner.id, body())
    await service.submitDraft(owner.id, draft.id, [target.workerId])

    expect(await service.deleteDraft(owner.id, draft.id)).toEqual({ ok: false, error: 'not_draft' })
    expect(await statusOf(draft.id)).toBe('submitted')
  })

  it("refuses someone else's request and an unknown one", async () => {
    const owner = await customer()
    const stranger = await customer()
    const draft = await service.createDraft(owner.id, body())

    expect(await service.deleteDraft(stranger.id, draft.id)).toEqual({
      ok: false,
      error: 'forbidden',
    })
    expect(await service.deleteDraft(owner.id, 'nope')).toEqual({ ok: false, error: 'not_found' })
    expect(await statusOf(draft.id)).toBe('draft')
  })
})

describe('submitDraft', () => {
  it('sends the draft to every artisan and marks it submitted', async () => {
    const owner = await customer()
    const first = await worker()
    const second = await worker()
    const draft = await service.createDraft(owner.id, body())

    const result = await service.submitDraft(owner.id, draft.id, [first.workerId, second.workerId])

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.map((s) => s.artisanId).sort()).toEqual(
      [first.workerId, second.workerId].sort(),
    )
    expect(result.value.every((s) => s.status === 'pending' && s.interventionId === draft.id)).toBe(
      true,
    )
    expect(await statusOf(draft.id)).toBe('submitted')
  })

  it('ignores an artisan listed twice', async () => {
    const owner = await customer()
    const target = await worker()
    const draft = await service.createDraft(owner.id, body())

    const result = await service.submitDraft(owner.id, draft.id, [target.workerId, target.workerId])

    expect(result.ok && result.value).toHaveLength(1)
    expect(await submissionCount(draft.id)).toBe(1)
  })

  it('refuses an unknown or not yet approved artisan and leaves the draft untouched', async () => {
    const owner = await customer()
    const approved = await worker()
    const pending = await worker({ validationStatus: 'pending' })
    const draft = await service.createDraft(owner.id, body())

    for (const ids of [['nope'], [pending.workerId], [approved.workerId, pending.workerId]]) {
      expect(await service.submitDraft(owner.id, draft.id, ids)).toEqual({
        ok: false,
        error: 'artisan_not_found',
      })
    }
    expect(await statusOf(draft.id)).toBe('draft')
    expect(await submissionCount(draft.id)).toBe(0)
  })

  it('can only be done once and does not add submissions the second time', async () => {
    const owner = await customer()
    const first = await worker()
    const second = await worker()
    const draft = await service.createDraft(owner.id, body())
    await service.submitDraft(owner.id, draft.id, [first.workerId])

    expect(await service.submitDraft(owner.id, draft.id, [second.workerId])).toEqual({
      ok: false,
      error: 'not_draft',
    })
    expect(await submissionCount(draft.id)).toBe(1)
  })

  it("refuses someone else's request and an unknown one", async () => {
    const owner = await customer()
    const stranger = await customer()
    const target = await worker()
    const draft = await service.createDraft(owner.id, body())

    expect(await service.submitDraft(stranger.id, draft.id, [target.workerId])).toEqual({
      ok: false,
      error: 'forbidden',
    })
    expect(await service.submitDraft(owner.id, 'nope', [target.workerId])).toEqual({
      ok: false,
      error: 'not_found',
    })
    expect(await statusOf(draft.id)).toBe('draft')
  })
})

describe('listEligibleArtisans', () => {
  it('keeps approved artisans with a complete profile, sorted by company name', async () => {
    const zed = await worker(completeProfileFields('Zed Toiture'))
    const alpha = await worker(completeProfileFields('Alpha Plomberie'))
    const incomplete = await worker()
    const pending = await worker({
      ...completeProfileFields('Beta Peinture'),
      validationStatus: 'pending',
    })

    const mine = new Set([zed.workerId, alpha.workerId, incomplete.workerId, pending.workerId])
    const listed = (await service.listEligibleArtisans()).filter((a) => mine.has(a.id))

    expect(listed.map((a) => a.id)).toEqual([alpha.workerId, zed.workerId])
    expect(listed[0]).toMatchObject({ companyName: 'Alpha Plomberie', city: 'Lyon' })
  })
})

const submitted = async () => {
  const owner = await customer()
  const target = await worker()
  const request = await service.createDraft(owner.id, body())
  await service.submitDraft(owner.id, request.id, [target.workerId])
  return { owner, target, request }
}

describe('cancel', () => {
  it('cancels a draft, a submitted and a quoted request', async () => {
    const owner = await customer()
    const draft = await service.createDraft(owner.id, body())
    expect(await service.cancel(owner.id, draft.id)).toMatchObject({
      ok: true,
      value: { status: 'cancelled' },
    })

    const { owner: o2, request } = await submitted()
    expect(await service.cancel(o2.id, request.id)).toMatchObject({ ok: true })

    const { owner: o3, request: quoted } = await submitted()
    await db.update(intervention).set({ status: 'quoted' }).where(eq(intervention.id, quoted.id))
    expect(await service.cancel(o3.id, quoted.id)).toMatchObject({ ok: true })
  })

  it('rejects illegal transitions', async () => {
    const owner = await customer()
    const draft = await service.createDraft(owner.id, body())
    await service.cancel(owner.id, draft.id)
    expect(await service.cancel(owner.id, draft.id)).toEqual({
      ok: false,
      error: 'invalid_transition',
    })

    for (const status of ['accepted', 'scheduled', 'in_progress', 'completed', 'paid'] as const) {
      const other = await service.createDraft(owner.id, body())
      await db.update(intervention).set({ status }).where(eq(intervention.id, other.id))
      expect(await service.cancel(owner.id, other.id)).toEqual({
        ok: false,
        error: 'invalid_transition',
      })
    }
  })

  it("refuses someone else's request and an unknown one", async () => {
    const { request } = await submitted()
    const stranger = await customer()
    expect(await service.cancel(stranger.id, request.id)).toEqual({ ok: false, error: 'forbidden' })
    expect(await service.cancel(stranger.id, 'nope')).toEqual({ ok: false, error: 'not_found' })
  })
})

describe('answer', () => {
  it('lets the artisan accept or decline once', async () => {
    const { target, request } = await submitted()
    const result = await service.answer(target.id, request.id, 'accepted')
    expect(result).toMatchObject({
      ok: true,
      value: { interventionId: request.id, artisanId: target.workerId, status: 'accepted' },
    })
    expect(await service.answer(target.id, request.id, 'declined')).toEqual({
      ok: false,
      error: 'invalid_transition',
    })

    const other = await submitted()
    expect(await service.answer(other.target.id, other.request.id, 'declined')).toMatchObject({
      ok: true,
      value: { status: 'declined' },
    })
  })

  it('rejects an answer on a cancelled request', async () => {
    const { owner, target, request } = await submitted()
    await service.cancel(owner.id, request.id)
    expect(await service.answer(target.id, request.id, 'accepted')).toEqual({
      ok: false,
      error: 'invalid_transition',
    })
  })

  it('refuses an artisan the request was not sent to, and unknown requests', async () => {
    const { request } = await submitted()
    const stranger = await worker()
    expect(await service.answer(stranger.id, request.id, 'accepted')).toEqual({
      ok: false,
      error: 'forbidden',
    })
    expect(await service.answer(stranger.id, 'nope', 'accepted')).toEqual({
      ok: false,
      error: 'not_found',
    })
  })
})
