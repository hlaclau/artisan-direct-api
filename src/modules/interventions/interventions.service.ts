import { and, asc, count, desc, eq, inArray } from 'drizzle-orm'
import { db } from '../../db/index.ts'
import { intervention, interventionSubmission, trade, workerProfile } from '../../db/schema.ts'
import { completeProfile } from '../artisans/profile-completeness.ts'
import type {
  ArtisanOptionDto,
  CreateBody,
  InterventionDto,
  ListQuery,
  SubmissionDto,
  UpdateBody,
} from './interventions.schemas.ts'

type InterventionRow = typeof intervention.$inferSelect
type SubmissionRow = typeof interventionSubmission.$inferSelect

export type Failure = 'not_found' | 'forbidden' | 'not_draft' | 'artisan_not_found'
export type Result<T> = { ok: true; value: T } | { ok: false; error: Failure }

const ok = <T>(value: T): Result<T> => ({ ok: true, value })
const fail = <T = never>(error: Failure): Result<T> => ({ ok: false, error })

const toCoordinate = (value: string | null) => (value === null ? null : Number(value))
const toNumeric = (value: number | null | undefined) => (value == null ? null : value.toFixed(7))

const toDto = (row: InterventionRow): InterventionDto => ({
  id: row.id,
  tradeId: row.tradeId,
  title: row.title,
  description: row.description,
  urgency: row.urgency,
  address: {
    street: row.street,
    postalCode: row.postalCode,
    city: row.city,
    latitude: toCoordinate(row.latitude),
    longitude: toCoordinate(row.longitude),
  },
  status: row.status,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
})

const toSubmissionDto = (row: SubmissionRow): SubmissionDto => ({
  id: row.id,
  interventionId: row.interventionId,
  artisanId: row.workerId,
  status: row.status,
  createdAt: row.createdAt.toISOString(),
})

export type Caller = { id: string; role: 'customer' | 'worker' | 'admin' }

// Loads an intervention the customer owns.
const loadOwned = async (id: string, customerId: string): Promise<Result<InterventionRow>> => {
  const [row] = await db.select().from(intervention).where(eq(intervention.id, id))
  if (!row) return fail('not_found')
  if (row.customerId !== customerId) return fail('forbidden')
  return ok(row)
}

export const tradeExists = async (id: string) => {
  const [row] = await db.select({ id: trade.id }).from(trade).where(eq(trade.id, id))
  return Boolean(row)
}

export const createDraft = async (customerId: string, body: CreateBody) => {
  const [row] = await db
    .insert(intervention)
    .values({
      id: crypto.randomUUID(),
      customerId,
      tradeId: body.tradeId,
      title: body.title,
      description: body.description,
      urgency: body.urgency,
      street: body.address.street,
      postalCode: body.address.postalCode,
      city: body.address.city,
      latitude: toNumeric(body.address.latitude),
      longitude: toNumeric(body.address.longitude),
    })
    .returning()
  if (!row) throw new Error('Intervention insert returned no row')
  return toDto(row)
}

// Customers see their own requests, artisans the ones sent to them.
export const listFor = async (caller: Caller, { status, page, pageSize }: ListQuery) => {
  let scope
  if (caller.role === 'admin') {
    scope = undefined
  } else if (caller.role === 'customer') {
    scope = eq(intervention.customerId, caller.id)
  } else {
    const [profile] = await db
      .select({ id: workerProfile.id })
      .from(workerProfile)
      .where(eq(workerProfile.userId, caller.id))
    // A worker without a profile has no submission: an always-empty scope.
    scope = profile
      ? inArray(
          intervention.id,
          db
            .select({ id: interventionSubmission.interventionId })
            .from(interventionSubmission)
            .where(eq(interventionSubmission.workerId, profile.id)),
        )
      : eq(intervention.id, '')
  }
  const where = status ? and(scope, eq(intervention.status, status)) : scope

  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(intervention)
      .where(where)
      .orderBy(desc(intervention.createdAt))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ value: count() }).from(intervention).where(where),
  ])

  return { data: rows.map(toDto), meta: { page, pageSize, total: total?.value ?? 0 } }
}

