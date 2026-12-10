import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { and, asc, count, desc, eq, inArray } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import { auth } from '../../auth.ts'
import { db } from '../../db/index.ts'
import {
  intervention,
  interventionStatus,
  interventionSubmission,
  trade,
  workerProfile,
} from '../../db/schema.ts'
import { requireAuth } from '../../middlewares/require-auth.ts'
import { completeProfile } from '../artisans/profile-completeness.ts'

const statusSchema = z.enum(interventionStatus.enumValues)
const urgencySchema = z.enum(['low', 'normal', 'urgent'])

const addressSchema = z.object({
  street: z.string().trim().min(1).max(300),
  postalCode: z.string().regex(/^\d{5}$/, 'postalCode must be 5 digits'),
  city: z.string().trim().min(1).max(100),
  latitude: z.number().min(-90).max(90).nullish(),
  longitude: z.number().min(-180).max(180).nullish(),
})

const createBodySchema = z.object({
  tradeId: z.string().min(1),
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().min(10).max(2000),
  urgency: urgencySchema.default('normal'),
  address: addressSchema,
})

const updateBodySchema = z
  .object({
    title: z.string().trim().min(3).max(120),
    description: z.string().trim().min(10).max(2000),
    urgency: urgencySchema,
    address: addressSchema,
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'At least one field is required')

const submitBodySchema = z.object({
  artisanIds: z.array(z.string().min(1)).min(1).max(5),
})

const interventionSchema = z.object({
  id: z.string(),
  tradeId: z.string(),
  title: z.string(),
  description: z.string(),
  urgency: urgencySchema,
  address: z.object({
    street: z.string(),
    postalCode: z.string(),
    city: z.string(),
    latitude: z.number().nullable(),
    longitude: z.number().nullable(),
  }),
  status: statusSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

const submissionSchema = z.object({
  id: z.string(),
  interventionId: z.string(),
  artisanId: z.string(),
  status: z.enum(['pending', 'quoted', 'declined']),
  createdAt: z.string().datetime(),
})

const errorSchema = z.object({ message: z.string() })
const idParamSchema = z.object({
  id: z.string().openapi({ param: { name: 'id', in: 'path' } }),
})

const listQuerySchema = z.object({
  status: statusSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})

type InterventionRow = typeof intervention.$inferSelect

const toCoordinate = (value: string | null) => (value === null ? null : Number(value))
const toNumeric = (value: number | null | undefined) => (value == null ? null : value.toFixed(7))

const serialize = (row: InterventionRow): z.infer<typeof interventionSchema> => ({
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

const jsonBody = <T extends z.ZodType>(schema: T) => ({
  required: true,
  content: { 'application/json': { schema } },
})
const jsonResponse = <T extends z.ZodType>(description: string, schema: T) => ({
  description,
  content: { 'application/json': { schema } },
})

const createRouteDef = createRoute({
  method: 'post',
  path: '/',
  tags: ['Interventions'],
  summary: 'Create an intervention request',
  description: 'Creates the request as a `draft`. It becomes visible to artisans once submitted.',
  request: { body: jsonBody(createBodySchema) },
  responses: {
    201: jsonResponse('The created intervention', interventionSchema),
    401: { description: 'Not signed in' },
    403: { description: 'Only customers can create an intervention' },
    404: jsonResponse('Unknown trade', errorSchema),
  },
})

const listRouteDef = createRoute({
  method: 'get',
  path: '/',
  tags: ['Interventions'],
  summary: 'List my intervention requests',
  description: 'Customers get their own requests. Artisans get the requests submitted to them.',
  request: { query: listQuerySchema },
  responses: {
    200: jsonResponse(
      'A page of interventions',
      z.object({
        data: z.array(interventionSchema),
        meta: z.object({ page: z.number(), pageSize: z.number(), total: z.number() }),
      }),
    ),
    401: { description: 'Not signed in' },
    403: { description: 'Role not allowed' },
  },
})

const artisanOptionSchema = z.object({
  id: z.string(),
  companyName: z.string(),
  city: z.string(),
  description: z.string().nullable(),
})

const artisansRouteDef = createRoute({
  method: 'get',
  path: '/artisans',
  tags: ['Interventions'],
  summary: 'List the artisans a request can be sent to',
  description:
    'Approved artisans with a complete profile. Used to pick the recipients of a request.',
  responses: {
    200: jsonResponse('Artisans', z.object({ data: z.array(artisanOptionSchema) })),
    401: { description: 'Not signed in' },
    403: { description: 'Only customers can send a request' },
  },
})

const getRouteDef = createRoute({
  method: 'get',
  path: '/{id}',
  tags: ['Interventions'],
  summary: 'Get an intervention request',
  request: { params: idParamSchema },
  responses: {
    200: jsonResponse('The intervention', interventionSchema),
    401: { description: 'Not signed in' },
    403: { description: 'Not your intervention' },
    404: jsonResponse('Unknown intervention', errorSchema),
  },
})

const updateRouteDef = createRoute({
  method: 'patch',
  path: '/{id}',
  tags: ['Interventions'],
  summary: 'Update an intervention request',
  description: 'Partial update, only while the status is `draft`.',
  request: { params: idParamSchema, body: jsonBody(updateBodySchema) },
  responses: {
    200: jsonResponse('The updated intervention', interventionSchema),
    401: { description: 'Not signed in' },
    403: { description: 'Not your intervention' },
    404: jsonResponse('Unknown intervention', errorSchema),
    409: jsonResponse('The intervention is no longer a draft', errorSchema),
  },
})

const deleteRouteDef = createRoute({
  method: 'delete',
  path: '/{id}',
  tags: ['Interventions'],
  summary: 'Delete an intervention request',
  description: 'Only while the status is `draft`.',
  request: { params: idParamSchema },
  responses: {
    204: { description: 'Deleted' },
    401: { description: 'Not signed in' },
    403: { description: 'Not your intervention' },
    404: jsonResponse('Unknown intervention', errorSchema),
    409: jsonResponse('The intervention is no longer a draft', errorSchema),
  },
})

const submitRouteDef = createRoute({
  method: 'post',
  path: '/{id}/submissions',
  tags: ['Interventions'],
  summary: 'Send the request to artisans',
  description: 'Sends a `draft` intervention to 1 to 5 artisans and moves it to `submitted`.',
  request: { params: idParamSchema, body: jsonBody(submitBodySchema) },
  responses: {
    201: jsonResponse('One submission per artisan', z.object({ data: z.array(submissionSchema) })),
    401: { description: 'Not signed in' },
    403: { description: 'Not your intervention' },
    404: jsonResponse('Unknown intervention or artisan', errorSchema),
    409: jsonResponse('The intervention is not a draft', errorSchema),
  },
})

type Env = {
  Variables: {
    session: typeof auth.$Infer.Session | null
  }
}

export const interventionsRouter = new OpenAPIHono<Env>()

interventionsRouter.use('*', requireAuth)

const currentUser = (session: Env['Variables']['session']) => {
  if (!session) throw new HTTPException(401)
  return session.user
}

const requireCustomer = (session: Env['Variables']['session']) => {
  const user = currentUser(session)
  if (user.role !== 'customer') throw new HTTPException(403)
  return user
}

// Loads an intervention the caller owns, answering 404 / 403 otherwise.
const loadOwned = async (id: string, customerId: string) => {
  const [row] = await db.select().from(intervention).where(eq(intervention.id, id))
  if (!row) return { error: 404 as const }
  if (row.customerId !== customerId) return { error: 403 as const }
  return { row }
}

interventionsRouter.openapi(createRouteDef, async (c) => {
  const user = requireCustomer(c.get('session'))
  const body = c.req.valid('json')

  const [existingTrade] = await db
    .select({ id: trade.id })
    .from(trade)
    .where(eq(trade.id, body.tradeId))
  if (!existingTrade) return c.json({ message: 'Trade not found' }, 404)

  const [row] = await db
    .insert(intervention)
    .values({
      id: crypto.randomUUID(),
      customerId: user.id,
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

  c.header('Location', `/api/interventions/${row.id}`)
  return c.json(serialize(row), 201)
})

interventionsRouter.openapi(listRouteDef, async (c) => {
  const user = currentUser(c.get('session'))
  const { status, page, pageSize } = c.req.valid('query')

  if (user.role !== 'customer' && user.role !== 'worker') throw new HTTPException(403)

  let scope
  if (user.role === 'customer') {
    scope = eq(intervention.customerId, user.id)
  } else {
    const [profile] = await db
      .select({ id: workerProfile.id })
      .from(workerProfile)
      .where(eq(workerProfile.userId, user.id))
    const submitted = profile
      ? db
          .select({ id: interventionSubmission.interventionId })
          .from(interventionSubmission)
          .where(eq(interventionSubmission.workerId, profile.id))
      : null
    // A worker without a profile has no submission: an always-empty scope.
    scope = submitted ? inArray(intervention.id, submitted) : eq(intervention.id, '')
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

  return c.json(
    { data: rows.map(serialize), meta: { page, pageSize, total: total?.value ?? 0 } },
    200,
  )
})

// Declared before `/{id}` so that "artisans" is not read as an intervention id.
interventionsRouter.openapi(artisansRouteDef, async (c) => {
  requireCustomer(c.get('session'))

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

  return c.json(
    {
      data: rows.map((row) => ({
        ...row,
        companyName: row.companyName ?? '',
        city: row.city ?? '',
      })),
    },
    200,
  )
})

interventionsRouter.openapi(getRouteDef, async (c) => {
  const user = currentUser(c.get('session'))
  const { id } = c.req.valid('param')

  const [row] = await db.select().from(intervention).where(eq(intervention.id, id))
  if (!row) return c.json({ message: 'Intervention not found' }, 404)

  if (user.role === 'customer' && row.customerId === user.id) return c.json(serialize(row), 200)

  if (user.role === 'worker') {
    const [submission] = await db
      .select({ id: interventionSubmission.id })
      .from(interventionSubmission)
      .innerJoin(workerProfile, eq(workerProfile.id, interventionSubmission.workerId))
      .where(and(eq(interventionSubmission.interventionId, id), eq(workerProfile.userId, user.id)))
    if (submission) return c.json(serialize(row), 200)
  }

  throw new HTTPException(403)
})

interventionsRouter.openapi(updateRouteDef, async (c) => {
  const user = requireCustomer(c.get('session'))
  const { id } = c.req.valid('param')
  const body = c.req.valid('json')

  const owned = await loadOwned(id, user.id)
  if (owned.error === 404) return c.json({ message: 'Intervention not found' }, 404)
  if (owned.error === 403) throw new HTTPException(403)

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
  if (!row) return c.json({ message: 'Only a draft can be updated' }, 409)

  return c.json(serialize(row), 200)
})

interventionsRouter.openapi(deleteRouteDef, async (c) => {
  const user = requireCustomer(c.get('session'))
  const { id } = c.req.valid('param')

  const owned = await loadOwned(id, user.id)
  if (owned.error === 404) return c.json({ message: 'Intervention not found' }, 404)
  if (owned.error === 403) throw new HTTPException(403)

  const deleted = await db
    .delete(intervention)
    .where(and(eq(intervention.id, id), eq(intervention.status, 'draft')))
    .returning({ id: intervention.id })
  if (deleted.length === 0) return c.json({ message: 'Only a draft can be deleted' }, 409)

  return c.body(null, 204)
})

interventionsRouter.openapi(submitRouteDef, async (c) => {
  const user = requireCustomer(c.get('session'))
  const { id } = c.req.valid('param')
  const { artisanIds: rawIds } = c.req.valid('json')
  const artisanIds = [...new Set(rawIds)]

  const owned = await loadOwned(id, user.id)
  if (owned.error === 404) return c.json({ message: 'Intervention not found' }, 404)
  if (owned.error === 403) throw new HTTPException(403)

  const artisans = await db
    .select({ id: workerProfile.id })
    .from(workerProfile)
    .where(
      and(inArray(workerProfile.id, artisanIds), eq(workerProfile.validationStatus, 'approved')),
    )
  if (artisans.length !== artisanIds.length) return c.json({ message: 'Artisan not found' }, 404)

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
  if (!submissions) return c.json({ message: 'Only a draft can be submitted' }, 409)

  c.header('Location', `/api/interventions/${id}`)
  return c.json(
    {
      data: submissions.map((s) => ({
        id: s.id,
        interventionId: s.interventionId,
        artisanId: s.workerId,
        status: s.status,
        createdAt: s.createdAt.toISOString(),
      })),
    },
    201,
  )
})
