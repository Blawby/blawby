import { E2E_ADMIN_ID, findE2eAuthFixture } from '../../../../config/development-auth-fixtures.ts'
import { addLocalDays, localDateAt } from '../../../../utils/timezone.ts'
import type { SeedClient } from '../client.ts'
import type { CreateTenant } from '../seed.ts'
import { SEED_SUBDOMAINS, type SeedTenant } from '../manifest.ts'
import { alwaysOpen, publishProfile, recordProduct, seedLocation, seedMedia, toolFor, type Tool } from './common.ts'

export async function seedLodging(createTenant: CreateTenant): Promise<SeedTenant> {
  const { owner, tenant, location_id } = await createTenant({
    key: 'lodging', name: 'Cove Cabins', slug: 'cove-cabins', subdomain: SEED_SUBDOMAINS.lodging,
    vertical: 'lodging', currency: 'THB', timezone: 'Asia/Bangkok', subscription: null,
  })
  try {
    const tool = toolFor(owner, tenant)
    const location = await seedLocation(tool, tenant, 'cove', {
      title: 'Cove Cabins', email: 'host@cove-cabins.example', phone: '+61491570006', hours: alwaysOpen(),
      address: { regionCode: 'TH', addressLines: ['16 Cove Road'], languageCode: 'en', locality: 'Krabi', administrativeArea: 'Krabi', postalCode: '81000' },
    }, location_id)
    const memberId = tenant.memberIds[E2E_ADMIN_ID]
    if (!memberId) throw new Error('The Cove Cabins owner is not a member')
    for (let number = 1; number <= 64; number++) {
      const cabin = String(number).padStart(2, '0')
      const { product } = await tool<{ product: { id: string; slug: string; name: string; kind: string } }>('create_product', {
        kind: 'stay', name: `Cove Cabin ${cabin}`, active: true, idempotency_key: `seed-cabin-${cabin}`,
        variants: [{ name: 'Night', prices: [{ unit_amount: coveCabinNightlyPrice(cabin), currency: tenant.currency }] }],
        stay: { internal_name: `Cabin ${cabin}`, location_id: location.id, assigned_member_id: memberId,
          check_in_time: '15:00', check_out_time: '11:00', max_guests: 4, min_nights: 1,
          bedrooms: number === 1 ? 2 : 1, ...(number === 1 ? { amenities: ['wireless_internet'] } : {}) },
      })
      recordProduct(tenant, `cabin-${cabin}`, product)
    }
    for (const key of ['cabin-02', 'cabin-05']) {
      await tool('update_stay_arrival_guide', {
        product_id: tenant.products[key]!.id,
        check_in_method: 'lockbox', check_in_instructions: 'The lockbox code is 4821.',
        directions: 'Follow Cove Road to the gravel parking area. Take the lit path beside the garden to the cabin porch.',
        house_manual: [
          'The porch light switch is inside the front door. A flashlight and spare batteries are in the entry drawer.',
          'Extra towels are in the hall cupboard. Please leave beach towels in the basket by the front door so we can wash them separately.',
          'The kitchen tap is safe to drink from. Tea and coffee are on the shelf above the kettle. Please turn the kettle off at the wall when you leave.',
          'Keep the windows closed when the air conditioning is running. To cool the cabin before bed, use the remote on the shelf beside the bedroom door.',
          'The trail starts at the far end of the parking area. Please take a light if you are returning after dusk and close the garden gate behind you.',
        ].join('\n\n'),
      })
    }
    await publishProfile(tool, memberId, 'Cove host', 'Your host at Cove Cabins.')
    await seedLodgingPhotos(owner, tenant)
    await tool('set_product_location', { product_id: tenant.products['cabin-05']!.id, location_id: location.id, active: true, published: true })
    await owner.json('PUT', `/api/editor/organizations/${tenant.organizationId}/products/${tenant.products['cabin-05']!.id}/publication`, { published: true })
    await seedLodgingReservations(tool, tenant)
    return tenant
  } finally { await owner.dispose() }
}

export async function seedLodgingPhotos(owner: SeedClient, tenant: SeedTenant) {
  const first = tenant.products['cabin-01']!
  const last = tenant.products['cabin-64']!
  const room = await seedMedia(owner, tenant, 'cabin-room', 'room.avif', 'Cabin interior')
  const venue = await seedMedia(owner, tenant, 'cabin-grounds', 'venue.avif', 'Cabin grounds')
  const tool = toolFor(owner, tenant)
  await tool('set_media', { placement: { owner_type: 'product', owner_id: first.id, slot: 'image' }, asset_id: room.id })
  await tool('attach_media', { placement: { owner_type: 'product', owner_id: first.id, slot: 'gallery' }, asset_id: venue.id })
  for (const asset of [venue, room]) {
    await tool('attach_media', { placement: { owner_type: 'product', owner_id: last.id, slot: 'gallery' }, asset_id: asset.id })
  }
  // The published cabin: a home is listed with five photos.
  const listed = [room, venue, ...await Promise.all(['class', 'office', 'dish'].map(name => seedMedia(owner, tenant, `cabin-${name}`, `${name}.avif`, `Cabin ${name}`)))]
  for (const asset of listed) await tool('attach_media', { placement: { owner_type: 'product', owner_id: tenant.products['cabin-05']!.id, slot: 'gallery' }, asset_id: asset.id })
}

