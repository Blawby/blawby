import { readFileSync } from 'node:fs'
import type { SeedTenantKey } from '../../../config/development-auth-fixtures.ts'
import { calendarDayOffset } from '../../../shared/calendar-date.ts'
import { localDateAt } from '../../../utils/timezone.ts'

/** Each seeded business's subdomain; tests address its public site with it. */
export const SEED_SUBDOMAINS: Record<SeedTenantKey, string> = { restaurant: 'demo', experience: 'clayhouse', legal: 'harbor-legal', lodging: 'cove-cabins', agency: 'northlight' }

/** Written by the seed in Playwright's global setup; read by specs in their workers. */
export const SEED_MANIFEST_PATH = new URL(`../.seed/manifest-${process.env.PLAYWRIGHT_PORT ?? 3000}.json`, import.meta.url)

export interface SeedTenant {
  key: SeedTenantKey
  organizationId: string
  name: string
  slug: string
  subdomain: string
  vertical: string
  currency: string
  timezone: string
  /** The business's date when it was seeded; its bookings are placed from it, whatever day a spec runs on. */
  seedDay: string
  /** Better Auth membership id by user id. */
  memberIds: Record<string, string>
  locations: Record<string, { id: string; slug: string; title: string; timezone: string }>
  products: Record<string, { id: string; slug: string; name: string; kind: string }>
  media: Record<string, { id: string; public_url: string }>
  collections: Record<string, { id: string; name: string; location_id: string | null }>
  categories: Record<string, { id: string; name: string }>
  careerJobs: Record<string, { id: string; slug: string; title: string }>
}

export interface SeedManifest {
  baseURL: string
  adminUserId: string
  /** Blawby's own organization, which runs the platform template. */
  platformOrganizationId: string
  tenants: Record<SeedTenantKey, SeedTenant>
}

let cached: SeedManifest | null = null

/** The seeded businesses. A spec that runs before the seed fails here, by name. */
export function seed(): SeedManifest {
  if (!cached) {
    try {
      cached = JSON.parse(readFileSync(SEED_MANIFEST_PATH, 'utf8')) as SeedManifest
    } catch (error) {
      throw new Error("The E2E seed manifest is missing; Playwright's global setup writes it", { cause: error })
    }
  }
  return cached
}

export function seededTenant(key: SeedTenantKey): SeedTenant {
  const tenant = seed().tenants[key]
  if (!tenant) throw new Error(`The E2E seed has no ${key} tenant`)
  return tenant
}

/** How many days after `seedDay` it is now in the business, for a screen that takes no date and reads the clock: 1 once a run has crossed its midnight. */
export function daysSinceSeed(tenant: SeedTenant): number {
  return calendarDayOffset(tenant.seedDay, localDateAt(new Date(), tenant.timezone))
}
