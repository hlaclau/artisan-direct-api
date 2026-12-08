import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../../db/index.ts'
import {
  user,
  workerPhotos,
  workerProfile,
  workerServicePrices,
  workerServices,
} from '../../db/schema.ts'

const tradeSchema = z.object({ slug: z.string(), name: z.string() })

const artisanSummarySchema = z.object({
  id: z.string(),
  displayName: z.string(),
  description: z.string().nullable(),
  city: z.string().nullable(),
  trades: z.array(tradeSchema),
  rates: z.object({ hourlyRate: z.number().nullable(), travelFee: z.number().nullable() }),
  ratingAverage: z.number().nullable(),
  reviewCount: z.number().int(),
  distanceKm: z.number().nullable(),
})

const artisanProfileSchema = artisanSummarySchema.extend({
  serviceArea: z
    .object({
      address: z.string(),
      latitude: z.number(),
      longitude: z.number(),
      radiusKm: z.number().int(),
    })
    .nullable(),
  photos: z.array(z.object({ id: z.string(), url: z.string(), createdAt: z.string().datetime() })),
})

const errorSchema = z.object({ message: z.string() })

const searchQuerySchema = z
  .object({
    trade: z.string().trim().min(1).optional(),
    q: z.string().trim().min(1).max(100).optional(),
    lat: z.coerce.number().min(-90).max(90).optional(),
    lng: z.coerce.number().min(-180).max(180).optional(),
    minRating: z.coerce.number().min(1).max(5).optional(),
    maxHourlyRate: z.coerce.number().min(0).optional(),
    sort: z.enum(['relevance', 'distance', 'rating', 'price']).default('relevance'),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  })
  .superRefine((query, ctx) => {
    if ((query.lat === undefined) !== (query.lng === undefined)) {
      ctx.addIssue({
        code: 'custom',
        message: 'lat and lng must be set together',
        path: [query.lat === undefined ? 'lat' : 'lng'],
      })
    }
    if (query.sort === 'distance' && query.lat === undefined) {
      ctx.addIssue({ code: 'custom', message: 'sort=distance needs lat and lng', path: ['sort'] })
    }
  })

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
      content: {
        'application/json': {
          schema: z.object({
            data: z.array(artisanSummarySchema),
            meta: z.object({
              page: z.number().int(),
              pageSize: z.number().int(),
              total: z.number().int(),
            }),
          }),
        },
      },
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

type ProfileRow = typeof workerProfile.$inferSelect
type Artisan = z.infer<typeof artisanSummarySchema> & { serviceRadiusKm: number }

// Lowercase without accents, so "Électricité" and "electricite" match
const fold = (value: string) =>
  value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()

const slugify = (value: string) =>
  fold(value)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

const toNumber = (value: string | null) => (value === null ? null : Number(value))

const distanceKm = (lat1: number, lng1: number, lat2: number, lng2: number) => {
  const rad = (deg: number) => (deg * Math.PI) / 180
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2
  return 6371 * 2 * Math.asin(Math.sqrt(a))
}

const round1 = (value: number) => Math.round(value * 10) / 10

// Trades come from the `job` of the services an artisan offers, rates from their hourly prices.
// Ratings do not exist yet: there is no reviews table.
async function loadArtisans(rows: { profile: ProfileRow; userName: string }[]) {
  const ids = rows.map(({ profile }) => profile.id)
  const services = ids.length
    ? await db.select().from(workerServices).where(inArray(workerServices.workerId, ids))
    : []
  const prices = services.length
    ? await db
        .select()
        .from(workerServicePrices)
        .where(
          and(
            inArray(
              workerServicePrices.serviceId,
              services.map((service) => service.id),
            ),
            eq(workerServicePrices.pricingType, 'hourly'),
          ),
        )
    : []

  const workerOfService = new Map(services.map((service) => [service.id, service.workerId]))

  return rows.map(({ profile, userName }): Artisan => {
    const jobs = new Set(
      services
        .filter((service) => service.workerId === profile.id && service.job?.trim())
        .map((service) => service.job!.trim()),
    )
    const hourly = prices
      .filter((price) => workerOfService.get(price.serviceId) === profile.id)
      .map((price) => Number(price.amount))
      .filter((amount) => !Number.isNaN(amount))

    return {
      id: profile.id,
      displayName: profile.companyName?.trim() || userName,
      description: profile.description,
      city: profile.city,
      trades: [...jobs].map((job) => ({ slug: slugify(job), name: job })),
      rates: { hourlyRate: hourly.length ? Math.min(...hourly) : null, travelFee: null },
      ratingAverage: null,
      reviewCount: 0,
      distanceKm: null,
      serviceRadiusKm: profile.serviceRadiusKm,
    }
  })
}

