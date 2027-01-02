import { z } from '@hono/zod-openapi'

export const errorSchema = z.object({ message: z.string() })

const tradeSchema = z.object({ slug: z.string(), name: z.string() })

export const artisanSummarySchema = z.object({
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

export const artisanProfileSchema = artisanSummarySchema.extend({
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

export const searchQuerySchema = z
  .object({
    trade: z.string().trim().min(1).optional(),
    q: z.string().trim().min(1).max(100).optional(),
    lat: z.coerce.number().min(-90).max(90).optional(),
    lng: z.coerce.number().min(-180).max(180).optional(),
    minRating: z.coerce.number().min(1).max(5).optional(),
    maxHourlyRate: z.coerce.number().min(0).optional(),
    maxDistanceKm: z.coerce.number().positive().optional().openapi({
      description:
        'Maximum distance in km from the searched point. Needs `lat` and `lng`: artisans farther away are dropped.',
    }),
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
    if (query.maxDistanceKm !== undefined && query.lat === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'maxDistanceKm needs lat and lng',
        path: ['maxDistanceKm'],
      })
    }
  })

export const searchResponseSchema = z.object({
  data: z.array(artisanSummarySchema),
  meta: z.object({
    page: z.number().int(),
    pageSize: z.number().int(),
    total: z.number().int(),
  }),
})

export type ArtisanSummary = z.infer<typeof artisanSummarySchema>
export type ArtisanProfile = z.infer<typeof artisanProfileSchema>
export type SearchQuery = z.infer<typeof searchQuerySchema>
