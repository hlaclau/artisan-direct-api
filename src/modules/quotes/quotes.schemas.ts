import { z } from '@hono/zod-openapi'
import { quoteStatus } from '../../db/schema.ts'

export const statusSchema = z.enum(quoteStatus.enumValues)

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected a YYYY-MM-DD date')

export const lineSchema = z.object({
  label: z.string().trim().min(1).max(200),
  quantity: z.number().positive().max(100000),
  unitPriceCents: z.number().int().min(0).max(100_000_000),
})

const linesSchema = z.array(lineSchema).min(1).max(50)
const messageSchema = z.string().trim().max(1000)

export const createBodySchema = z.object({
  interventionId: z.string().min(1),
  lines: linesSchema,
  message: messageSchema.optional(),
  validUntil: dateSchema,
  send: z.boolean().default(true),
})

export const updateBodySchema = z
  .object({
    lines: linesSchema,
    message: messageSchema,
    validUntil: dateSchema,
    send: z.boolean(),
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'At least one field is required')

export const idParamSchema = z.object({
  id: z.string().openapi({ param: { name: 'id', in: 'path' } }),
})

export const listQuerySchema = z.object({
  status: statusSchema.optional(),
  interventionId: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})

export const quoteSchema = z.object({
  id: z.string(),
  interventionId: z.string(),
  artisanId: z.string(),
  lines: z.array(lineSchema),
  totalCents: z.number().int(),
  currency: z.literal('EUR'),
  message: z.string().nullable(),
  validUntil: z.string(),
  status: statusSchema,
  createdAt: z.string().datetime(),
})

export const quoteListSchema = z.object({
  data: z.array(quoteSchema),
  meta: z.object({ page: z.number(), pageSize: z.number(), total: z.number() }),
})

export const errorSchema = z.object({ message: z.string() })

export type CreateBody = z.infer<typeof createBodySchema>
export type UpdateBody = z.infer<typeof updateBodySchema>
export type ListQuery = z.infer<typeof listQuerySchema>
export type QuoteDto = z.infer<typeof quoteSchema>
export type LineInput = z.infer<typeof lineSchema>