// Readable by its customer, or by an artisan it was sent to.
export const findVisible = async (caller: Caller, id: string): Promise<Result<InterventionDto>> => {
  const [row] = await db.select().from(intervention).where(eq(intervention.id, id))
  if (!row) return fail('not_found')

  if (caller.role === 'admin') return ok(toDto(row))

  if (caller.role === 'customer') {
    return row.customerId === caller.id ? ok(toDto(row)) : fail('forbidden')
  }

  const [submission] = await db
    .select({ id: interventionSubmission.id })
    .from(interventionSubmission)
    .innerJoin(workerProfile, eq(workerProfile.id, interventionSubmission.workerId))
    .where(and(eq(interventionSubmission.interventionId, id), eq(workerProfile.userId, caller.id)))
  return submission ? ok(toDto(row)) : fail('forbidden')
}

export const updateDraft = async (
  customerId: string,
  id: string,
  body: UpdateBody,
): Promise<Result<InterventionDto>> => {
  const owned = await loadOwned(id, customerId)
  if (!owned.ok) return owned

  const [row] = await db
    .update(intervention)
    .set({
      title: body.title,
      description: body.description,
      urgency: body.urgency,
      ...(body.address && {
        street: body.address.street,
        postalCode: body.address.postalCode,
        city: body.address.city,
        latitude: toNumeric(body.address.latitude),
        longitude: toNumeric(body.address.longitude),
      }),
    })
    .where(and(eq(intervention.id, id), eq(intervention.status, 'draft')))
    .returning()
  return row ? ok(toDto(row)) : fail('not_draft')
}

export const deleteDraft = async (customerId: string, id: string): Promise<Result<true>> => {
  const owned = await loadOwned(id, customerId)
  if (!owned.ok) return owned

  const deleted = await db
    .delete(intervention)
    .where(and(eq(intervention.id, id), eq(intervention.status, 'draft')))
    .returning({ id: intervention.id })
  return deleted.length > 0 ? ok(true) : fail('not_draft')
}

// Sends a draft to the given artisans and moves it to `submitted`, atomically.
export const submitDraft = async (
  customerId: string,
  id: string,
  rawArtisanIds: string[],
): Promise<Result<SubmissionDto[]>> => {
  const artisanIds = [...new Set(rawArtisanIds)]

  const owned = await loadOwned(id, customerId)
  if (!owned.ok) return owned

  const artisans = await db
    .select({ id: workerProfile.id })
    .from(workerProfile)
    .where(
      and(inArray(workerProfile.id, artisanIds), eq(workerProfile.validationStatus, 'approved')),
    )
  if (artisans.length !== artisanIds.length) return fail('artisan_not_found')

  const submissions = await db.transaction(async (tx) => {
    const moved = await tx
      .update(intervention)
      .set({ status: 'submitted' })
      .where(and(eq(intervention.id, id), eq(intervention.status, 'draft')))
      .returning({ id: intervention.id })
    if (moved.length === 0) return null

    return tx
      .insert(interventionSubmission)
      .values(
        artisanIds.map((workerId) => ({ id: crypto.randomUUID(), interventionId: id, workerId })),
      )
      .returning()
  })
  return submissions ? ok(submissions.map(toSubmissionDto)) : fail('not_draft')
}

// Approved artisans with a complete profile: the possible recipients of a request.
export const listEligibleArtisans = async (): Promise<ArtisanOptionDto[]> => {
  const rows = await db
    .select({
      id: workerProfile.id,
      companyName: workerProfile.companyName,
      city: workerProfile.city,
      description: workerProfile.description,
    })
    .from(workerProfile)
    .where(and(eq(workerProfile.validationStatus, 'approved'), completeProfile))
    .orderBy(asc(workerProfile.companyName))

  return rows.map((row) => ({
    ...row,
    companyName: row.companyName ?? '',
    city: row.city ?? '',
  }))
}
