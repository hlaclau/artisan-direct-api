import { and, asc, count, desc, eq, inArray, lt, ne } from 'drizzle-orm'
import { db } from '../../db/index.ts'
import {
  intervention,
  interventionSubmission,
  quote,
  quoteLine,
  workerProfile,
} from '../../db/schema.ts'
import type { CreateBody, LineInput, ListQuery, QuoteDto, UpdateBody } from './quotes.schemas.ts'

type QuoteRow = typeof quote.$inferSelect
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

export type Failure =
  | 'not_found'
  | 'forbidden'
  | 'not_addressed'
  | 'intervention_closed'
  | 'already_quoted'
  | 'invalid_date'
  | 'not_editable'
  | 'not_sent'
  | 'expired'
export type Result<T> = { ok: true; value: T } | { ok: false; error: Failure }

const ok = <T>(value: T): Result<T> => ({ ok: true, value })
const fail = <T = never>(error: Failure): Result<T> => ({ ok: false, error })

export type Caller = { id: string; role: 'customer' | 'worker' | 'admin' }

const today = () => new Date().toISOString().slice(0, 10)

const computeTotal = (lines: LineInput[]) =>
  lines.reduce((sum, line) => sum + Math.round(line.quantity * line.unitPriceCents), 0)

const toDto = (row: QuoteRow, lines: (typeof quoteLine.$inferSelect)[]): QuoteDto => ({
  id: row.id,
  interventionId: row.interventionId,
  artisanId: row.workerId,
  lines: lines
    .filter((line) => line.quoteId === row.id)
    .sort((a, b) => a.position - b.position)
    .map((line) => ({
      label: line.label,
      quantity: Number(line.quantity),
      unitPriceCents: line.unitPriceCents,
    })),
  totalCents: row.totalCents,
  currency: 'EUR',
  message: row.message,
  validUntil: row.validUntil,
  status: row.status,
  createdAt: row.createdAt.toISOString(),
})

const withLines = async (rows: QuoteRow[]) => {
  if (rows.length === 0) return []
  const lines = await db
    .select()
    .from(quoteLine)
    .where(
      inArray(
        quoteLine.quoteId,
        rows.map((row) => row.id),
      ),
    )
  return rows.map((row) => toDto(row, lines))
}

const withLinesOne = async (row: QuoteRow) => (await withLines([row]))[0]!

const insertLines = (tx: Tx, quoteId: string, lines: LineInput[]) =>
  tx.insert(quoteLine).values(
    lines.map((line, position) => ({
      id: crypto.randomUUID(),
      quoteId,
      position,
      label: line.label,
      quantity: String(line.quantity),
      unitPriceCents: line.unitPriceCents,
    })),
  )

// Sent quotes past their validity date become `expired` (lazily, whenever quotes are read).
const expireOutdated = () =>
  db
    .update(quote)
    .set({ status: 'expired' })
    .where(and(eq(quote.status, 'sent'), lt(quote.validUntil, today())))

const workerProfileId = async (userId: string) => {
  const [profile] = await db
    .select({ id: workerProfile.id })
    .from(workerProfile)
    .where(eq(workerProfile.userId, userId))
  return profile?.id
}

// Marks the intervention and the artisan's submission as quoted, once a quote is sent.
const markQuoted = async (tx: Tx, interventionId: string, workerId: string) => {
  await tx
    .update(intervention)
    .set({ status: 'quoted' })
    .where(and(eq(intervention.id, interventionId), eq(intervention.status, 'submitted')))
  await tx
    .update(interventionSubmission)
    .set({ status: 'quoted' })
    .where(
      and(
        eq(interventionSubmission.interventionId, interventionId),
        eq(interventionSubmission.workerId, workerId),
      ),
    )
}

export const create = async (userId: string, body: CreateBody): Promise<Result<QuoteDto>> => {
  if (body.validUntil < today()) return fail('invalid_date')

  const [target] = await db
    .select({ status: intervention.status })
    .from(intervention)
    .where(eq(intervention.id, body.interventionId))
  if (!target) return fail('not_found')

  // An artisan can only quote the requests that were sent to them.
  const workerId = await workerProfileId(userId)
  const [submission] = workerId
    ? await db
        .select({ id: interventionSubmission.id })
        .from(interventionSubmission)
        .where(
          and(
            eq(interventionSubmission.interventionId, body.interventionId),
            eq(interventionSubmission.workerId, workerId),
          ),
        )
    : []
  if (!workerId || !submission) return fail('not_addressed')
  if (target.status !== 'submitted' && target.status !== 'quoted')
    return fail('intervention_closed')

  const created = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(quote)
      .values({
        id: crypto.randomUUID(),
        interventionId: body.interventionId,
        workerId,
        message: body.message ?? null,
        validUntil: body.validUntil,
        totalCents: computeTotal(body.lines),
        status: body.send ? 'sent' : 'draft',
      })
      .onConflictDoNothing()
      .returning()
    if (!row) return null

    await insertLines(tx, row.id, body.lines)
    if (body.send) await markQuoted(tx, row.interventionId, workerId)
    return row
  })
  return created ? ok(await withLinesOne(created)) : fail('already_quoted')
}

