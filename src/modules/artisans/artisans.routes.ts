import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { and, eq, sql } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import { auth } from '../../auth.ts'
import { db } from '../../db/index.ts'
import { user, workerProfile } from '../../db/schema.ts'
import { completeProfile } from './profile-completeness.ts'
import { requireAuth } from '../../middlewares/require-auth.ts'
import { requireRole } from '../../middlewares/require-role.ts'

const createArtisanBodySchema = z
  .object({
    companyName: z.string().trim().min(1).max(200),
    siret: z.string().regex(/^\d{14}$/, 'SIRET must be 14 digits'),
    phone: z.string().trim().min(6).max(20),
    description: z.string().trim().max(2000).nullish(),
    address: z.string().trim().min(1).max(300),
    postalCode: z.string().trim().min(1).max(10),
    city: z.string().trim().min(1).max(100),
    country: z.string().trim().min(1).max(100).nullish(),
    departureAddress: z.string().trim().min(1).max(300),
    departurePostalCode: z.string().trim().min(1).max(10),
    departureCity: z.string().trim().min(1).max(100),
    departureLatitude: z.number().min(-90).max(90).nullish(),
    departureLongitude: z.number().min(-180).max(180).nullish(),
    serviceRadiusKm: z.number().int().min(1).max(100).nullish(),
  })
  .superRefine((body, ctx) => {
    const hasLatitude = body.departureLatitude != null
    const hasLongitude = body.departureLongitude != null
    if (hasLatitude === hasLongitude) return

    ctx.addIssue({
      code: 'custom',
      message: 'departureLatitude and departureLongitude must be set together',
      path: [hasLatitude ? 'departureLongitude' : 'departureLatitude'],
    })
  })

