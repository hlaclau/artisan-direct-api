import { z } from '@hono/zod-openapi'
import { interventionStatus } from '../../db/schema.ts'

export const statusSchema = z.enum(interventionStatus.enumValues)
export const urgencySchema = z.enum(['low', 'normal', 'urgent'])

const addressInputSchema = z.object({
  street: z.string().trim().min(1).max(300),
  postalCode: z.string().regex(/^\d{5}$/, 'postalCode must be 5 digits'),
  city: z.string().trim().min(1).max(100),
  latitude: z.number().min(-90).max(90).nullish(),
  longitude: z.number().min(-180).max(180).nullish(),
})

export const createBodySchema = z.object({
  tradeId: z.string().min(1),
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().min(10).max(2000),
  urgency: urgencySchema.default('normal'),
  address: addressInputSchema,
})

export const updateBodySchema = z
  .object({
    title: z.string().trim().min(3).max(120),
    description: z.string().trim().min(10).max(2000),
    urgency: urgencySchema,
    address: addressInputSchema,
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'At least one field is required')

export const submitBodySchema = z.object({
  artisanIds: z.array(z.string().min(1)).min(1).max(5),
})

export const idParamSchema = z.object({
  id: z.string().openapi({ param: { name: 'id', in: 'path' } }),
})

export const listQuerySchema = z.object({
  status: statusSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})

export const interventionSchema = z.object({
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

export const interventionListSchema = z.object({
  data: z.array(interventionSchema),
  meta: z.object({ page: z.number(), pageSize: z.number(), total: z.number() }),
})

export const submissionSchema = z.object({
  id: z.string(),
  interventionId: z.string(),
  artisanId: z.string(),
  status: z.enum(['pending', 'quoted', 'accepted', 'declined']),
  createdAt: z.string().datetime(),
})

export const artisanOptionSchema = z.object({
  id: z.string(),
  companyName: z.string(),
  city: z.string(),
  description: z.string().nullable(),
})

export const errorSchema = z.object({ message: z.string() })

export type CreateBody = z.infer<typeof createBodySchema>
export type UpdateBody = z.infer<typeof updateBodySchema>
export type ListQuery = z.infer<typeof listQuerySchema>
export type InterventionDto = z.infer<typeof interventionSchema>
export type SubmissionDto = z.infer<typeof submissionSchema>
export type ArtisanOptionDto = z.infer<typeof artisanOptionSchema>
