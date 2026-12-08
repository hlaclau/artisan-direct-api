import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { and, eq, isNull } from 'drizzle-orm'
import { auth } from '../../auth.ts'
import { trustedOrigin } from '../../config.ts'
import { db } from '../../db/index.ts'
import { user, workerProfile } from '../../db/schema.ts'

const roleRoute = createRoute({
  method: 'patch',
  path: '/api/me/role',
  tags: ['Account'],
  summary: 'Choose the account role once',
  request: {
    body: {
      required: true,
      content: {
        'application/json': { schema: z.object({ role: z.enum(['client', 'artisan']) }).strict() },
      },
    },
  },
  responses: {
    200: {
      description: 'Role selected',
      content: {
        'application/json': {
          schema: z.object({
            id: z.string(),
            email: z.string(),
            name: z.string(),
            role: z.enum(['client', 'artisan']),
            validationStatus: z.enum(['pending', 'approved', 'rejected']).nullable(),
            createdAt: z.string(),
          }),
        },
      },
    },
    400: { description: 'Invalid role' },
    401: { description: 'Authentication required' },
    403: { description: 'Untrusted origin' },
    409: { description: 'Role already selected' },
    500: { description: 'Internal error' },
  },
})

export const roleRoutes = new OpenAPIHono()

roleRoutes.use('/api/me/role', async (c, next) => {
  if (c.req.method === 'PATCH' && c.req.header('origin') !== trustedOrigin)
    return c.json({ error: 'Forbidden' }, 403)
  await next()
})

roleRoutes.openapi(roleRoute, async (c) => {
  const current = await auth.api.getSession({ headers: c.req.raw.headers })
  if (!current) return c.json({ error: 'Unauthorized' }, 401)
  const selected = c.req.valid('json').role
  const result = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(user)
      .set({ role: selected === 'client' ? 'customer' : 'worker' })
      .where(and(eq(user.id, current.user.id), isNull(user.role)))
      .returning()
    if (!updated) return null
    if (selected === 'artisan') {
      await tx.insert(workerProfile).values({ id: crypto.randomUUID(), userId: updated.id })
    }
    return updated
  })
  if (!result) return c.json({ error: 'Role already selected' }, 409)
  return c.json(
    {
      id: result.id,
      email: result.email,
      name: result.name,
      role: selected,
      validationStatus: selected === 'artisan' ? ('pending' as const) : null,
      createdAt: result.createdAt.toISOString(),
    },
    200,
  )
})
