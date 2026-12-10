import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../../../db/index.ts'
import {
  user,
  workerPhotos,
  workerProfile,
  workerServicePrices,
  workerServices,
} from '../../../db/schema.ts'
import { slugify, toNumber, type Candidate } from './search.service.ts'

type ProfileRow = typeof workerProfile.$inferSelect
type ApprovedRow = { profile: ProfileRow; userName: string }

export const findApprovedProfiles = (id?: string) =>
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

export const findPhotos = (workerId: string) =>
  db.select().from(workerPhotos).where(eq(workerPhotos.workerId, workerId))

// Trades come from the `job` of the services an artisan offers, rates from their hourly prices.
export async function loadCandidates(rows: ApprovedRow[]): Promise<Candidate[]> {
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

  return rows.map(({ profile, userName }): Candidate => {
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
      latitude: toNumber(profile.departureLatitude),
      longitude: toNumber(profile.departureLongitude),
      serviceRadiusKm: profile.serviceRadiusKm,
    }
  })
}
