import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { HTTPException } from 'hono/http-exception'
import { auth } from '../../auth.ts'
import { requireAuth } from '../../middlewares/require-auth.ts'
import {
  artisanOptionSchema,
  createBodySchema,
  errorSchema,
  idParamSchema,
  interventionListSchema,
  interventionSchema,
  listQuerySchema,
  submissionSchema,
  submitBodySchema,
  updateBodySchema,
} from './interventions.schemas.ts'
import * as service from './interventions.service.ts'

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
    200: jsonResponse('A page of interventions', interventionListSchema),
    401: { description: 'Not signed in' },
    403: { description: 'Role not allowed' },
  },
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
  description:
    'Partial update, while the status is `draft`, `submitted` or `quoted` (not yet accepted).',
  request: { params: idParamSchema, body: jsonBody(updateBodySchema) },
  responses: {
    200: jsonResponse('The updated intervention', interventionSchema),
    401: { description: 'Not signed in' },
    403: { description: 'Not your intervention' },
    404: jsonResponse('Unknown intervention', errorSchema),
    409: jsonResponse('The intervention can no longer be edited', errorSchema),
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

const cancelRouteDef = createRoute({
  method: 'post',
  path: '/{id}/cancel',
  tags: ['Interventions'],
  summary: 'Cancel an intervention request',
  description: 'Allowed from `draft`, `submitted` and `quoted`. Moves it to `cancelled`.',
  request: { params: idParamSchema },
  responses: {
    200: jsonResponse('The cancelled intervention', interventionSchema),
    401: { description: 'Not signed in' },
    403: { description: 'Not your intervention' },
    404: jsonResponse('Unknown intervention', errorSchema),
    409: jsonResponse('The intervention can no longer be cancelled', errorSchema),
  },
})

const answerRouteDef = (decision: 'accept' | 'decline') =>
  createRoute({
    method: 'post',
    path: `/{id}/${decision}`,
    tags: ['Interventions'],
    summary: `${decision === 'accept' ? 'Accept' : 'Decline'} an intervention request`,
    description: `Artisan only, for a request sent to them. Marks their submission \`${decision === 'accept' ? 'accepted' : 'declined'}\`.`,
    request: { params: idParamSchema },
    responses: {
      200: jsonResponse('The updated submission', submissionSchema),
      401: { description: 'Not signed in' },
      403: { description: 'Not an artisan, or request not sent to you' },
      404: jsonResponse('Unknown intervention', errorSchema),
      409: jsonResponse('Already answered, or the request is closed', errorSchema),
    },
  })
const acceptRouteDef = answerRouteDef('accept')
const declineRouteDef = answerRouteDef('decline')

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

// Customers, artisans and admins can read requests; anyone else is turned away.
const requireParticipant = (session: Env['Variables']['session']): service.Caller => {
  const user = currentUser(session)
  if (user.role !== 'customer' && user.role !== 'worker' && user.role !== 'admin')
    throw new HTTPException(403)
  return { id: user.id, role: user.role }
}

interventionsRouter.openapi(createRouteDef, async (c) => {
  const user = requireCustomer(c.get('session'))
  const body = c.req.valid('json')

  if (!(await service.tradeExists(body.tradeId))) return c.json({ message: 'Trade not found' }, 404)

  const created = await service.createDraft(user.id, body)
  c.header('Location', `/api/interventions/${created.id}`)
  return c.json(created, 201)
})

interventionsRouter.openapi(listRouteDef, async (c) => {
  const caller = requireParticipant(c.get('session'))
  return c.json(await service.listFor(caller, c.req.valid('query')), 200)
})

// Declared before `/{id}` so that "artisans" is not read as an intervention id.
interventionsRouter.openapi(artisansRouteDef, async (c) => {
  requireCustomer(c.get('session'))
  return c.json({ data: await service.listEligibleArtisans() }, 200)
})

interventionsRouter.openapi(getRouteDef, async (c) => {
  const caller = requireParticipant(c.get('session'))
  const result = await service.findVisible(caller, c.req.valid('param').id)

  if (result.ok) return c.json(result.value, 200)
  if (result.error === 'not_found') return c.json({ message: 'Intervention not found' }, 404)
  throw new HTTPException(403)
})

interventionsRouter.openapi(updateRouteDef, async (c) => {
  const user = requireCustomer(c.get('session'))
  const result = await service.updateRequest(user.id, c.req.valid('param').id, c.req.valid('json'))

  if (result.ok) return c.json(result.value, 200)
  if (result.error === 'not_found') return c.json({ message: 'Intervention not found' }, 404)
  if (result.error === 'not_editable') {
    return c.json({ message: 'An accepted or closed request can no longer be updated' }, 409)
  }
  throw new HTTPException(403)
})

interventionsRouter.openapi(deleteRouteDef, async (c) => {
  const user = requireCustomer(c.get('session'))
  const result = await service.deleteDraft(user.id, c.req.valid('param').id)

  if (result.ok) return c.body(null, 204)
  if (result.error === 'not_found') return c.json({ message: 'Intervention not found' }, 404)
  if (result.error === 'not_draft') return c.json({ message: 'Only a draft can be deleted' }, 409)
  throw new HTTPException(403)
})

interventionsRouter.openapi(submitRouteDef, async (c) => {
  const user = requireCustomer(c.get('session'))
  const { id } = c.req.valid('param')
  const result = await service.submitDraft(user.id, id, c.req.valid('json').artisanIds)

  if (result.ok) {
    c.header('Location', `/api/interventions/${id}`)
    return c.json({ data: result.value }, 201)
  }
  if (result.error === 'not_found') return c.json({ message: 'Intervention not found' }, 404)
  if (result.error === 'artisan_not_found') return c.json({ message: 'Artisan not found' }, 404)
  if (result.error === 'not_draft') return c.json({ message: 'Only a draft can be submitted' }, 409)
  throw new HTTPException(403)
})

interventionsRouter.openapi(cancelRouteDef, async (c) => {
  const user = requireCustomer(c.get('session'))
  const result = await service.cancel(user.id, c.req.valid('param').id)

  if (result.ok) return c.json(result.value, 200)
  if (result.error === 'not_found') return c.json({ message: 'Intervention not found' }, 404)
  if (result.error === 'invalid_transition') {
    return c.json({ message: 'This request can no longer be cancelled' }, 409)
  }
  throw new HTTPException(403)
})

const requireArtisan = (session: Env['Variables']['session']) => {
  const user = currentUser(session)
  if (user.role !== 'worker') throw new HTTPException(403)
  return user
}

const answerHandler =
  (decision: 'accepted' | 'declined') =>
  async (c: { get: (k: 'session') => Env['Variables']['session'] }, id: string) => {
    const user = requireArtisan(c.get('session'))
    return service.answer(user.id, id, decision)
  }
const answerAccept = answerHandler('accepted')
const answerDecline = answerHandler('declined')

interventionsRouter.openapi(acceptRouteDef, async (c) => {
  const result = await answerAccept(c, c.req.valid('param').id)
  if (result.ok) return c.json(result.value, 200)
  if (result.error === 'not_found') return c.json({ message: 'Intervention not found' }, 404)
  if (result.error === 'invalid_transition') {
    return c.json({ message: 'This request can no longer be answered' }, 409)
  }
  throw new HTTPException(403)
})

interventionsRouter.openapi(declineRouteDef, async (c) => {
  const result = await answerDecline(c, c.req.valid('param').id)
  if (result.ok) return c.json(result.value, 200)
  if (result.error === 'not_found') return c.json({ message: 'Intervention not found' }, 404)
  if (result.error === 'invalid_transition') {
    return c.json({ message: 'This request can no longer be answered' }, 409)
  }
  throw new HTTPException(403)
})
