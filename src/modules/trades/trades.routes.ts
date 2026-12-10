import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { asc } from 'drizzle-orm'
import { db } from '../../db/index.ts'
import { trade } from '../../db/schema.ts'
import { requireAuth } from '../../middlewares/require-auth.ts'

const tradeSchema = z.object({ id: z.string(), slug: z.string(), name: z.string() })

const listRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['Trades'],
  summary: 'List the trades',
  responses: {
    200: {
      description: 'All trades',
      content: { 'application/json': { schema: z.object({ data: z.array(tradeSchema) }) } },
    },
    401: { description: 'Not signed in' },
  },
})

export const tradesRouter = new OpenAPIHono()

tradesRouter.use('*', requireAuth)

tradesRouter.openapi(listRoute, async (c) => {
  const rows = await db.select().from(trade).orderBy(asc(trade.name))
  return c.json({ data: rows }, 200)
})
