import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { HTTPException } from 'hono/http-exception'
import { auth } from '../../auth.ts'
import { requireAuth } from '../../middlewares/require-auth.ts'
import {
  createBodySchema,
  errorSchema,
  idParamSchema,
  listQuerySchema,
  quoteListSchema,
  quoteSchema,
  updateBodySchema,
} from './quotes.schemas.ts'
import * as service from './quotes.service.ts'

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
  tags: ['Quotes'],
  summary: 'Create a quote (artisan)',
  description:
    'Artisan only, for an intervention submitted to them. `totalCents` is computed by the server. ' +
    'With `send: false` the quote stays a `draft`, otherwise it is sent to the client.',
  request: { body: jsonBody(createBodySchema) },
  responses: {
    201: jsonResponse('The created quote', quoteSchema),
    400: jsonResponse('Invalid body or `validUntil` in the past', errorSchema),
    401: { description: 'Not signed in' },
    403: jsonResponse('Only artisans can quote, and only requests sent to them', errorSchema),
    404: jsonResponse('Unknown intervention', errorSchema),
    409: jsonResponse('Intervention closed to quotes, or already quoted by you', errorSchema),
  },
})

const listRouteDef = createRoute({
  method: 'get',
  path: '/',
  tags: ['Quotes'],
  summary: 'List my quotes',
  description: 'Clients get the quotes received (drafts excluded), artisans the quotes they wrote.',
  request: { query: listQuerySchema },
  responses: {
    200: jsonResponse('A page of quotes', quoteListSchema),
    400: jsonResponse('Invalid query', errorSchema),
    401: { description: 'Not signed in' },
    403: { description: 'Role not allowed' },
  },
})

const getRouteDef = createRoute({
  method: 'get',
  path: '/{id}',
  tags: ['Quotes'],
  summary: 'Get a quote',
  request: { params: idParamSchema },
  responses: {
    200: jsonResponse('The quote', quoteSchema),
    401: { description: 'Not signed in' },
    403: { description: 'Not your quote' },
    404: jsonResponse('Unknown quote', errorSchema),
  },
})

const updateRouteDef = createRoute({
  method: 'patch',
  path: '/{id}',
  tags: ['Quotes'],
  summary: 'Update a quote (artisan)',
  description:
    'Partial update, only while the quote is a `draft` or `sent`. `send: true` sends a draft.',
  request: { params: idParamSchema, body: jsonBody(updateBodySchema) },
  responses: {
    200: jsonResponse('The updated quote', quoteSchema),
    400: jsonResponse('Invalid body or `validUntil` in the past', errorSchema),
    401: { description: 'Not signed in' },
    403: { description: 'Not your quote' },
    404: jsonResponse('Unknown quote', errorSchema),
    409: jsonResponse('The quote can no longer be edited', errorSchema),
  },
})

const acceptRouteDef = createRoute({
  method: 'post',
  path: '/{id}/accept',
  tags: ['Quotes'],
  summary: 'Accept a quote',
  description:
    'Client only. The intervention moves to `accepted`, other quotes of the intervention are declined. 422 when the quote has expired.',
  request: { params: idParamSchema },
  responses: {
    200: jsonResponse('The accepted quote', quoteSchema),
    401: { description: 'Not signed in' },
    403: { description: 'Not a quote you received' },
    404: jsonResponse('Unknown quote', errorSchema),
    409: jsonResponse('The quote is not in the `sent` status', errorSchema),
    422: jsonResponse('The quote has expired', errorSchema),
  },
})

const declineRouteDef = createRoute({
  method: 'post',
  path: '/{id}/decline',
  tags: ['Quotes'],
  summary: 'Decline a quote',
  description: 'Client only.',
  request: { params: idParamSchema },
  responses: {
    200: jsonResponse('The declined quote', quoteSchema),
    401: { description: 'Not signed in' },
    403: { description: 'Not a quote you received' },
    404: jsonResponse('Unknown quote', errorSchema),
    409: jsonResponse('The quote is not in the `sent` status', errorSchema),
    422: jsonResponse('The quote has expired', errorSchema),
  },
})

