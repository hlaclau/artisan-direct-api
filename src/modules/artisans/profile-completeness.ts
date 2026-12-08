import { and, sql } from 'drizzle-orm'
import { workerProfile } from '../../db/schema.ts'

// Used in every decision query so concurrent changes cannot bypass completeness.
export const completeProfile = and(
  ...[
    workerProfile.companyName,
    workerProfile.phone,
    workerProfile.address,
    workerProfile.postalCode,
    workerProfile.city,
    workerProfile.country,
    workerProfile.departureAddress,
    workerProfile.departurePostalCode,
    workerProfile.departureCity,
  ].map((column) => sql`${column} IS NOT NULL AND ${column} ~ '[^[:space:]]'`),
  sql`${workerProfile.siret} ~ '^[0-9]{14}$'`,
  sql`${workerProfile.serviceRadiusKm} IS NOT NULL`,
)
