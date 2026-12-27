import { OpenAPIHono } from '@hono/zod-openapi'
import { Scalar } from '@scalar/hono-api-reference'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'
import { auth } from './auth.ts'
import { trustedOrigin } from './config.ts'
import { healthRoutes } from './modules/health/health.routes.ts'
import { adminArtisansRouter } from './modules/admin/admin.artisans.routes.ts'
import { roleRoutes } from './modules/account/role.routes.ts'
import { artisansRouter } from './modules/artisans/artisans.routes.ts'
import { artisansSearchRouter } from './modules/artisans/search/search.routes.ts'
import { interventionsRouter } from './modules/interventions/interventions.routes.ts'
import { quotesRouter } from './modules/quotes/quotes.routes.ts'
import { tradesRouter } from './modules/trades/trades.routes.ts'

export const app = new OpenAPIHono()

// Planned contracts are a dev aid: not served (nor shipped in the image) in production.
const isProd = process.env.NODE_ENV === 'production'
const planned = isProd ? undefined : (await import('../contracts/planned.json')).default

app.use(logger())
app.use(
  cors({
    origin: trustedOrigin,
    credentials: true,
  }),
)

app.on(['GET', 'POST'], '/api/auth/*', (c) => auth.handler(c.req.raw))

app.route('/', healthRoutes)
app.route('/api/admin/artisans', adminArtisansRouter)
app.route('/', roleRoutes)
// Public search first: artisansRouter requires a worker session on every path
app.route('/api/artisans', artisansSearchRouter)
app.route('/api/artisans', artisansRouter)
app.route('/api/trades', tradesRouter)
app.route('/api/interventions', interventionsRouter)
app.route('/api/quotes', quotesRouter)

const authBasePath = '/api/auth'
let authSchema: ReturnType<typeof auth.api.generateOpenAPISchema> | undefined

// Merges Better Auth's generated schema (paths are relative to its base path) into our document.
app.get('/openapi.json', async (c) => {
  const doc = app.getOpenAPI31Document({
    openapi: '3.1.0',
    info: { title: 'ArtisansDirect API', version: '0.0.0' },
  })
  authSchema ??= auth.api.generateOpenAPISchema()
  const { paths, components } = await authSchema

  const authPaths = Object.fromEntries(
    Object.entries(paths ?? {}).map(([path, item]) => [
      `${authBasePath}${path}`,
      Object.fromEntries(
        Object.entries(item as Record<string, object>).map(([method, op]) => [
          method,
          { ...op, tags: ['Auth'] },
        ]),
      ),
    ]),
  )

  return c.json({
    ...doc,
    paths: { ...doc.paths, ...authPaths },
    components: {
      ...doc.components,
      schemas: { ...doc.components?.schemas, ...components?.schemas },
      securitySchemes: { ...doc.components?.securitySchemes, ...components?.securitySchemes },
    },
  })
})

// Routes agreed with the front but not implemented yet. A route moves to the code once it ships.
if (planned) app.get('/openapi-planned.json', (c) => c.json(planned))

app.get(
  '/docs',
  Scalar({
    sources: [
      { title: 'Implemented', slug: 'implemented', url: '/openapi.json', default: true },
      ...(planned
        ? [{ title: 'Planned (contracts)', slug: 'planned', url: '/openapi-planned.json' }]
        : []),
    ],
    pageTitle: 'ArtisansDirect API',
    theme: 'deepSpace',
    defaultHttpClient: { targetKey: 'js', clientKey: 'fetch' },
    hideClientButton: true,
    telemetry: false,
  }),
)
