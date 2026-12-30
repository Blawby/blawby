import assert from 'node:assert/strict'
import { formQuestionsRevision } from '../../shared/form-questions.ts'
import test from 'node:test'
import { captureEvents } from './support/events.ts'
import { addHomePhotos } from './support/home-photos.ts'
import { Miniflare } from 'miniflare'
import { H3 } from 'nitro/h3'
import { hashPassword } from 'better-auth/crypto'
import { createAuth, type CloudflareEnv } from '../../server/utils/auth.ts'
import createHomeRoute from '../../server/api/dashboard/stay-homes/index.post.ts'
import listHomesRoute from '../../server/api/dashboard/stay-homes/index.get.ts'
import editHomeRoute from '../../server/api/dashboard/stay-homes/[product_id].patch.ts'
import guidedHomeRoute from '../../server/api/dashboard/stay-homes/setup.post.ts'
import removeGuidedHomeRoute from '../../server/api/dashboard/stay-homes/setup.delete.ts'
import calendarRoute from '../../server/api/dashboard/bookings/calendar.get.ts'
import { getLocation } from '../../server/utils/location-management.ts'
import { createProduct, getProduct } from '../../server/utils/product-management.ts'
import { cancelStay, createStay, publicStayCalendarRead, quoteStay, readStayHome } from '../../server/domain/stays.ts'
import { executeBatch } from '../../server/db/index.ts'
import { stayHomeAccessibilityDefinitions } from '../../shared/stay-accessibility.ts'
import { addLocalDays, localDateAt } from '../../utils/timezone.ts'
import { applySchema } from './support/schema.ts'
import { calendarSettingsLink } from '../../shared/calendar-settings.ts'
import catalogRoute from '../../server/api/dashboard/catalog.get.ts'
import { catalogScreenDocumentSchema, type CatalogScreenDocument } from '../../shared/catalog-screen.ts'
import { listingScreenEndpoint } from '../../shared/catalog-routes.ts'
import { catalogRequestBody } from '../../shared/catalog-form-request.ts'
import productPatchRoute from '../../server/api/editor/organizations/[organization_id]/products/[product_id].patch.ts'

// A home added by hand through the native app's route: its details are
// checked field by field, it becomes a new location and an unpublished stay,
// its key replays it, plan location billing applies, and only managers add one.
// Its details, time zone and who looks after it are then changed the same way.

const ORG = 'org'
const BASE = 'https://proof.example'
const PASSWORD = 'StayHomeProof123!'

const cabin = {
  idempotency_key: 'cabin', name: 'Cliff Cabin', timezone: 'America/Denver', address: '1 Cliff Rd', city: 'Moab', state: 'UT', country: 'US', zip_code: '84532',
  phone: '+14355550100', email: 'host@example.test', check_in_time: '15:00', check_out_time: '11:00', max_guests: 4, min_nights: 2, base_price_minor: 189_50, assigned_member_id: 'm-owner',
}

