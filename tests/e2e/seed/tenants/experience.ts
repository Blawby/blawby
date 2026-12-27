import type { CreateTenant } from '../seed.ts'
import { SEED_SUBDOMAINS, type SeedTenant } from '../manifest.ts'
import { alwaysOpen, publishProfile, recordProduct, seedLocation, seedMedia, toolFor } from './common.ts'

const HOST_ID = 'user-e2e-pottery-location-owner'

// Clayhouse Studio is a fictional pottery school in Krabi: a studio in Ao Nang
// with a daily wheel class hosted by one teacher. The studio never closes, so
// its class times are always in hours.
export async function seedExperience(createTenant: CreateTenant): Promise<SeedTenant> {
  const { owner, tenant, location_id } = await createTenant({
    key: 'experience', name: 'Clayhouse Studio', slug: 'clayhouse-studio', subdomain: SEED_SUBDOMAINS.experience,
    vertical: 'experience', currency: 'THB', timezone: 'Asia/Bangkok', subscription: 'growth',
  })
  try {
    await owner.json('PATCH', '/api/user/notification-preferences', { category: 'reservations_bookings', email: true, whatsapp: true, push: false }, [200])
    await owner.json('PATCH', '/api/user/notification-preferences', { category: 'messages', email: true, whatsapp: true, push: false }, [200])
    const tool = toolFor(owner, tenant)
    const address = (street: string) => ({ regionCode: 'TH', addressLines: [street], locality: 'Krabi', administrativeArea: 'Krabi', postalCode: '81000' })
    const aoNang = await seedLocation(tool, tenant, 'ao-nang', { title: 'Ao Nang Studio', email: 'aonang@clayhouse.example', phone: '+66812345678', hours: alwaysOpen(), address: address('12 Ao Nang Road') }, location_id)

    const hostMemberId = tenant.memberIds[HOST_ID]
    if (!hostMemberId) throw new Error('The Clayhouse host is not a member')
    await publishProfile(tool, hostMemberId, 'Mali, studio teacher', 'Mali has taught the wheel in Ao Nang for ten years.')

    const classImage = await seedMedia(owner, tenant, 'wheel-class', 'class.avif', 'Hands shaping clay on the wheel')
    const studioImage = await seedMedia(owner, tenant, 'studio', 'venue.avif', 'The open-air studio')

    const experience = async (key: string, input: { name: string; description: string; location: { id: string }; start: string; capacity: number; amount: number; image: { id: string } }) => {
      const { product } = await tool<{ product: { id: string; slug: string; name: string; kind: string } }>('create_product', {
        kind: 'experience', name: input.name, description: input.description, active: true, idempotency_key: `seed-experience-${key}`,
        variants: [{ name: 'One guest', prices: [{ unit_amount: input.amount, currency: 'THB' }] }],
        booking: {
          location_id: input.location.id, duration_minutes: 120, default_capacity: input.capacity, confirmation_mode: 'instant',
          scheduling_mode: 'business', assigned_member_id: hostMemberId,
          weekly_slots: [0, 1, 2, 3, 4, 5, 6].map(weekday => ({ weekday, start_time: input.start })),
        },
      })
      await tool('set_media', { placement: { owner_type: 'product', owner_id: product.id, slot: 'image' }, asset_ids: [input.image.id] })
      await tool('set_media', { placement: { owner_type: 'product', owner_id: product.id, slot: 'gallery' }, asset_ids: [input.image.id, studioImage.id] })
      await tool('set_product_publication', { product_id: product.id, locations: [{ location_id: input.location.id, active: true, published: true }], published: true })
      return recordProduct(tenant, key, product)
    }
    await experience('wheel-class', {
      name: 'Wheel Throwing Class', location: aoNang, start: '11:00', capacity: 8, amount: 150000, image: classImage,
      description: [
        'Spend two unhurried hours at the wheel with a teacher beside you. You will centre the clay, open it and pull up the walls of your first bowl.',
        'Every guest has their own wheel, apron and tools. Pieces are trimmed and fired after the class and ready to collect a week later, or posted anywhere in Thailand.',
        'No experience is needed. Wear clothes that can meet a little clay, and bring a friend: the class is as much about the afternoon as the bowl.',
      ].join('\n\n'),
    })
    const { product: item } = await tool<{ product: { id: string; slug: string; name: string; kind: string } }>('create_product', {
      kind: 'item', name: 'Handmade Ceramic Bowl', description: 'Handmade bowls from our pottery studio, available in two sizes.', active: true,
      options: [{ name: 'Size', values: ['Standard', 'Large'] }], processing_days: 3,
      variants: [
        { name: 'Standard', option_values: ['Standard'], media_asset_id: classImage.id, prices: [{ unit_amount: 1800000, currency: 'THB' }] },
        { name: 'Large', option_values: ['Large'], media_asset_id: studioImage.id, prices: [{ unit_amount: 8000000, currency: 'THB' }] },
      ],
      idempotency_key: 'seed-ceramic-bowl',
    })
    await tool('set_media', { placement: { owner_type: 'product', owner_id: item.id, slot: 'image' }, asset_ids: [classImage.id] })
    await tool('set_media', { placement: { owner_type: 'product', owner_id: item.id, slot: 'gallery' }, asset_ids: [studioImage.id] })
    await tool('set_product_publication', { product_id: item.id, locations: [{ location_id: aoNang.id, active: true, published: true }], published: true })
    await tool('set_pickup', { location_id: aoNang.id, pickup_enabled: true })
    await tool('save_shipping_zone', {
      location_id: aoNang.id, name: 'Thailand', countries: ['TH'], rates: [{ name: 'Thailand Post', amount: 12000 }],
    })
    recordProduct(tenant, 'ceramic-bowl', item)
    return tenant
  } finally { await owner.dispose() }
}
