import type { CreateTenant } from '../seed.ts'
import { SEED_SUBDOMAINS, type SeedTenant } from '../manifest.ts'
import { everyDay, seedLocation, toolFor } from './common.ts'

// Northlight Studio is a fictional design agency: a website and a contact
// address, with nothing to book. The iOS contract check reads it as every
// released app build, so a build is never sent a business type it cannot open.
export async function seedAgency(createTenant: CreateTenant): Promise<SeedTenant> {
  const { owner, tenant, location_id } = await createTenant({
    key: 'agency', name: 'Northlight Studio', slug: 'northlight-studio', subdomain: SEED_SUBDOMAINS.agency,
    vertical: 'agency', currency: 'USD', timezone: 'America/Los_Angeles', subscription: null,
  })
  try {
    await seedLocation(toolFor(owner, tenant), tenant, 'studio', {
      title: 'Northlight Studio', email: 'hello@northlight.example', phone: '+15035550142', hours: everyDay(9, 17, [1, 2, 3, 4, 5]),
      address: { regionCode: 'US', addressLines: ['410 NW Couch Street'], locality: 'Portland', administrativeArea: 'OR', postalCode: '97209' },
    }, location_id)
    return tenant
  } finally { await owner.dispose() }
}