// Customers see the quotes sent to them, artisans the ones they wrote, admins everything.
export const listFor = async (
  caller: Caller,
  { status, interventionId, page, pageSize }: ListQuery,
) => {
  await expireOutdated()

  let scope
  if (caller.role === 'admin') {
    scope = undefined
  } else if (caller.role === 'customer') {
    scope = and(
      ne(quote.status, 'draft'),
      inArray(
        quote.interventionId,
        db
          .select({ id: intervention.id })
          .from(intervention)
          .where(eq(intervention.customerId, caller.id)),
      ),
    )
  } else {
    // A worker without a profile has no quote: an always-empty scope.
    scope = eq(quote.workerId, (await workerProfileId(caller.id)) ?? '')
  }
  const where = and(
    scope,
    status ? eq(quote.status, status) : undefined,
    interventionId ? eq(quote.interventionId, interventionId) : undefined,
  )

  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(quote)
      .where(where)
      .orderBy(desc(quote.createdAt), asc(quote.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ value: count() }).from(quote).where(where),
  ])

  return { data: await withLines(rows), meta: { page, pageSize, total: total?.value ?? 0 } }
}

const ownsIntervention = async (customerId: string, interventionId: string) => {
  const [owned] = await db
    .select({ id: intervention.id })
    .from(intervention)
    .where(and(eq(intervention.id, interventionId), eq(intervention.customerId, customerId)))
  return Boolean(owned)
}

export const findVisible = async (caller: Caller, id: string): Promise<Result<QuoteDto>> => {
  await expireOutdated()

  const [row] = await db.select().from(quote).where(eq(quote.id, id))
  if (!row) return fail('not_found')

  let allowed: boolean
  if (caller.role === 'admin') {
    allowed = true
  } else if (caller.role === 'worker') {
    allowed = row.workerId === (await workerProfileId(caller.id))
  } else {
    // A draft is private to its artisan: do not reveal it exists.
    if (row.status === 'draft') return fail('not_found')
    allowed = await ownsIntervention(caller.id, row.interventionId)
  }
  return allowed ? ok(await withLinesOne(row)) : fail('forbidden')
}

export const update = async (
  userId: string,
  id: string,
  body: UpdateBody,
): Promise<Result<QuoteDto>> => {
  await expireOutdated()

  const [row] = await db.select().from(quote).where(eq(quote.id, id))
  if (!row) return fail('not_found')
  if (row.workerId !== (await workerProfileId(userId))) return fail('forbidden')
  if (row.status !== 'draft' && row.status !== 'sent') return fail('not_editable')
  if (body.validUntil !== undefined && body.validUntil < today()) return fail('invalid_date')
  // A sent quote cannot go back to draft.
  if (body.send === false && row.status === 'sent') return fail('not_editable')

  const sending = body.send === true && row.status === 'draft'
  const updated = await db.transaction(async (tx) => {
    const [next] = await tx
      .update(quote)
      .set({
        message: body.message,
        validUntil: body.validUntil,
        ...(body.lines && { totalCents: computeTotal(body.lines) }),
        ...(sending && { status: 'sent' as const }),
        updatedAt: new Date(),
      })
      .where(and(eq(quote.id, id), eq(quote.status, row.status)))
      .returning()
    if (!next) return null

    if (body.lines) {
      await tx.delete(quoteLine).where(eq(quoteLine.quoteId, id))
      await insertLines(tx, id, body.lines)
    }
    if (sending) await markQuoted(tx, next.interventionId, next.workerId)
    return next
  })
  return updated ? ok(await withLinesOne(updated)) : fail('not_editable')
}

// Loads a sent quote addressed to the customer.
const loadForDecision = async (customerId: string, id: string): Promise<Result<QuoteRow>> => {
  await expireOutdated()

  const [row] = await db.select().from(quote).where(eq(quote.id, id))
  if (!row || row.status === 'draft') return fail('not_found')
  if (!(await ownsIntervention(customerId, row.interventionId))) return fail('forbidden')
  if (row.status === 'expired') return fail('expired')
  if (row.status !== 'sent') return fail('not_sent')
  return ok(row)
}

class NotAcceptable extends Error {}

// Accepting declines the other sent quotes and moves the intervention to `accepted`.
export const accept = async (customerId: string, id: string): Promise<Result<QuoteDto>> => {
  const loaded = await loadForDecision(customerId, id)
  if (!loaded.ok) return loaded

  try {
    const accepted = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(quote)
        .set({ status: 'accepted' })
        .where(and(eq(quote.id, id), eq(quote.status, 'sent')))
        .returning()
      if (!row) throw new NotAcceptable()

      const moved = await tx
        .update(intervention)
        .set({ status: 'accepted' })
        .where(
          and(
            eq(intervention.id, row.interventionId),
            inArray(intervention.status, ['submitted', 'quoted']),
          ),
        )
        .returning({ id: intervention.id })
      if (moved.length === 0) throw new NotAcceptable()

      await tx
        .update(quote)
        .set({ status: 'declined' })
        .where(
          and(
            eq(quote.interventionId, row.interventionId),
            eq(quote.status, 'sent'),
            ne(quote.id, id),
          ),
        )
      return row
    })
    return ok(await withLinesOne(accepted))
  } catch (error) {
    if (error instanceof NotAcceptable) return fail('not_sent')
    throw error
  }
}

export const decline = async (customerId: string, id: string): Promise<Result<QuoteDto>> => {
  const loaded = await loadForDecision(customerId, id)
  if (!loaded.ok) return loaded

  const [row] = await db
    .update(quote)
    .set({ status: 'declined' })
    .where(and(eq(quote.id, id), eq(quote.status, 'sent')))
    .returning()
  return row ? ok(await withLinesOne(row)) : fail('not_sent')
}