type Env = {
  Variables: {
    session: typeof auth.$Infer.Session | null
  }
}

export const quotesRouter = new OpenAPIHono<Env>()

quotesRouter.use('*', requireAuth)

const currentUser = (session: Env['Variables']['session']) => {
  if (!session) throw new HTTPException(401)
  return session.user
}

const requireRole = (session: Env['Variables']['session'], role: 'customer' | 'worker') => {
  const user = currentUser(session)
  if (user.role !== role) throw new HTTPException(403)
  return user
}

// Customers, artisans and admins can read quotes; anyone else is turned away.
const requireParticipant = (session: Env['Variables']['session']): service.Caller => {
  const user = currentUser(session)
  if (user.role !== 'customer' && user.role !== 'worker' && user.role !== 'admin')
    throw new HTTPException(403)
  return { id: user.id, role: user.role }
}

quotesRouter.openapi(createRouteDef, async (c) => {
  const user = requireRole(c.get('session'), 'worker')
  const result = await service.create(user.id, c.req.valid('json'))

  if (result.ok) {
    c.header('Location', `/api/quotes/${result.value.id}`)
    return c.json(result.value, 201)
  }
  if (result.error === 'invalid_date')
    return c.json({ message: 'validUntil must not be in the past' }, 400)
  if (result.error === 'not_found') return c.json({ message: 'Intervention not found' }, 404)
  if (result.error === 'intervention_closed')
    return c.json({ message: 'This intervention no longer accepts quotes' }, 409)
  if (result.error === 'already_quoted')
    return c.json({ message: 'You already quoted this intervention' }, 409)
  return c.json({ message: 'This request was not sent to you' }, 403)
})

quotesRouter.openapi(listRouteDef, async (c) => {
  const caller = requireParticipant(c.get('session'))
  return c.json(await service.listFor(caller, c.req.valid('query')), 200)
})

quotesRouter.openapi(getRouteDef, async (c) => {
  const caller = requireParticipant(c.get('session'))
  const result = await service.findVisible(caller, c.req.valid('param').id)

  if (result.ok) return c.json(result.value, 200)
  if (result.error === 'not_found') return c.json({ message: 'Quote not found' }, 404)
  throw new HTTPException(403)
})

quotesRouter.openapi(updateRouteDef, async (c) => {
  const user = requireRole(c.get('session'), 'worker')
  const result = await service.update(user.id, c.req.valid('param').id, c.req.valid('json'))

  if (result.ok) return c.json(result.value, 200)
  if (result.error === 'not_found') return c.json({ message: 'Quote not found' }, 404)
  if (result.error === 'invalid_date')
    return c.json({ message: 'validUntil must not be in the past' }, 400)
  if (result.error === 'not_editable')
    return c.json({ message: 'Only a draft or sent quote can be edited' }, 409)
  throw new HTTPException(403)
})

quotesRouter.openapi(acceptRouteDef, async (c) => {
  const user = requireRole(c.get('session'), 'customer')
  const result = await service.accept(user.id, c.req.valid('param').id)

  if (result.ok) return c.json(result.value, 200)
  if (result.error === 'not_found') return c.json({ message: 'Quote not found' }, 404)
  if (result.error === 'expired') return c.json({ message: 'This quote has expired' }, 422)
  if (result.error === 'not_sent')
    return c.json({ message: 'Only a sent quote can be accepted' }, 409)
  throw new HTTPException(403)
})

quotesRouter.openapi(declineRouteDef, async (c) => {
  const user = requireRole(c.get('session'), 'customer')
  const result = await service.decline(user.id, c.req.valid('param').id)

  if (result.ok) return c.json(result.value, 200)
  if (result.error === 'not_found') return c.json({ message: 'Quote not found' }, 404)
  if (result.error === 'expired') return c.json({ message: 'This quote has expired' }, 422)
  if (result.error === 'not_sent')
    return c.json({ message: 'Only a sent quote can be declined' }, 409)
  throw new HTTPException(403)
})