const approvedProfiles = (id?: string) =>
  db
    .select({ profile: workerProfile, userName: user.name })
    .from(workerProfile)
    .innerJoin(user, eq(user.id, workerProfile.userId))
    .where(
      and(
        eq(workerProfile.validationStatus, 'approved'),
        id ? eq(workerProfile.id, id) : undefined,
      ),
    )

export const artisansSearchRouter = new OpenAPIHono()

artisansSearchRouter.openapi(searchRoute, async (c) => {
  const { trade, q, lat, lng, minRating, maxHourlyRate, sort, page, pageSize } =
    c.req.valid('query')

  const rows = await approvedProfiles()
  const coordinates = new Map(
    rows.map(({ profile }) => [
      profile.id,
      [toNumber(profile.departureLatitude), toNumber(profile.departureLongitude)] as const,
    ]),
  )
  let artisans = await loadArtisans(rows)

  if (trade) {
    const wanted = slugify(trade)
    artisans = artisans.filter((artisan) => artisan.trades.some((t) => t.slug === wanted))
  }
  if (q) {
    const wanted = fold(q)
    artisans = artisans.filter((artisan) =>
      fold(`${artisan.displayName} ${artisan.description ?? ''}`).includes(wanted),
    )
  }
  if (minRating !== undefined) {
    artisans = artisans.filter((a) => a.ratingAverage !== null && a.ratingAverage >= minRating)
  }
  if (maxHourlyRate !== undefined) {
    artisans = artisans.filter(
      (a) => a.rates.hourlyRate !== null && a.rates.hourlyRate <= maxHourlyRate,
    )
  }
  if (lat !== undefined && lng !== undefined) {
    artisans = artisans.flatMap((artisan) => {
      const [artisanLat, artisanLng] = coordinates.get(artisan.id)!
      if (artisanLat === null || artisanLng === null) return []
      const distance = distanceKm(lat, lng, artisanLat, artisanLng)
      return distance <= artisan.serviceRadiusKm
        ? [{ ...artisan, distanceKm: round1(distance) }]
        : []
    })
  }

  const byName = (a: Artisan, b: Artisan) => a.displayName.localeCompare(b.displayName)
  const byDistance = (a: Artisan, b: Artisan) => (a.distanceKm ?? 0) - (b.distanceKm ?? 0)
  const byPrice = (a: Artisan, b: Artisan) =>
    (a.rates.hourlyRate ?? Infinity) - (b.rates.hourlyRate ?? Infinity)
  const compare =
    sort === 'distance' || (sort === 'relevance' && lat !== undefined)
      ? byDistance
      : sort === 'price'
        ? byPrice
        : byName
  artisans.sort((a, b) => compare(a, b) || byName(a, b))

  const start = (page - 1) * pageSize
  const data = artisans
    .slice(start, start + pageSize)
    .map(({ serviceRadiusKm: _radius, ...artisan }) => artisan)

  return c.json({ data, meta: { page, pageSize, total: artisans.length } }, 200)
})

artisansSearchRouter.openapi(getRoute, async (c, next) => {
  const { id } = c.req.valid('param')
  // Leave reserved sub-paths such as /me to the routes mounted after this router
  if (id === 'me') return next() as never

  const [row] = await approvedProfiles(id).limit(1)
  if (!row) return c.json({ message: 'Artisan not found' }, 404)

  const [artisan] = await loadArtisans([row])
  const photos = await db
    .select()
    .from(workerPhotos)
    .where(eq(workerPhotos.workerId, row.profile.id))
  const { profile } = row
  const latitude = toNumber(profile.departureLatitude)
  const longitude = toNumber(profile.departureLongitude)

  const { serviceRadiusKm: _radius, ...summary } = artisan!
  return c.json(
    {
      ...summary,
      serviceArea:
        latitude === null || longitude === null
          ? null
          : {
              address: profile.departureAddress ?? profile.address ?? '',
              latitude,
              longitude,
              radiusKm: profile.serviceRadiusKm,
            },
      photos: photos.map((photo) => ({
        id: photo.id,
        url: photo.fileUrl,
        createdAt: photo.createdAt.toISOString(),
      })),
    },
    200,
  )
})