const artisanSchema = z.object({
  id: z.string(),
  userId: z.string(),
  companyName: z.string(),
  siret: z.string(),
  phone: z.string(),
  description: z.string().nullable(),
  address: z.string(),
  postalCode: z.string(),
  city: z.string(),
  country: z.string(),
  departureAddress: z.string(),
  departurePostalCode: z.string(),
  departureCity: z.string(),
  departureLatitude: z.number().nullable(),
  departureLongitude: z.number().nullable(),
  serviceRadiusKm: z.number().int(),
  validationStatus: z.string(),
  validationReason: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

const errorSchema = z.object({ message: z.string() })

type WorkerProfileRow = typeof workerProfile.$inferSelect

const toCoordinate = (value: string | null) => (value === null ? null : Number(value))

const serialize = (row: WorkerProfileRow): z.infer<typeof artisanSchema> =>
  artisanSchema.parse({
    ...row,
    departureLatitude: toCoordinate(row.departureLatitude),
    departureLongitude: toCoordinate(row.departureLongitude),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  })

const blankToNull = (value: string | null | undefined) => {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

const toNumeric = (value: number | null | undefined) => (value == null ? null : value.toFixed(7))

const uniqueConstraint = (error: unknown): string | undefined => {
  const seen = new Set<unknown>()
  let current: unknown = error

  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current)
    if ('code' in current && current.code === '23505') {
      if ('constraint_name' in current && typeof current.constraint_name === 'string') {
        return current.constraint_name
      }
      if ('constraint' in current && typeof current.constraint === 'string') {
        return current.constraint
      }
    }
    current = 'cause' in current ? current.cause : undefined
  }

  return undefined
}

const createRouteDef = createRoute({
  method: 'post',
  path: '/',
  tags: ['Artisans'],
  summary: 'Create my artisan profile',
  description:
    'Finalizes the existing incomplete pending profile or creates one for a worker without a profile. Both return 201; validation remains pending.',
  request: {
    body: {
      required: true,
      content: {
        'application/json': { schema: createArtisanBodySchema },
      },
    },
  },
  responses: {
    201: {
      description: 'Artisan profile created or initial pending profile finalized',
      content: { 'application/json': { schema: artisanSchema } },
    },
    400: { description: 'Invalid body (for example a SIRET that is not 14 digits)' },
    401: { description: 'Not signed in' },
    403: { description: 'Only workers can create an artisan profile' },
    409: {
      description: 'The profile is already complete or reviewed, or the SIRET is already used',
      content: { 'application/json': { schema: errorSchema } },
    },
  },
})

const getRouteDef = createRoute({
  method: 'get',
  path: '/me',
  tags: ['Artisans'],
  summary: 'Get my artisan profile',
  description: 'Includes the validation status and, if rejected, the reason.',
  responses: {
    200: {
      description: 'The signed-in worker artisan profile',
      content: { 'application/json': { schema: artisanSchema } },
    },
    401: { description: 'Not signed in' },
    403: { description: 'Only workers have an artisan profile' },
    404: {
      description: 'The worker has not created a complete artisan profile yet',
      content: { 'application/json': { schema: errorSchema } },
    },
  },
})

type Env = {
  Variables: {
    session: typeof auth.$Infer.Session | null
  }
}

export const artisansRouter = new OpenAPIHono<Env>()

artisansRouter.use('*', requireAuth, requireRole(['worker']))

artisansRouter.openapi(createRouteDef, async (c) => {
  const session = c.get('session')
  if (!session) throw new HTTPException(401)

  const body = c.req.valid('json')
  const userId = session.user.id

  try {
    const created = await db.transaction(async (tx) => {
      // Serialize requests even when an older worker has no profile row yet.
      await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for('update')
      const [existing] = await tx
        .select({
          id: workerProfile.id,
          status: workerProfile.validationStatus,
          complete: sql<boolean>`coalesce(${completeProfile}, false)`,
        })
        .from(workerProfile)
        .where(eq(workerProfile.userId, userId))
        .for('update')
      if (existing && (existing.status !== 'pending' || existing.complete)) return null

      const values = {
        companyName: body.companyName,
        siret: body.siret,
        phone: body.phone,
        description: blankToNull(body.description),
        address: body.address,
        postalCode: body.postalCode,
        city: body.city,
        country: body.country ?? 'France',
        departureAddress: body.departureAddress,
        departurePostalCode: body.departurePostalCode,
        departureCity: body.departureCity,
        departureLatitude: toNumeric(body.departureLatitude),
        departureLongitude: toNumeric(body.departureLongitude),
        serviceRadiusKm: body.serviceRadiusKm ?? 20,
      }
      const [row] = existing
        ? await tx
            .update(workerProfile)
            .set(values)
            .where(eq(workerProfile.id, existing.id))
            .returning()
        : await tx
            .insert(workerProfile)
            .values({ id: crypto.randomUUID(), userId, ...values })
            .returning()
      if (!row) throw new Error('Profile write returned no row')
      // Parse inside the transaction so an invalid success response cannot commit.
      return serialize(row)
    })
    if (!created) return c.json({ message: 'Artisan profile already exists' }, 409)
    return c.json(created, 201)
  } catch (error) {
    const constraint = uniqueConstraint(error)
    if (constraint === 'worker_profile_user_id_unique') {
      return c.json({ message: 'Artisan profile already exists' }, 409)
    }
    if (constraint === 'worker_profile_siret_unique') {
      return c.json({ message: 'SIRET already used' }, 409)
    }
    throw error
  }
})

artisansRouter.openapi(getRouteDef, async (c) => {
  const session = c.get('session')
  if (!session) throw new HTTPException(401)

  const [row] = await db
    .select()
    .from(workerProfile)
    .where(and(eq(workerProfile.userId, session.user.id), completeProfile))
  if (!row) return c.json({ message: 'Artisan profile not found' }, 404)
  return c.json(serialize(row), 200)
})

const updateArtisanBodySchema = z
  .strictObject({
    ...createArtisanBodySchema.shape,
    country: z.string().trim().min(1).max(100),
    serviceRadiusKm: z.number().int().min(1).max(100),
  })
  .partial()
  .superRefine((body, ctx) => {
    if (Object.keys(body).length === 0) {
      ctx.addIssue({ code: 'custom', message: 'At least one field is required' })
      return
    }

    const { departureLatitude: latitude, departureLongitude: longitude } = body
    if (
      (latitude === undefined) === (longitude === undefined) &&
      (latitude == null) === (longitude == null)
    ) {
      return
    }

    ctx.addIssue({
      code: 'custom',
      message: 'departureLatitude and departureLongitude must be set together',
      path: [latitude == null ? 'departureLatitude' : 'departureLongitude'],
    })
  })

const updateRouteDef = createRoute({
  method: 'patch',
  path: '/me',
  tags: ['Artisans'],
  summary: 'Update my artisan profile',
  description:
    'Partially updates the signed-in worker profile once it has been finalized with `POST /api/artisans`. Only the fields sent are changed; companyName, siret, phone, address, postalCode, city, country, the departure address, serviceRadiusKm and the coordinates cannot be blanked, and description can be cleared with null. The validation status and reason never change here: an approved or rejected profile keeps its status, and an admin remains the only one who can change it.',
  request: {
    body: {
      required: true,
      content: {
        'application/json': { schema: updateArtisanBodySchema },
      },
    },
  },
  responses: {
    200: {
      description: 'Updated artisan profile',
      content: { 'application/json': { schema: artisanSchema } },
    },
    400: {
      description:
        'Invalid body (for example a SIRET that is not 14 digits, an empty body or an unknown field)',
    },
    401: { description: 'Not signed in' },
    403: { description: 'Only workers can update an artisan profile' },
    404: {
      description: 'The worker has no artisan profile',
      content: { 'application/json': { schema: errorSchema } },
    },
    409: {
      description: 'The profile is not finalized yet, or the SIRET is already used',
      content: { 'application/json': { schema: errorSchema } },
    },
  },
})

artisansRouter.openapi(updateRouteDef, async (c) => {
  const session = c.get('session')
  if (!session) throw new HTTPException(401)

  const { description, departureLatitude, departureLongitude, ...fields } = c.req.valid('json')
  const userId = session.user.id

  try {
    const [updated] = await db
      .update(workerProfile)
      .set({
        ...fields,
        ...(description !== undefined && { description: blankToNull(description) }),
        ...(departureLatitude !== undefined && {
          departureLatitude: toNumeric(departureLatitude),
          departureLongitude: toNumeric(departureLongitude),
        }),
      })
      .where(and(eq(workerProfile.userId, userId), completeProfile))
      .returning()
    if (updated) return c.json(serialize(updated), 200)

    const [existing] = await db
      .select({ id: workerProfile.id })
      .from(workerProfile)
      .where(eq(workerProfile.userId, userId))
    if (!existing) return c.json({ message: 'Artisan profile not found' }, 404)
    return c.json({ message: 'Artisan profile is incomplete' }, 409)
  } catch (error) {
    if (uniqueConstraint(error) === 'worker_profile_siret_unique') {
      return c.json({ message: 'SIRET already used' }, 409)
    }
    throw error
  }
})