function coveCabinNightlyPrice(cabin: string) {
  return 230_000 + (Number(cabin) % 11) * 12_500
}

/** Direct stays spread across the opening Calendar range, including homes below the first screen. */
async function seedLodgingReservations(tool: Tool, tenant: SeedTenant) {
  const today = localDateAt(new Date(), tenant.timezone)
  // `paid` is what the host recorded against the stay, by how many days ago it came in: a deposit last month and its balance today.
  const reservations: Array<{ cabin: string; arrival: number; nights: number; guest: string; email?: string; paid?: Array<{ days_ago: number; amount_minor: number }> }> = [
    { cabin: '01', arrival: 0, nights: 3, guest: 'Mali Arun' },
    { cabin: '01', arrival: 8, nights: 2, guest: 'Iris Tan' },
    { cabin: '05', arrival: -1, nights: 3, guest: 'Eva Novak', email: findE2eAuthFixture('user-e2e-lodging-invitee').email },
    { cabin: '02', arrival: 2, nights: 4, guest: 'Niran Chai' },
    { cabin: '04', arrival: 4, nights: 2, guest: 'Anya Rao' },
    { cabin: '04', arrival: 18, nights: 5, guest: 'Mina Lee' },
    { cabin: '06', arrival: 12, nights: 3, guest: 'Luca Reed' },
    { cabin: '08', arrival: 1, nights: 2, guest: 'Theo Lim' },
    { cabin: '11', arrival: 6, nights: 4, guest: 'Bea Wong', paid: [{ days_ago: 0, amount_minor: 920_000 }] },
    { cabin: '13', arrival: 5, nights: 5, guest: 'Sara Iqbal', paid: [{ days_ago: 35, amount_minor: 510_000 }, { days_ago: 0, amount_minor: 765_000 }] },
    { cabin: '16', arrival: 17, nights: 3, guest: 'Hana Mori' },
    { cabin: '19', arrival: 10, nights: 3, guest: 'Lin Chen' },
    { cabin: '22', arrival: 7, nights: 3, guest: 'Owen Price', paid: [{ days_ago: 65, amount_minor: 690_000 }] },
    { cabin: '25', arrival: 20, nights: 4, guest: 'Leah Chen' },
    { cabin: '28', arrival: 0, nights: 5, guest: 'Maya Das' },
    { cabin: '30', arrival: 14, nights: 4, guest: 'Nina Cruz' },
    { cabin: '34', arrival: 13, nights: 2, guest: 'Suki Han' },
    { cabin: '38', arrival: 1, nights: 4, guest: 'Jo Santos' },
    { cabin: '42', arrival: 3, nights: 3, guest: 'Arun Patel', email: 'arun-patel@playwright.example' },
    { cabin: '46', arrival: 23, nights: 4, guest: 'Amira Noor' },
    { cabin: '50', arrival: 11, nights: 6, guest: 'Nico Gray' },
    { cabin: '53', arrival: 15, nights: 2, guest: 'Eli Brooks' },
    { cabin: '56', arrival: 21, nights: 6, guest: 'May Lin' },
    { cabin: '60', arrival: 8, nights: 3, guest: 'Nadia Aziz' },
    { cabin: '64', arrival: 2, nights: 3, guest: 'June Park' },
  ]
  for (const { cabin, arrival, nights, guest, email, paid = [] } of reservations) {
    const product = tenant.products[`cabin-${cabin}`]
    if (!product) throw new Error(`The Cove Cabins fixture is missing Cabin ${cabin}`)
    const check_in_date = addLocalDays(today, arrival)
    const { booking_id } = await tool<{ booking_id: string }>('create_product_booking', {
      product_id: product.id, check_in_date, check_out_date: addLocalDays(check_in_date, nights),
      guest_name: guest, ...(email ? { guest_email: email } : {}), adults: 2, children: 0, infants: 0, total_minor: coveCabinNightlyPrice(cabin) * nights,
      idempotency_key: `seed-cabin-${cabin}-${check_in_date}`,
    })
    for (const { days_ago, amount_minor } of paid) {
      await tool('record_stay_payment', { booking_id, amount_minor, method: 'bank_transfer', paid_on: addLocalDays(today, -days_ago), idempotency_key: `seed-payment-${cabin}-${days_ago}` })
    }
  }
}