test('a home added by hand is a new location and an unpublished stay, checked, replayable, and billed once live', async () => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'stay-home-create-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export class Hub { fetch() { return new Response(null, { status: 204 }) } } export default { fetch() { return new Response("ok") } }' } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, ORGANIZATION_CACHE: { type: 'kv' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'stay-home-create-proof', exportName: 'Hub' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    await applySchema(db)
    await db.prepare(`INSERT INTO organization (id, name, slug, subdomain, settings_json, theme_id, default_currency, status, onboarding_status, url_structure, vertical, updated_at, timezone)
      VALUES (?, 'Org', 'org', 'org', '{}', 'tenant-theme-v1', 'USD', 'active', 'active', 'flat', 'lodging', '2026-10-15T00:00:00.000Z', 'America/Denver')`).bind(ORG).run()
    for (const [id, role] of [['owner', 'owner'], ['helper', 'member']] as const) {
      await db.prepare('INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, 0, 0)').bind(id, id, `${id}@proof.example`).run()
      await db.prepare('INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, 0)').bind(`m-${id}`, ORG, id, role).run()
      await db.prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (?, ?, 'credential', ?, ?, 0, 0)").bind(`a-${id}`, id, id, await hashPassword(PASSWORD)).run()
    }
    const env = {
      ...await runtime.getBindings<CloudflareEnv>(), DB: db, EVENTS: captureEvents().binding, BETTER_AUTH_SECRET: 'stay-home-proof-secret-long-enough-for-auth', BETTER_AUTH_URL: BASE, NUXT_PUBLIC_PLATFORM_DOMAIN: BASE, NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN: BASE,
      PREVIEW_SECRET: 'stay-home-proof-preview-secret-for-title-document', STRIPE_SECRET_KEY: 'sk_test_stay_home_no_provider_requests', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only',
    } as CloudflareEnv
    const cookieFor = async (id: string) => {
      const login = await createAuth(env).api.signInEmail({ body: { email: `${id}@proof.example`, password: PASSWORD }, asResponse: true })
      assert.equal(login.status, 200)
      return login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    }
    const app = new H3()
    app.post('/api/dashboard/stay-homes', createHomeRoute)
    app.get('/api/dashboard/catalog', catalogRoute)
    app.get('/api/dashboard/stay-homes', listHomesRoute)
    app.post('/api/dashboard/stay-homes/setup', guidedHomeRoute)
    app.delete('/api/dashboard/stay-homes/setup', removeGuidedHomeRoute)
    app.patch('/api/dashboard/stay-homes/:product_id', editHomeRoute)
    app.patch('/api/editor/organizations/:organization_id/products/:product_id', productPatchRoute)
    app.get('/api/dashboard/bookings/calendar', calendarRoute)
    const call = async (cookie: string, method: 'GET' | 'POST' | 'PATCH', body?: Record<string, unknown>, productId?: string) => {
      const response = await app.request(Object.assign(new Request(`${BASE}/api/dashboard/stay-homes${productId ? `/${productId}` : ''}?org=org`, {
        method, headers: { cookie, 'content-type': 'application/json', origin: BASE }, ...(body ? { body: JSON.stringify(body) } : {}),
      }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      return { status: response.status, body: await response.json() as Record<string, unknown> }
    }
    const refusal = (result: { status: number; body: Record<string, unknown> }) => ({ status: result.status, ...(result.body.data as Record<string, unknown>) })
    const count = async (table: string) => await db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE organization_id = ?`).bind(ORG).first('n')
    const owner = await cookieFor('owner')

    assert.deepEqual(await call('', 'GET'), {
      status: 401,
      body: { status: 401, message: 'Authentication required', data: { code: 'UNAUTHORIZED', field: 'session' } },
    })

    // Each problem names its field, and nothing is written.
    assert.deepEqual(refusal(await call(owner, 'POST', { ...cabin, city: ' ' })), { status: 422, code: 'MISSING_DETAIL', field: 'city' })
    assert.deepEqual([await count('business_locations'), await count('products')], [0, 0])
    // A business whose vertical has no homes is refused before the home's location is written.
    await db.prepare("UPDATE organization SET vertical = 'restaurant' WHERE id = ?").bind(ORG).run()
    assert.deepEqual(refusal(await call(owner, 'POST', cabin)), { status: 400, code: 'PRODUCT_KIND_OUTSIDE_VERTICAL', field: 'kind', kinds: ['dish', 'table', 'experience', 'item'] })
    assert.deepEqual([await count('business_locations'), await count('products')], [0, 0])
    await db.prepare("UPDATE organization SET vertical = 'lodging' WHERE id = ?").bind(ORG).run()

    // The first home starts from the location the business already has: its street and unit apart in the web form, as one text for the released apps.
    const started = { regionCode: 'US', addressLines: ['1 Road', 'Unit 2'], sublocality: 'Old Town', locality: 'Moab', administrativeArea: 'UT', postalCode: '84532' }
    await db.prepare("INSERT INTO business_locations (id, organization_id, slug, title, timezone, address) VALUES ('main', ?, 'main', 'Main', ?, ?)").bind(ORG, cabin.timezone, JSON.stringify(started)).run()
    assert.partialDeepStrictEqual((await call(owner, 'POST', {}, 'setup')).body.defaults, { address: '1 Road, Unit 2', city: 'Moab', location_id: 'main' })
    const guide = await app.request(Object.assign(new Request(`${BASE}/api/dashboard/catalog?org=org&view=stay_setup&document=true`, { headers: { cookie: owner, origin: BASE } }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    const guideBody = await guide.json()
    assert.equal(guide.status, 200, JSON.stringify(guideBody))
    const guideFields = catalogScreenDocumentSchema.parse(guideBody).fields
    assert.deepEqual(['address', 'address_line_2', 'sublocality'].map(name => guideFields.find(field => field.key === `answers.${name}`)?.value), ['1 Road', 'Unit 2', 'Old Town'])
    await db.prepare("DELETE FROM business_locations WHERE id = 'main'").run()

    // A member who looks after homes does not add them.
    assert.deepEqual(refusal(await call(await cookieFor('helper'), 'POST', cabin)), { status: 403, code: 'STAY_ROLE_REQUIRED' })

    const unspecifiedPropertyDetails = { listing_type: null, total_floors: null, listing_floor: null, year_built: null, property_size: null, property_size_unit: null }
    const home = { unit_id: null,
      name: 'Cliff Cabin', internal_name: 'Cliff Cabin', timezone: 'America/Denver', currency: 'USD', base_price_minor: 189_50, base_price_tax_behavior: 'unspecified', check_in_time: '15:00', check_in_end_time: null, check_out_time: '11:00', max_guests: 4, min_nights: 2, confirmation_mode: 'instant', calendar_rules: { max_days_notice: -1 }, check_in_instructions: null, assigned_member_id: 'm-owner', assigned_member_name: 'owner', channel: null, photos: [], photo_rooms: [], stay_map_sharing: 'general',
      accessibility: Object.keys(stayHomeAccessibilityDefinitions()).map(feature => ({ feature, available: null, photo_ids: [] })),
      address: { address: '1 Cliff Rd', city: 'Moab', state: 'UT', country: 'US', zip_code: '84532' }, latitude: null, longitude: null,
      questions: [], questions_revision: formQuestionsRevision([]), host_profile_published: false,
      restricted_checkin_weekdays: [], restricted_checkout_weekdays: [],
      description: '', published: false, live: false, listing_status: { status: 'unlisted', tone: 'error', channels: [{ channel: 'website', status: 'unlisted' }] }, airbnb_listings: [], airbnb_listing_id: null, airbnb_editor_url: null, property_type_group: null, property_type: null, ...unspecifiedPropertyDetails, bedrooms: null, beds: null, bathrooms: null, amenities: [], amenity_answers: [], smoke_detector_details: null, carbon_monoxide_detector_details: null, cancellation_policy: 'flexible', long_term_cancellation_policy: 'firm', non_refundable_option: false, check_in_method: null, wifi_network: null, wifi_password: null, directions: null, house_manual: null, checkout_instructions: [], turnover_checklist_items: 0,
    }
    const keyedCabin = { ...cabin, idempotency_key: 'a'.repeat(200) }
    const created = await call(owner, 'POST', keyedCabin)
    assert.equal(created.status, 201)
    const made = created.body.home as { product_id: string; location_id: string }
    // The home's one variant, its nightly offer, as the catalog reads it.
    const catalogHome = await getProduct(db, ORG, made.product_id)
    assert.equal(catalogHome.variants.length, 1)
    assert.deepEqual(created.body, { home: { product_id: made.product_id, variant_id: catalogHome.variants[0]!.id, updated_at: catalogHome.updated_at, location_id: made.location_id, ...home, listing_status: { status: 'unlisted', tone: 'error', channels: [{ channel: 'website', status: 'unlisted' }] } } })
    // The same key returns the same home; nothing new is made.
    assert.deepEqual(await call(owner, 'POST', keyedCabin), created)
    assert.deepEqual(await call(owner, 'POST', { ...keyedCabin, idempotency_key: ` ${keyedCabin.idempotency_key} ` }), created)
    assert.deepEqual([await count('business_locations'), await count('products')], [1, 1])
    // Authored policy codes still use the published vocabulary; unknown provider terms arrive as null.
    for (const field of ['cancellation_policy', 'long_term_cancellation_policy'] as const) {
      const refused = await call(owner, 'POST', { ...cabin, name: 'Invalid policy', [field]: 'not-a-policy' })
      assert.deepEqual([refused.status, (refused.body.data as { code?: string; field?: string } | undefined)], [422, { code: 'INVALID_DETAIL', field }])
    }
    assert.deepEqual([await count('business_locations'), await count('products')], [1, 1])

    // Read back through other paths: the homes list, the location and the stay's publication.
    assert.deepEqual((await call(owner, 'GET')).body.homes, [created.body.home])
    assert.partialDeepStrictEqual((await getProduct(db, ORG, made.product_id)).stay, unspecifiedPropertyDetails)
    assert.deepEqual(await db.prepare('SELECT listing_type, total_floors, listing_floor, year_built, property_size, property_size_unit FROM product_stay_configs WHERE product_id = ?').bind(made.product_id).first(), unspecifiedPropertyDetails)
    await assert.rejects(readStayHome(db, { organizationId: ORG, actorId: 'owner', manage: true }, ''), {
      status: 404, data: { code: 'PRODUCT_NOT_FOUND' },
    })
    const location = (await getLocation(db, ORG, made.location_id))!
    assert.deepEqual({ title: location.title, timezone: location.timezone, phone: location.phone, email: location.email, address: location.address }, {
      title: 'Cliff Cabin', timezone: 'America/Denver', phone: '+14355550100', email: 'host@example.test',
      address: { regionCode: 'US', addressLines: ['1 Cliff Rd'], locality: 'Moab', administrativeArea: 'UT', postalCode: '84532' },
    })
    // On the site unpublished, like a product added in the editor: it can carry photos and a page before it is published.
    assert.deepEqual(await db.prepare('SELECT published FROM product_publications WHERE product_id = ?').bind(made.product_id).all().then(result => result.results), [{ published: 0 }])

    // Without a price the home has no base price.
    const second = await call(owner, 'POST', { ...cabin, idempotency_key: 'loft', name: 'River Loft', base_price_minor: undefined, state: undefined, zip_code: undefined })
    assert.equal(second.status, 201)
    assert.equal((second.body.home as { base_price_minor: number | null }).base_price_minor, null)
    assert.deepEqual([await count('business_locations'), await count('products')], [2, 2])

    // Editing: each problem names its field and changes nothing.
    const edit = (cookie: string, body: Record<string, unknown>) => call(cookie, 'PATCH', body, made.product_id)
    assert.deepEqual(refusal(await edit(owner, { address: '2 Other Rd' })), { status: 422, code: 'INVALID_DETAIL', field: 'address' })
    assert.deepEqual(refusal(await edit(await cookieFor('helper'), { name: 'Mine' })), { status: 403, code: 'STAY_ROLE_REQUIRED' })
    assert.deepEqual((await call(owner, 'GET')).body.homes, [created.body.home, second.body.home])

    const edited = await edit(owner, {
      name: 'Cliff Cabin North', timezone: 'America/Los_Angeles', check_in_time: '16:00', check_in_end_time: '21:00', check_out_time: '10:00',
      max_guests: 6, min_nights: 3, base_price_minor: 210_00, assigned_member_id: 'm-helper',
    })
    assert.equal(edited.status, 200)
    const changed = { unit_id: null,
      product_id: made.product_id, variant_id: catalogHome.variants[0]!.id, updated_at: (await getProduct(db, ORG, made.product_id)).updated_at, location_id: made.location_id, name: 'Cliff Cabin North', internal_name: 'Cliff Cabin', timezone: 'America/Los_Angeles', currency: 'USD', base_price_minor: 210_00, base_price_tax_behavior: 'unspecified',
      check_in_time: '16:00', check_in_end_time: '21:00', check_out_time: '10:00', max_guests: 6, min_nights: 3, confirmation_mode: home.confirmation_mode, calendar_rules: { max_days_notice: -1 }, check_in_instructions: null, assigned_member_id: 'm-helper', assigned_member_name: 'helper', channel: null, photos: [], photo_rooms: [], stay_map_sharing: 'general',
      accessibility: home.accessibility, questions: home.questions, questions_revision: home.questions_revision, host_profile_published: false,
      restricted_checkin_weekdays: home.restricted_checkin_weekdays, restricted_checkout_weekdays: home.restricted_checkout_weekdays,
      address: home.address, latitude: null, longitude: null, description: '', published: false, live: false, listing_status: { status: 'unlisted', tone: 'error', channels: [{ channel: 'website', status: 'unlisted' }] }, airbnb_listings: [], airbnb_listing_id: null, airbnb_editor_url: null, property_type_group: null, property_type: null, ...unspecifiedPropertyDetails, bedrooms: null, beds: null, bathrooms: null, amenities: [], amenity_answers: [], smoke_detector_details: null, carbon_monoxide_detector_details: null, cancellation_policy: 'flexible', long_term_cancellation_policy: 'firm', non_refundable_option: false, check_in_method: null, wifi_network: null, wifi_password: null, directions: null, house_manual: null, checkout_instructions: [], turnover_checklist_items: 0,
    }
    assert.deepEqual(edited.body, { home: changed, channel_push: null, airbnb_unsynced: [] })
    // Read back through other paths: the homes list, the location, and the member now assigned seeing it.
    assert.deepEqual(((await call(owner, 'GET')).body.homes as Array<{ product_id: string }>).find(home => home.product_id === made.product_id), changed)
    assert.equal((await getLocation(db, ORG, made.location_id))!.timezone, 'America/Los_Angeles')
    assert.deepEqual(((await call(await cookieFor('helper'), 'GET')).body.homes as Array<{ product_id: string }>).map(home => home.product_id), [made.product_id])
    // The price is the one it had, changed in place; null removes it. Fields left out keep their value.
    assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM prices WHERE organization_id = ?').bind(ORG).first('n'), 1)
    // A home is always looked after by someone: clearing who looks after it is refused.
    assert.deepEqual(refusal(await edit(owner, { assigned_member_id: null })), { status: 422, code: 'ASSIGNEE_REQUIRED', field: 'assigned_member_id' })
    const unpriced = await edit(owner, { base_price_minor: null })
    assert.deepEqual(unpriced.body, { home: { ...changed, updated_at: (await getProduct(db, ORG, made.product_id)).updated_at, base_price_minor: null, base_price_tax_behavior: null }, channel_push: null, airbnb_unsynced: [] })

    const propertyDetails = { listing_type: 'private_room', total_floors: 3, listing_floor: 2, year_built: 1999, property_size: 72.25, property_size_unit: 'square_meters' }
    const described = await edit(owner, {
      description: '  A cabin above the canyon.  ', property_type_group: 'houses', property_type: 'cabin', ...propertyDetails, bedrooms: 2, beds: 3, bathrooms: 1.5, amenities: ['wireless_internet', 'ac', 'kitchen'],
      cancellation_policy: 'firm', long_term_cancellation_policy: 'strict', check_in_method: 'keypad', check_in_instructions: 'Code is on the booking.',
      wifi_network: 'Cliff', wifi_password: ' pass word ', directions: 'Second gravel road on the left.', house_manual: 'Heater is in the hall.',
      checkout_instructions: [{ task: 'lock_up', details: null }, { task: 'additional', details: 'Leave keys on the table.' }],
      address: { address: '3 Rim Rd', city: 'Moab', state: 'UT', country: 'US', zip_code: '84532' }, latitude: 38.57, longitude: -109.55,
    })
    const listed = {
      ...changed, updated_at: (await getProduct(db, ORG, made.product_id)).updated_at, base_price_minor: null, base_price_tax_behavior: null,
      description: 'A cabin above the canyon.', property_type_group: 'houses', property_type: 'cabin', ...propertyDetails, bedrooms: 2, beds: 3, bathrooms: 1.5,
      // Amenities read in catalog order, whatever order they were sent in.
      amenities: ['ac', 'kitchen', 'wireless_internet'], amenity_answers: [{ code: 'ac', available: true }, { code: 'kitchen', available: true }, { code: 'wireless_internet', available: true }], cancellation_policy: 'firm', long_term_cancellation_policy: 'strict',
      check_in_method: 'keypad', check_in_instructions: 'Code is on the booking.', wifi_network: 'Cliff', wifi_password: ' pass word ',
      directions: 'Second gravel road on the left.', house_manual: 'Heater is in the hall.',
      checkout_instructions: [{ task: 'lock_up', details: null }, { task: 'additional', details: 'Leave keys on the table.' }],
      address: { address: '3 Rim Rd', city: 'Moab', state: 'UT', country: 'US', zip_code: '84532' }, latitude: 38.57, longitude: -109.55,
    }
    assert.equal(described.status, 200)
    assert.deepEqual(described.body, { home: listed, channel_push: null, airbnb_unsynced: [] })
    assert.deepEqual(((await call(owner, 'GET')).body.homes as Array<{ product_id: string }>).find(home => home.product_id === made.product_id), listed)
    // The location holds the address and the pin; the product holds what the home is; private arrival columns stay out of the product.
    const moved = (await getLocation(db, ORG, made.location_id))!
    assert.deepEqual(await db.prepare('SELECT latitude, longitude FROM business_locations WHERE id = ?').bind(made.location_id).first(), { latitude: 38.57, longitude: -109.55 })
    assert.deepEqual(moved.address, { regionCode: 'US', addressLines: ['3 Rim Rd'], locality: 'Moab', administrativeArea: 'UT', postalCode: '84532' })
    const product = await getProduct(db, ORG, made.product_id)
    assert.equal(product.description, 'A cabin above the canyon.')
    assert.partialDeepStrictEqual(product.stay, propertyDetails)
    assert.deepEqual(await db.prepare('SELECT listing_type, total_floors, listing_floor, year_built, property_size, property_size_unit FROM product_stay_configs WHERE product_id = ?').bind(made.product_id).first(), propertyDetails)
    assert.deepEqual(Object.keys(product.stay!).filter(key => ['wifi_network', 'wifi_password', 'house_manual', 'directions', 'check_in_method', 'checkout_instructions', 'check_in_instructions'].includes(key)), [])
    const resized = await edit(owner, { property_size: 80.5 })
    assert.equal(resized.status, 200)
    assert.deepEqual(resized.body, { home: { ...listed, updated_at: (await getProduct(db, ORG, made.product_id)).updated_at, property_size: 80.5 }, channel_push: null, airbnb_unsynced: [] })
    assert.partialDeepStrictEqual((await getProduct(db, ORG, made.product_id)).stay, { ...propertyDetails, property_size: 80.5 })
    const changedUnit = await edit(owner, { property_size_unit: 'square_feet' })
    assert.equal(changedUnit.status, 200)
    assert.deepEqual(changedUnit.body, { home: { ...listed, updated_at: (await getProduct(db, ORG, made.product_id)).updated_at, property_size: 80.5, property_size_unit: 'square_feet' }, channel_push: null, airbnb_unsynced: [] })
    assert.partialDeepStrictEqual((await getProduct(db, ORG, made.product_id)).stay, { ...propertyDetails, property_size: 80.5, property_size_unit: 'square_feet' })
    const partialProperties = { ...propertyDetails, total_floors: null, listing_floor: 4, property_size: 80.5, property_size_unit: 'square_feet' }
    const unknownTotal = await edit(owner, { total_floors: null, listing_floor: 4 })
    assert.equal(unknownTotal.status, 200)
    assert.deepEqual(unknownTotal.body, { home: { ...listed, updated_at: (await getProduct(db, ORG, made.product_id)).updated_at, ...partialProperties }, channel_push: null, airbnb_unsynced: [] })
    assert.deepEqual(((await call(owner, 'GET')).body.homes as Array<{ product_id: string }>).find(home => home.product_id === made.product_id), unknownTotal.body.home)
    assert.partialDeepStrictEqual((await getProduct(db, ORG, made.product_id)).stay, partialProperties)
    assert.deepEqual(await db.prepare('SELECT listing_type, total_floors, listing_floor, year_built, property_size, property_size_unit FROM product_stay_configs WHERE product_id = ?').bind(made.product_id).first(), partialProperties)
    // Clearing: null removes a value, an empty list offers nothing.
    const cleared = await edit(owner, { ...unspecifiedPropertyDetails, wifi_password: null, amenities: [], bedrooms: null, checkout_instructions: [] })
    assert.equal(cleared.status, 200)
    assert.deepEqual(cleared.body, { home: { ...listed, updated_at: (await getProduct(db, ORG, made.product_id)).updated_at, ...unspecifiedPropertyDetails, wifi_password: null, amenities: [], amenity_answers: [], bedrooms: null, checkout_instructions: [] }, channel_push: null, airbnb_unsynced: [] })
    assert.deepEqual(((await call(owner, 'GET')).body.homes as Array<{ product_id: string }>).find(home => home.product_id === made.product_id), cleared.body.home)
    assert.deepEqual(await db.prepare('SELECT wifi_password, amenities, bedrooms, checkout_instructions FROM product_stay_configs WHERE product_id = ?').bind(made.product_id).first(),
      { wifi_password: null, amenities: '[]', bedrooms: null, checkout_instructions: '[]' })
    assert.partialDeepStrictEqual((await getProduct(db, ORG, made.product_id)).stay, unspecifiedPropertyDetails)
    assert.deepEqual(await db.prepare('SELECT listing_type, total_floors, listing_floor, year_built, property_size, property_size_unit FROM product_stay_configs WHERE product_id = ?').bind(made.product_id).first(), unspecifiedPropertyDetails)
    // The native adapter writes the same answers and Product.details text as
    // the CMS. Read the result independently through Product and SQL.
    const alarmsSaved = await edit(owner, { amenity_answers: [{ code: 'smoke_detector', available: true }, { code: 'carbon_monoxide_detector', available: false }], smoke_detector_details: 'Outside both bedrooms.' })
    assert.equal(alarmsSaved.status, 200)
    const alarmAnswers = [{ code: 'carbon_monoxide_detector', available: false }, { code: 'smoke_detector', available: true }]
    const alarmProduct = await getProduct(db, ORG, made.product_id)
    assert.deepEqual(alarmProduct.stay!.amenity_answers, alarmAnswers)
    assert.deepEqual(alarmProduct.stay!.amenities, ['smoke_detector'])
    assert.equal(alarmProduct.details.smoke_detector_details, 'Outside both bedrooms.')
    assert.deepEqual(JSON.parse((await db.prepare('SELECT amenities FROM product_stay_configs WHERE product_id = ?').bind(made.product_id).first<string>('amenities'))!), alarmAnswers)
    assert.equal((alarmsSaved.body.home as { smoke_detector_details: string }).smoke_detector_details, 'Outside both bedrooms.')
    assert.equal((await edit(owner, { amenities: ['smoke_detector'] })).status, 200)
    assert.deepEqual((await getProduct(db, ORG, made.product_id)).stay!.amenity_answers, alarmAnswers)
    assert.deepEqual(refusal(await edit(owner, { amenities: null })), { status: 400, code: 'INVALID_STAY_FIELD', field: 'stay.amenities' })
    assert.equal((await edit(owner, { amenity_answers: [{ code: 'smoke_detector', available: null }] })).status, 200)
    const unknownSmoke = await getProduct(db, ORG, made.product_id)
    assert.deepEqual(unknownSmoke.stay!.amenity_answers, [{ code: 'carbon_monoxide_detector', available: false }])
    assert.equal(unknownSmoke.details.smoke_detector_details, undefined)
    assert.equal((await readStayHome(db, { organizationId: ORG, actorId: 'owner', manage: true }, made.product_id)).smoke_detector_details, null)
    // Listing the home is its product's publication, refused until it can take bookings.
    assert.deepEqual(refusal(await edit(owner, { published: 'yes' })), { status: 422, code: 'INVALID_DETAIL', field: 'published' })
    assert.deepEqual(refusal(await edit(owner, { published: true, description: 'Half saved?' })), { status: 422, code: 'INVALID_DETAIL', field: 'published' })
    assert.equal((await getProduct(db, ORG, made.product_id)).description, 'A cabin above the canyon.')
    assert.equal((await edit(owner, { published: true })).status, 409)
    assert.equal(((await call(owner, 'GET')).body.homes as Array<{ product_id: string; published: boolean }>).find(home => home.product_id === made.product_id)!.published, false)
    // Priced, it is listed though the business has no online payments: guests send an enquiry until it does.
    assert.equal((await edit(owner, { base_price_minor: 210_00 })).status, 200)
    // Guests see who hosts it: a home is listed only with a host whose profile is published.
    assert.deepEqual(refusal(await edit(owner, { published: true })), { status: 409, code: 'HOST_REQUIRED', field: 'host' })
    await db.prepare(`INSERT INTO member_scheduling (member_id, organization_id, timezone, weekly_json, time_off_json, public_name, public_bio, public_approved, updated_at, updated_by)
      VALUES ('m-helper', ?, 'America/Denver', '[]', '[]', 'Helper Host', NULL, 1, '2026-10-15T00:00:00.000Z', 'owner')`).bind(ORG).run()
    assert.equal((await edit(owner, { assigned_member_id: 'm-helper' })).status, 200)
    // Airbnb lists no home with fewer than five photos, and neither does Blawby, whichever surface asks.
    assert.deepEqual(refusal(await edit(owner, { published: true })), { status: 409, code: 'STAY_PHOTOS_REQUIRED', field: 'photos', minimum: 5, photos: 0 })
    await addHomePhotos(db, ORG, made.product_id)
    assert.equal((await edit(owner, { published: true })).status, 200)
    assert.equal(((await call(owner, 'GET')).body.homes as Array<{ product_id: string; published: boolean }>).find(home => home.product_id === made.product_id)!.published, true)
    assert.deepEqual(await db.prepare('SELECT published FROM product_publications WHERE product_id = ?').bind(made.product_id).all().then(result => result.results), [{ published: 1 }])

    // The first calendar page opens today. The final page includes the last
    // checkout date, with prices for the three nights a guest can occupy.
    const publishedHome = await readStayHome(db, { organizationId: ORG, actorId: 'owner', manage: true }, made.product_id)
    const firstDate = localDateAt(new Date(), publishedHome.timezone)
    const lastDate = addLocalDays(firstDate, 500)
    const calendar = async (from: string, to: string) => {
      const read = publicStayCalendarRead(ORG, { query: '?', params: [made.product_id] }, { from, to }, new Date())
      return read.calendar(await executeBatch(db, read.queries))
    }
    const firstPage = await calendar(firstDate, addLocalDays(firstDate, 31))
    assert.deepEqual(firstPage.nights.map(night => night.date), Array.from({ length: 32 }, (_, day) => addLocalDays(firstDate, day)))
    const lastArrival = addLocalDays(lastDate, -3)
    const beyondHorizon = addLocalDays(lastDate, 1)
    const lastPage = await calendar(lastArrival, beyondHorizon)
    assert.deepEqual(lastPage.nights, [0, 1, 2, 3].map(day => ({
      date: addLocalDays(lastArrival, day), available: day < 3, price_minor: 210_00, min_stay_arrival: 3,
      max_stay: null, closed_to_arrival: false, closed_to_departure: false,
    })))
    const lastQuote = await quoteStay(db, ORG, publishedHome, { check_in_date: lastArrival, check_out_date: lastDate, adults: 1 })
    assert.deepEqual({ check_in_date: lastQuote.check_in_date, check_out_date: lastQuote.check_out_date, nights: lastQuote.nights, total_minor: lastQuote.total_minor }, { check_in_date: lastArrival, check_out_date: lastDate, nights: 3, total_minor: 630_00 })
    await assert.rejects(quoteStay(db, ORG, publishedHome, { check_in_date: lastArrival, check_out_date: beyondHorizon, adults: 1 }), { status: 422, data: { code: 'STAY_TOO_FAR_AHEAD', field: 'check_out_date' } })

    // The check-in window's end: leaving the key out keeps it; null makes it flexible again, read back through the product.
    assert.equal(((await edit(owner, { max_guests: 6 })).body.home as { check_in_end_time: string | null }).check_in_end_time, '21:00')
    assert.equal(((await edit(owner, { check_in_end_time: null })).body.home as { check_in_end_time: string | null }).check_in_end_time, null)
    assert.equal((await getProduct(db, ORG, made.product_id)).stay!.check_in_end_time, null)
    // An explicit absence stays unknown across the HTTP create and the independent Product reader.
    const unknown = await call(owner, 'POST', { ...cabin, idempotency_key: 'unknown-clocks-and-policies', name: 'Unspecified arrival',
      check_in_time: null, check_out_time: null, cancellation_policy: null, long_term_cancellation_policy: null })
    assert.equal(unknown.status, 201)
    const unknownId = (unknown.body.home as { product_id: string }).product_id
    assert.partialDeepStrictEqual((await getProduct(db, ORG, unknownId)).stay, {
      check_in_time: null, check_out_time: null, cancellation_policy: null, long_term_cancellation_policy: null,
    })

    // Exhaust the existing location allocator for this title. The refusal
    // leaves the guide editable and does not create a home or a location.
    await db.batch(['full-slug', ...Array.from({ length: 9 }, (_, index) => `full-slug-${index + 2}`)].map(slug =>
      db.prepare('INSERT INTO business_locations (id, organization_id, slug, title, timezone) VALUES (?, ?, ?, ?, ?)')
        .bind(slug, ORG, slug, slug, cabin.timezone)))
    const guided = (body: Record<string, unknown>) => call(owner, 'POST', body, 'setup')
    const { address, city, state, country, zip_code, timezone, max_guests, min_nights } = cabin
    const answers = { address, address_line_2: 'Unit 4', sublocality: 'Rim Village', city, state, country, zip_code, timezone, max_guests, min_nights, name: 'Full slug', confirmation_mode: 'review',
      property_type: 'house', listing_type: 'entire_place', stay_map_sharing: 'general', bedrooms: 1, beds: 1, bathrooms: 1, base_price: '120' }
    const key = 'guided-slug-retry'
    // Airbnb publishes no listing with fewer than five photos, so the final submit carries five from the library.
    const photo_ids = ['guided-1', 'guided-2', 'guided-3', 'guided-4', 'guided-5']
    await db.batch(photo_ids.map(id => db.prepare("INSERT INTO media_assets (id, organization_id, kind, provider, source, public_url, mime_type, status) VALUES (?, ?, 'image', 'cloudflare_r2', 'uploaded', ?, 'image/jpeg', 'active')").bind(id, ORG, `https://media.example.test/${id}.jpg`)))
    await db.prepare("UPDATE organization SET subdomain = 'demo' WHERE id = ?").bind(ORG).run()
    assert.partialDeepStrictEqual((await guided({})).body.defaults, { confirmation_mode: 'instant' })
    assert.deepEqual(await guided({ step: 'booking', answers }), { status: 200, body: { next: 'pricing' } })
    assert.equal((await guided({ step: 'pricing', answers })).status, 200)
    assert.equal((await guided({ action: 'exit', step: 'disclosures', answers, idempotency_key: key })).status, 200)
    const initial = (await guided({})).body.draft as { revision: string }
    const beforeRefusal = [await count('business_locations'), await count('products')]
    const fewer = await guided({ step: 'disclosures', answers: { ...answers, photo_ids: photo_ids.slice(0, 4) }, idempotency_key: key, revision: initial.revision })
    assert.deepEqual(refusal(fewer), { status: 422, code: 'VALIDATION_ERROR', field: 'photo_ids' })
    assert.equal(fewer.body.message, 'You’ll need 5 photos to continue. You can add more or change them later.')
    const rejected = await guided({ step: 'disclosures', answers: { ...answers, photo_ids }, idempotency_key: key, revision: initial.revision })
    assert.deepEqual(refusal(rejected), { status: 409, error: 'Unable to allocate a unique location slug after 10 attempts.', code: 'LOCATION_SLUG_CONFLICT', field: 'slug' })
    assert.deepEqual([await count('business_locations'), await count('products')], beforeRefusal)
    const reopened = await guided({})
    assert.partialDeepStrictEqual(reopened.body.draft, { revision: initial.revision, answers })
    assert.equal(Object.hasOwn(reopened.body.draft as object, 'finishing'), false)
    const saved = await guided({ step: 'disclosures', answers: { ...answers, name: 'New cabin', photo_ids }, idempotency_key: key, revision: initial.revision })
    assert.equal(saved.status, 201, JSON.stringify(saved.body))
    const newHome = await getProduct(db, ORG, (saved.body.home as { product_id: string }).product_id)
    assert.equal(newHome.name, 'New cabin')
    assert.equal(newHome.stay?.confirmation_mode, 'review')
    assert.deepEqual(JSON.parse((await db.prepare('SELECT l.address FROM business_locations l JOIN product_stay_configs c ON c.location_id = l.id WHERE c.product_id = ?').bind(newHome.id).first<{ address: string }>())!.address),
      { regionCode: 'US', addressLines: ['1 Cliff Rd', 'Unit 4'], sublocality: 'Rim Village', locality: 'Moab', administrativeArea: 'UT', postalCode: '84532' })
    // Read back through the placements the home's pages draw (the cover, then the gallery), not the setup's own response.
    assert.deepEqual((await db.prepare("SELECT asset_id FROM media_placements WHERE owner_type = 'product' AND owner_id = ? AND slot IN ('image', 'gallery') AND status = 'active' ORDER BY slot = 'image' DESC, sort_order").bind(newHome.id).all<{ asset_id: string }>()).results.map(row => row.asset_id), photo_ids)
    assert.equal((await guided({})).body.draft, null)
    await db.prepare("UPDATE organization SET subdomain = 'org' WHERE id = ?").bind(ORG).run()

    // The same address keeps the starting location, sent apart by the web form or as one text by a released app; another unit is another place.
    await db.prepare("INSERT INTO business_locations (id, organization_id, slug, title, timezone, address) VALUES ('main', ?, 'main', 'Main', ?, ?)").bind(ORG, cabin.timezone, JSON.stringify(started)).run()
    const { address_line_2: _unit, sublocality: _area, ...plain } = answers
    const placed = async (name: string, sent: Record<string, unknown>) => {
      const result = await guided({ step: 'disclosures', answers: { ...plain, ...sent, name, location_id: 'main', photo_ids }, idempotency_key: name })
      assert.equal(result.status, 201, JSON.stringify(result.body))
      return (await db.prepare('SELECT l.id, l.address FROM business_locations l JOIN product_stay_configs c ON c.location_id = l.id WHERE c.product_id = ?')
        .bind((result.body.home as { product_id: string }).product_id).first<{ id: string; address: string }>())!
    }
    assert.equal((await placed('Web unit', { address: '1 Road', address_line_2: 'Unit 2', sublocality: 'Old Town' })).id, 'main')
    assert.equal((await placed('App unit', { address: '1 Road, Unit 2' })).id, 'main')
    const other = await placed('Other unit', { address: '1 Road', address_line_2: 'Unit 3', sublocality: 'Old Town' })
    assert.notEqual(other.id, 'main')
    assert.deepEqual((JSON.parse(other.address) as { addressLines: string[] }).addressLines, ['1 Road', 'Unit 3'])

    // Remove listing deletes an unfinished home: its setup wrote one draft row, none is left, and the guide opens empty.
    assert.equal((await guided({ action: 'exit', step: 'title', answers, idempotency_key: 'guided-remove' })).status, 200)
    assert.equal(await count('stay_home_setup_drafts'), 1)
    const removeDraft = (cookie = owner, { path, method } = { path: '/api/dashboard/stay-homes/setup?org=org', method: 'DELETE' }) => app.request(Object.assign(new Request(BASE + path, { method, headers: { cookie, origin: BASE } }),
      { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.equal((await removeDraft()).status, 200)
    assert.equal(await count('stay_home_setup_drafts'), 0)
    await db.prepare("UPDATE member SET role = 'property_manager' WHERE id = 'm-helper'").run()
    const manager = await cookieFor('helper')
    const stayChoices = await call(manager, 'GET')
    assert.equal(stayChoices.status, 200)
    assert.equal(stayChoices.body.manage, true)
    const draft = await call(manager, 'POST', { action: 'exit', step: 'title', answers, idempotency_key: 'manager-draft' }, 'setup')
    assert.deepEqual(refusal(draft), { status: 403, code: 'STAY_ROLE_REQUIRED' })
    assert.equal(await count('stay_home_setup_drafts'), 0)
    assert.equal((await guided({})).body.draft, null)
    assert.equal((await removeDraft()).status, 409)

    // The same seat can discard a draft it saved before losing provisioning permission.
    const tour = await createProduct(db, { env, organizationId: ORG, actor: { actorId: 'owner' }, product: { kind: 'experience', name: 'Canyon tour' } })
    await db.prepare("UPDATE member SET role = 'admin' WHERE id = 'm-helper'").run()
    assert.equal((await call(manager, 'POST', { action: 'exit', step: 'title', answers, idempotency_key: 'manager-draft' }, 'setup')).status, 200)
    await db.prepare("UPDATE member SET role = 'property_manager' WHERE id = 'm-helper'").run()
    assert.equal((await removeDraft()).status, 409)
    const managerCatalog = async (kind: 'stay' | 'all' = 'stay') => {
      const query = new URLSearchParams({ org: 'org', document: 'true' })
      if (kind === 'stay') query.set('kind', kind)
      const response = await app.request(Object.assign(new Request(`${BASE}/api/dashboard/catalog?${query}`, { headers: { cookie: manager, origin: BASE } }),
        { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(response.status, 200)
      return catalogScreenDocumentSchema.parse(await response.json())
    }
    const catalog = await managerCatalog()
    const ownDraft = catalog.intro?.rows.find(row => row.id === 'add-home')
    assert.equal(ownDraft?.label, 'Draft')
    assert.equal(ownDraft?.to, undefined)
    assert.equal(ownDraft?.native, undefined)
    assert.deepEqual(catalog.header_actions?.map(action => action.id), ['search'])
    assert(ownDraft?.menu)
    assert.equal(ownDraft.menu.length, 1)
    const [remove] = ownDraft.menu
    assert.equal(remove?.label, 'Remove listing')
    const action = remove?.action
    assert(action?.kind === 'request')
    assert.deepEqual(action.requests, [{ path: '/api/dashboard/stay-homes/setup?org=org', method: 'DELETE' }])
    assert.equal(action.confirm?.title, 'Remove this listing?')

    const all = await managerCatalog('all')
    assert.equal(all.active_filter, 'all')
    assert(all.cards?.some(row => row.id === made.product_id && row.native === 'stay'))
    assert(all.cards?.some(row => row.id === tour.id && row.native === 'offering'))
    const mixedDrafts = all.intro?.rows.filter(row => row.id === 'add-home') ?? []
    assert.deepEqual(mixedDrafts, [ownDraft], 'mixed All shows the same removal-only Draft as Stay')
    const mixedAction = mixedDrafts[0]?.menu?.[0]?.action
    assert(mixedAction?.kind === 'request')
    const [request] = mixedAction.requests
    assert(request)
    assert.equal((await removeDraft(manager, request)).status, 200)
    assert.equal(await count('stay_home_setup_drafts'), 0)
    assert.equal((await managerCatalog()).intro?.rows.some(row => row.id === 'add-home') ?? false, false)
    assert.equal((await managerCatalog('all')).intro?.rows.some(row => row.id === 'add-home') ?? false, false)

    // Imported durations may predate the editor's choices. Read the stored value in the signed document, then save a different rule.
    const legacy = { booking_lead_time: 36, max_days_notice: 45, turnover_days: 3 }
    await db.prepare('UPDATE product_booking_configs SET calendar_rules = ? WHERE organization_id = ? AND product_id = ?')
      .bind(JSON.stringify(legacy), ORG, made.product_id).run()
    const readSettings = async (section = '') => {
      const { document } = calendarSettingsLink('org', { product_id: made.product_id, category: 'availability' }, `/stay${section}`)
      const response = await app.request(Object.assign(new Request(BASE + document.endpoint, {
        headers: { cookie: owner, origin: BASE, 'accept-language': 'en-US' },
      }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      const json = await response.json()
      assert.equal(response.status, 200, JSON.stringify(json))
      return catalogScreenDocumentSchema.parse(json)
    }
    // A settings editor saves what its own document sends: the chosen option's body on the document's commit.
    const choose = async (document: CatalogScreenDocument, value: string) => {
      const commit = document.commit
      if (commit?.kind !== 'submit_request') throw new Error('The setting has no save')
      const response = await app.request(Object.assign(new Request(BASE + commit.path, {
        method: commit.method, headers: { cookie: owner, 'content-type': 'application/json', origin: BASE },
        body: JSON.stringify(catalogRequestBody(commit.base, document.fields, [], { [document.fields[0]!.key]: value })),
      }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      return response.status
    }
    const stored = await readSettings()
    assert.deepEqual(stored.rows.slice(-7).map(row => [row.id, row.value ?? row.summary]), [
      ['advance-notice', 'At least 36 hours'], ['preparation-time', '3 nights before and after'], ['availability-window', '45 days in advance'],
      ['gap-nights', 'Not set'], ['last-minute-window', 'Not set'], ['last-minute-minimum', 'Not set'], ['restricted-check-in-checkout', 'Restrict check-in and checkout days'],
    ])
    const lead = (await readSettings('/advance-notice')).fields[0]!
    assert.equal(lead.value, '36')
    assert.deepEqual(lead.choices?.filter(option => option.value === lead.value), [{ value: '36', label: 'At least 36 hours', body: { booking_lead_time: 36 } }])
    const preparation = await readSettings('/preparation-time')
    assert.equal(preparation.commit?.kind, 'submit_request')
    assert.equal(preparation.fields[0]?.value, '3')
    const body = preparation.fields[0]?.choices?.find(option => option.value === '1')?.body
    assert.deepEqual(body, { turnover_days: 1 })
    assert.equal(await choose(preparation, '1'), 200)
    assert.equal((await readSettings()).rows.find(row => row.id === 'preparation-time')?.value, '1 night before and after')
    const window = await readSettings('/availability-window')
    assert.equal(window.commit?.kind, 'submit_request')
    const allDates = window.fields[0]?.choices?.find(option => option.label === 'All future dates')
    assert.deepEqual(allDates?.body, { max_days_notice: -1 })
    assert.equal(await choose(window, allDates!.value), 200)
    assert.equal((await readSettings()).rows.find(row => row.id === 'availability-window')?.value, 'All future dates')
    assert.deepEqual((await readStayHome(db, { organizationId: ORG, actorId: 'owner', manage: true }, made.product_id)).calendar_rules,
      { ...legacy, turnover_days: 1, max_days_notice: -1 })

    // A disabled mapping still identifies a listing whose Airbnb title must fit 50 characters.
    await db.prepare(`INSERT INTO product_airbnb_listings (listing_id, organization_id, product_id, channel_id, import_stage)
      VALUES ('title-fixture', ?, ?, 'channel-fixture', 'draft')`).bind(ORG, made.product_id).run()
    assert.equal((await readStayHome(db, { organizationId: ORG, actorId: 'owner', manage: true }, made.product_id)).airbnb_listings.length, 1)
    const connectedWindow = (await readSettings('/availability-window')).fields[0]!
    assert.equal(connectedWindow.value, '-1')
    assert.deepEqual(connectedWindow.choices?.find(choice => choice.value === '-1'), { value: '-1', label: 'All future dates', body: { max_days_notice: -1 } })
    assert.equal(connectedWindow.choices?.some(choice => choice.value === '0'), false)
    // A home whose listing syncs has no switch for requests inside the notice until Airbnb's own is read; one that does not sync sets its own.
    const noticeFields = async () => (await readSettings('/advance-notice')).fields.map(field => field.key.split('.').at(-1))
    assert((await noticeFields()).includes('allow_rtb_below_booking_lead_time'))
    await db.prepare("UPDATE product_airbnb_listings SET enabled = 1, import_stage = 'complete' WHERE listing_id = 'title-fixture'").run()
    assert(!(await noticeFields()).includes('allow_rtb_below_booking_lead_time'))
    await db.prepare("UPDATE product_airbnb_listings SET enabled = 0, import_stage = 'draft' WHERE listing_id = 'title-fixture'").run()
    const listingWindow = await app.request(Object.assign(new Request(BASE + listingScreenEndpoint('org', made.product_id, 'availability/availability-window'), { headers: { cookie: owner, origin: BASE, 'accept-language': 'en-US' } }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.equal(listingWindow.status, 200, await listingWindow.clone().text())
    const listingField = catalogScreenDocumentSchema.parse(await listingWindow.json()).fields[0]!
    assert.equal(listingField.value, connectedWindow.value)
    assert.equal(listingField.choices?.some(choice => choice.value === '0'), false)
    assert.equal(listingField.choices?.find(choice => choice.value === '-1')?.label, connectedWindow.choices?.find(choice => choice.value === '-1')?.label)
    const titleResponse = await app.request(Object.assign(new Request(BASE + listingScreenEndpoint('org', made.product_id, 'name'), {
      headers: { cookie: owner, origin: BASE, 'accept-language': 'en-US' },
    }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    const titleBody = await titleResponse.json()
    assert.equal(titleResponse.status, 200, JSON.stringify(titleBody))
    assert.deepEqual(catalogScreenDocumentSchema.parse(titleBody).fields[0]?.text_editor, {
      counted: true, counter_limit: 50, counter: '{remaining}/{limit} available', over_limit: '{over} over the limit of {limit}',
    })
    // The authenticated unit documents keep a removed member only while its guest is upcoming, never as a picker action.
    const otherId = (second.body.home as { product_id: string }).product_id
    assert.equal((await call(owner, 'PATCH', { timezone: publishedHome.timezone, base_price_minor: 10000 }, otherId)).status, 200)
    assert.equal((await call(owner, 'PATCH', { unit_with_product_id: made.product_id }, otherId)).status, 200)
    const access = { organizationId: ORG, actorId: 'owner', manage: true }
    const arrival = addLocalDays(firstDate, 10)
    const guest = await createStay(db, env, access, { product_id: otherId, idempotency_key: 'removed-unit-guest', check_in_date: arrival, check_out_date: addLocalDays(arrival, 3), adults: 1, guest_name: 'Guest', total_minor: 30000 })
    await db.prepare('UPDATE products SET active = 0, removed_at = ? WHERE organization_id = ? AND id = ?').bind(new Date().toISOString(), ORG, otherId).run()
    const listing = async (leaf: string) => {
      const response = await app.request(Object.assign(new Request(BASE + listingScreenEndpoint('org', made.product_id, leaf), {
        headers: { cookie: owner, origin: BASE, 'accept-language': 'en-US' },
      }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      const body = await response.json()
      assert.equal(response.status, 200, JSON.stringify(body))
      return catalogScreenDocumentSchema.parse(body)
    }
    const picker = await listing('unit')
    assert(picker.rows.some(row => row.id === `peer-${otherId}` && !row.action))
    assert(!picker.rows.some(row => row.id === otherId), 'a removed home is not selectable')
    assert((await listing('index')).rows.find(row => row.id === 'unit')!.summary!.includes('River Loft'))
    await cancelStay(db, env, access, guest.id, { version: guest.version })
    assert(!(await listing('unit')).rows.some(row => row.id === `peer-${otherId}` || row.id === otherId))
    assert(!(await listing('index')).rows.find(row => row.id === 'unit')!.summary!.includes('River Loft'))
  } finally {
    await runtime.dispose()
  }
})
