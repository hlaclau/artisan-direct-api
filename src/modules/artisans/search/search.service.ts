import type { workerProfile } from '../../../db/schema.ts'
import type { ArtisanProfile, ArtisanSummary, SearchQuery } from './search.schemas.ts'

type ProfileRow = typeof workerProfile.$inferSelect
type Photo = { id: string; fileUrl: string; createdAt: Date }

// An artisan as the search sees it: the public summary plus what filtering needs
export type Candidate = ArtisanSummary & {
  latitude: number | null
  longitude: number | null
  serviceRadiusKm: number
}

// Lowercase without accents, so "Électricité" and "electricite" match
export const fold = (value: string) =>
  value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()

export const slugify = (value: string) =>
  fold(value)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

export const toNumber = (value: string | null) => (value === null ? null : Number(value))

export const distanceKm = (lat1: number, lng1: number, lat2: number, lng2: number) => {
  const rad = (deg: number) => (deg * Math.PI) / 180
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2
  return 6371 * 2 * Math.asin(Math.sqrt(a))
}

const round1 = (value: number) => Math.round(value * 10) / 10

// Ratings do not exist yet (no reviews table): the rating filter keeps nobody.
function filterCandidates(candidates: Candidate[], query: SearchQuery) {
  const { trade, q, lat, lng, minRating, maxHourlyRate, maxDistanceKm } = query
  let result = candidates

  if (trade) {
    const wanted = slugify(trade)
    result = result.filter((c) => c.trades.some((t) => t.slug === wanted))
  }
  if (q) {
    const wanted = fold(q)
    result = result.filter((c) => fold(`${c.displayName} ${c.description ?? ''}`).includes(wanted))
  }
  if (minRating !== undefined) {
    result = result.filter((c) => c.ratingAverage !== null && c.ratingAverage >= minRating)
  }
  if (maxHourlyRate !== undefined) {
    result = result.filter(
      (c) => c.rates.hourlyRate !== null && c.rates.hourlyRate <= maxHourlyRate,
    )
  }
  if (lat !== undefined && lng !== undefined) {
    // Only artisans whose service area covers the point stay, with their distance.
    // The maximum distance applies to the rounded value, the one the client sees.
    result = result.flatMap((c) => {
      if (c.latitude === null || c.longitude === null) return []
      const distance = distanceKm(lat, lng, c.latitude, c.longitude)
      if (distance > c.serviceRadiusKm) return []
      const rounded = round1(distance)
      return maxDistanceKm === undefined || rounded <= maxDistanceKm
        ? [{ ...c, distanceKm: rounded }]
        : []
    })
  }
  return result
}

const byName = (a: Candidate, b: Candidate) => a.displayName.localeCompare(b.displayName)
const byDistance = (a: Candidate, b: Candidate) => (a.distanceKm ?? 0) - (b.distanceKm ?? 0)
// Best rated first, artisans without a rating (no reviews yet) last
const byRating = (a: Candidate, b: Candidate) =>
  (b.ratingAverage ?? -Infinity) - (a.ratingAverage ?? -Infinity)
const byPrice = (a: Candidate, b: Candidate) =>
  (a.rates.hourlyRate ?? Infinity) - (b.rates.hourlyRate ?? Infinity)

function sortCandidates(candidates: Candidate[], query: SearchQuery) {
  const { sort, lat } = query
  const compare =
    sort === 'distance' || (sort === 'relevance' && lat !== undefined)
      ? byDistance
      : sort === 'price'
        ? byPrice
        : sort === 'rating'
          ? byRating
          : byName
  return [...candidates].sort((a, b) => compare(a, b) || byName(a, b))
}

export const toSummary = ({
  latitude: _latitude,
  longitude: _longitude,
  serviceRadiusKm: _radius,
  ...summary
}: Candidate): ArtisanSummary => summary

export function searchArtisans(candidates: Candidate[], query: SearchQuery) {
  const sorted = sortCandidates(filterCandidates(candidates, query), query)
  const start = (query.page - 1) * query.pageSize
  return {
    data: sorted.slice(start, start + query.pageSize).map(toSummary),
    total: sorted.length,
  }
}

export function toArtisanProfile(
  candidate: Candidate,
  profile: ProfileRow,
  photos: Photo[],
): ArtisanProfile {
  const { latitude, longitude } = candidate
  return {
    ...toSummary(candidate),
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
  }
}
