import { describe, expect, it } from 'vitest'
import type { SearchQuery } from './search.schemas.ts'
import { type Candidate, distanceKm, searchArtisans, slugify, toSummary } from './search.service.ts'

const candidate = (name: string, overrides: Partial<Candidate> = {}): Candidate => ({
  id: name,
  displayName: name,
  description: null,
  city: null,
  trades: [],
  rates: { hourlyRate: null, travelFee: null },
  ratingAverage: null,
  reviewCount: 0,
  distanceKm: null,
  latitude: null,
  longitude: null,
  serviceRadiusKm: 30,
  ...overrides,
})

const query = (overrides: Partial<SearchQuery> = {}): SearchQuery => ({
  sort: 'relevance',
  page: 1,
  pageSize: 20,
  ...overrides,
})

const names = (candidates: Candidate[], q: Partial<SearchQuery> = {}) =>
  searchArtisans(candidates, query(q)).data.map((artisan) => artisan.displayName)

describe('slugify', () => {
  it('lowercases, removes accents and turns separators into dashes', () => {
    expect(slugify('Électricité générale')).toBe('electricite-generale')
    expect(slugify('  Plomberie / chauffage ')).toBe('plomberie-chauffage')
  })
})

describe('distanceKm', () => {
  it('is zero for the same point and about 392 km between Lyon and Paris', () => {
    expect(distanceKm(45.767, 4.836, 45.767, 4.836)).toBe(0)
    expect(distanceKm(45.767, 4.836, 48.857, 2.352)).toBeGreaterThan(390)
    expect(distanceKm(45.767, 4.836, 48.857, 2.352)).toBeLessThan(395)
  })
})

describe('searchArtisans', () => {
  const lyon = { latitude: 45.767, longitude: 4.836 }
  const all = [
    candidate('Bernard', { rates: { hourlyRate: 80, travelFee: null } }),
    candidate('Alice', {
      description: 'Électricienne',
      trades: [{ slug: 'electricite', name: 'Électricité' }],
      rates: { hourlyRate: 50, travelFee: null },
      ratingAverage: 4.5,
      ...lyon,
    }),
    candidate('Chloé', { ...lyon, latitude: 45.8, serviceRadiusKm: 2 }),
  ]

  it('sorts by name by default', () => {
    expect(names(all)).toEqual(['Alice', 'Bernard', 'Chloé'])
  })

  it('filters by trade, text, rating and rate', () => {
    expect(names(all, { trade: 'ÉLECTRICITÉ' })).toEqual(['Alice'])
    expect(names(all, { q: 'electricienne' })).toEqual(['Alice'])
    expect(names(all, { minRating: 4 })).toEqual(['Alice'])
    expect(names(all, { maxHourlyRate: 60 })).toEqual(['Alice'])
  })

  it('keeps artisans whose radius covers the point and adds the distance', () => {
    const { data } = searchArtisans(all, query({ lat: 45.77, lng: 4.84 }))
    expect(data.map((artisan) => artisan.displayName)).toEqual(['Alice'])
    expect(data[0]!.distanceKm).toBeGreaterThanOrEqual(0)
  })

  it('sorts by price with missing rates last', () => {
    expect(names(all, { sort: 'price' })).toEqual(['Alice', 'Bernard', 'Chloé'])
  })

  it('paginates and reports the total before paging', () => {
    expect(searchArtisans(all, query({ page: 2, pageSize: 2 }))).toMatchObject({
      total: 3,
      data: [{ displayName: 'Chloé' }],
    })
  })

  it('does not expose the internal fields', () => {
    const summary = toSummary(all[1]!)
    expect(summary).not.toHaveProperty('latitude')
    expect(summary).not.toHaveProperty('serviceRadiusKm')
  })
})
