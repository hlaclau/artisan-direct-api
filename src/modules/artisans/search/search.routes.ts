import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import {
  artisanProfileSchema,
  errorSchema,
  searchQuerySchema,
  searchResponseSchema,
} from './search.schemas.ts'
import { findApprovedProfiles, findPhotos, loadCandidates } from './search.repository.ts'
import { searchArtisans, toArtisanProfile } from './search.service.ts'

const searchRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['Search'],
  summary: 'Search artisans (filters, sort, pagination, geolocation)',
  description:
    'Public. Only approved artisans are returned. With `lat` and `lng`, only artisans whose service area covers the point are kept, and each gets a `distanceKm`.',
  request: { query: searchQuerySchema },
  responses: {
    200: {
      description: 'A page of artisans',
      content: { 'application/json': { schema: searchResponseSchema } },
    },
  },
})

const getRoute = createRoute({
  method: 'get',
  path: '/{id}',
  tags: ['Search'],
  summary: 'Get an artisan public profile',
  description: 'Public. Private fields (SIRET, phone, documents) are never exposed.',
  request: { params: z.object({ id: z.string() }) },
  responses: {
    200: {
      description: 'The artisan',
      content: { 'application/json': { schema: artisanProfileSchema } },
    },
    404: {
      description: 'Artisan not found',
      content: { 'application/json': { schema: errorSchema } },
    },
  },
})

export const artisansSearchRouter = new OpenAPIHono()

artisansSearchRouter.openapi(searchRoute, async (c) => {
  const query = c.req.valid('query')
  const candidates = await loadCandidates(await findApprovedProfiles())
  const { data, total } = searchArtisans(candidates, query)

  return c.json({ data, meta: { page: query.page, pageSize: query.pageSize, total } }, 200)
})

artisansSearchRouter.openapi(getRoute, async (c, next) => {
  const { id } = c.req.valid('param')
  // Leave reserved sub-paths such as /me to the routes mounted after this router
  if (id === 'me') return next() as never

  const [row] = await findApprovedProfiles(id).limit(1)
  if (!row) return c.json({ message: 'Artisan not found' }, 404)

  const [candidate] = await loadCandidates([row])
  const photos = await findPhotos(row.profile.id)

  return c.json(toArtisanProfile(candidate!, row.profile, photos), 200)
})
