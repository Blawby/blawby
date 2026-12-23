#!/usr/bin/env node
// Creates or refreshes Saltleaf Stays through the dashboard and guest APIs.
// Cloudflare account credentials find existing review invites and rename the
// buyers earlier staging walks left under placeholder names.
//
//   node --env-file=.env --experimental-strip-types scripts/provision-lodging-demo.ts --staging
//   node --env-file=.env --experimental-strip-types scripts/provision-lodging-demo.ts --production
//
// Release workflows do not invoke this provisioner. Refreshing an existing
// demo preserves its bookings, publication and nightly prices on listed homes.

import { parseArgs } from 'node:util'
import { unstable_readConfig as readWranglerConfig } from 'wrangler'
import type { CatalogScreenDocument } from '../shared/catalog-screen.ts'
import type { HomeTurnoverChecklist } from '../shared/turnover-checklist.ts'
import type { StayCalendarRules } from '../shared/bookings.ts'
import { REVIEW_CATEGORIES } from '../shared/review-categories.ts'
import { contentScreenEndpoint, listingScreenEndpoint } from '../shared/catalog-routes.ts'
import type { StayPhotoRoom, StaySleepingArrangement } from '../shared/stay-photos.ts'
import type { StayPropertyType, StayPropertyTypeGroup } from '../shared/stay-listing.ts'

const DEMO = {
  name: 'Saltleaf Stays',
  // shared/demo.ts names this subdomain as a demo organization.
  slug: 'saltleaf-stays-demo',
  currency: 'USD',
  timezone: 'America/Los_Angeles',
  sourceLocale: 'en',
} as const

interface DemoHome {
  key: string
  name: string
  timezone: string
  address: string
  city: string
  state: string | null
  country: string
  zip_code: string | null
  check_in_time: string
  check_in_end_time?: string
  check_out_time: string
  max_guests: number
  min_nights: number
  base_price_minor: number
  weekend_price_minor: number
  holiday_price_minor: number
  description: string
  property_type_group: StayPropertyTypeGroup
  property_type: StayPropertyType
  bedrooms: number
  beds: number
  bathrooms: number
  amenities: string[]
  cancellation_policy: 'flexible' | 'moderate' | 'firm'
  check_in_method: 'in_person' | 'lockbox' | 'keypad' | 'smart_lock'
  check_in_instructions: string
  /** Nights closed for owner use, as days from today. */
  blocked: Array<[number, number]>
}

const HOMES: [DemoHome, DemoHome, DemoHome] = [
  {
    // The staging post-deploy stay test books through this home's listing,
    // /stays/saltleaf-ocean-avenue-studio, from the site's homepage: keep its
    // name, which is its slug, and keep it featured there.
    key: 'santa-monica',
    name: 'Saltleaf Ocean Avenue Studio',
    timezone: 'America/Los_Angeles',
    address: '100 Ocean Avenue',
    city: 'Santa Monica',
    state: 'CA',
    country: 'US',
    zip_code: '90401',
    check_in_time: '15:00',
    check_out_time: '11:00',
    max_guests: 2,
    min_nights: 2,
    base_price_minor: 12_000,
    weekend_price_minor: 14_500,
    holiday_price_minor: 17_500,
    description: 'A bright studio for two a short walk from the beach, with a queen bed, a kitchenette, fast Wi-Fi and a desk.',
    property_type_group: 'apartments', property_type: 'apartment',
    bedrooms: 0,
    beds: 1,
    bathrooms: 1,
    amenities: ['wireless_internet', 'laptop_friendly_workspace', 'ac', 'kitchen', 'refrigerator', 'microwave', 'coffee_maker', 'cooking_basics', 'dishes_and_silverware', 'tv', 'beach_access', 'hot_water', 'essentials', 'bed_linens', 'smoke_detector', 'carbon_monoxide_detector', 'fire_extinguisher', 'first_aid_kit', 'long_term_stays_allowed'],
    cancellation_policy: 'moderate',
    check_in_method: 'smart_lock',
    check_in_instructions: 'Your door code for the smart lock arrives by message on your arrival day; enter it on the keypad and press the lock button.',
    blocked: [],
  },
  {
    key: 'ao-nang',
    name: 'Saltleaf Ao Nang Pool Villa',
    timezone: 'Asia/Bangkok',
    address: 'Ao Nang Beach Road',
    city: 'Krabi',
    state: 'Krabi',
    country: 'TH',
    zip_code: '81180',
    check_in_time: '15:00',
    check_out_time: '11:00',
    max_guests: 6,
    min_nights: 2,
    base_price_minor: 18_500,
    weekend_price_minor: 22_000,
    holiday_price_minor: 26_500,
    description: 'Three bedrooms around a private saltwater pool, ten minutes on foot from Ao Nang beach.',
    property_type_group: 'houses', property_type: 'house',
    bedrooms: 3,
    beds: 4,
    bathrooms: 3,
    amenities: ['wireless_internet', 'ac', 'pool', 'kitchen', 'washer', 'free_parking', 'patio_or_belcony', 'bbq_area', 'hot_water', 'essentials', 'smoke_detector', 'first_aid_kit'],
    cancellation_policy: 'moderate',
    check_in_end_time: '21:00',
    check_in_method: 'in_person',
    check_in_instructions: 'Collect your keys from the Saltleaf guest desk on Ao Nang Beach Road during the check-in window. The villa gate code is sent the morning you arrive.',
    blocked: [[20, 23], [61, 64]],
  },
  {
    key: 'canggu',
    name: 'Saltleaf Canggu Rice-Field Loft',
    timezone: 'Asia/Makassar',
    address: 'Jalan Pantai Batu Bolong',
    city: 'Canggu',
    state: 'Bali',
    country: 'ID',
    zip_code: '80361',
    check_in_time: '14:00',
    check_out_time: '11:00',
    max_guests: 2,
    min_nights: 3,
    base_price_minor: 9_500,
    weekend_price_minor: 11_500,
    holiday_price_minor: 14_000,
    description: 'A one-bedroom loft with a desk, fast Wi-Fi and a balcony over the rice fields, a short ride from Batu Bolong beach.',
    property_type_group: 'apartments', property_type: 'apartment',
    bedrooms: 1,
    beds: 1,
    bathrooms: 1,
    amenities: ['wireless_internet', 'laptop_friendly_workspace', 'ac', 'kitchen', 'coffee_maker', 'long_term_stays_allowed', 'hot_water', 'essentials', 'smoke_detector'],
    cancellation_policy: 'flexible',
    check_in_method: 'lockbox',
    check_in_instructions: 'Self check-in: the lockbox is beside the blue door at the top of the stairs. Its code arrives by message on your arrival day.',
    blocked: [[30, 34]],
  },

]

/** Nights reset and priced ahead of today: past every far-future smoke test. */
const CALENDAR_DAYS = 500
const WEEKEND_WEEKS = 26

class StepError extends Error {}

const { values } = parseArgs({ options: { staging: { type: 'boolean' }, production: { type: 'boolean' } }, strict: true })
if (values.staging === values.production) throw new StepError('Pass exactly one of --staging or --production.')
const TARGET = values.production
  ? { base: 'https://blawby.com', site: `https://${DEMO.slug}.blawby.com`, email: 'CANARY_LOGIN_EMAIL', password: 'CANARY_LOGIN_PASSWORD', owner: 'the production app-review account' }
  : { base: 'https://staging.blawby.com', site: `https://${DEMO.slug}-staging.blawby.com`, email: 'CANARY_LOGIN_EMAIL', password: 'CANARY_LOGIN_PASSWORD', owner: 'the staging app-review account' }
const BASE = TARGET.base
const email = process.env[TARGET.email]
const password = process.env[TARGET.password]
if (!email || !password) throw new StepError(`Set ${TARGET.email} and ${TARGET.password} to ${TARGET.owner}.`)

const cookies = new Map<string, string>()

async function call<T = Record<string, unknown>>(method: string, path: string, body?: unknown, expected: number[] = [200]): Promise<{ status: number; data: T }> {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      origin: BASE,
      'accept-language': 'en',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(cookies.size ? { cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  for (const header of response.headers.getSetCookie()) {
    const [pair] = header.split(';')
    const index = pair!.indexOf('=')
    cookies.set(pair!.slice(0, index), pair!.slice(index + 1))
  }
  const text = await response.text()
  const data = (text ? JSON.parse(text) : null) as T
  if (!expected.includes(response.status)) throw Object.assign(new StepError(`${method} ${path} returned ${response.status}: ${text.slice(0, 600)}`), { status: response.status, data })
  return { status: response.status, data }
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

function today(timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

interface Home {
  product_id: string
  name: string
  timezone: string
  published: boolean
  bedrooms: number
  beds: number
  amenities: string[]
  calendar_rules: StayCalendarRules | null
  photo_rooms: StayPhotoRoom[]
  restricted_checkin_weekdays: number[]
  airbnb_listings: unknown[]
}

const STUDIO_ROOMS = [{ type: 'living_room', beds: [{ type: 'queen', count: 1 }] }] as const
const VILLA_ROOMS = [
  { type: 'bedroom', beds: [{ type: 'king', count: 1 }] },
  { type: 'bedroom', beds: [{ type: 'queen', count: 1 }] },
  { type: 'bedroom', beds: [{ type: 'single', count: 2 }] },
] as const

async function saveRooms(path: string, q: string, home: Home, rooms: ReadonlyArray<{ type: StayPhotoRoom['type']; beds: readonly StaySleepingArrangement[] }>) {
  for (const type of new Set(rooms.map(room => room.type))) {
    const wanted = rooms.filter(room => room.type === type)
    const saved = home.photo_rooms.filter(room => room.type === type)
    if (saved.length > wanted.length) throw new StepError(`${home.name} already has additional ${type} rooms`)
    for (const [index, spec] of wanted.entries()) {
      const room = saved[index] ?? (await call<{ room: StayPhotoRoom }>('POST', `${path}/rooms?${q}`, { type }, [201])).data.room
      if (JSON.stringify(room.sleeping_arrangements) === JSON.stringify(spec.beds)) continue
      if (room.sleeping_arrangements !== null) throw new StepError(`${home.name} already has a different bed allocation in room ${room.id}`)
      await call('PATCH', `${path}/rooms/${room.id}?${q}`, {
        expected_details_version: room.details_version, sleeping_arrangements: spec.beds,
      })
    }
  }
  const { home: saved } = (await call<{ home: Home }>('GET', `${path}?${q}`)).data
  const bedCount = saved.photo_rooms.reduce((sum, room) => sum + (room.sleeping_arrangements ?? []).reduce((n, bed) => n + bed.count, 0), 0)
  const bedroomCount = saved.photo_rooms.filter(room => room.type === 'bedroom').length
  if (bedCount !== saved.beds || bedroomCount !== saved.bedrooms) throw new StepError(`${saved.name} bedroom and bed counts disagree with its saved rooms`)
  for (const room of saved.photo_rooms.filter(room => room.sleeping_arrangements?.length)) {
    const screen = `photo/rooms/${room.id}/beds`
    const { title } = (await call<{ title: string }>('GET',
      listingScreenEndpoint(DEMO.slug, saved.product_id, screen))).data
    if (title !== 'Sleeping arrangements') throw new StepError(`The sleeping-arrangements sheet for room ${room.id} did not open`)
    console.log(`Verified ${BASE}/dashboard/${DEMO.slug}/products/${saved.product_id}/${screen}`)
  }
  console.log(`Verified ${saved.name}: ${bedroomCount} bedrooms and ${bedCount} beds across its saved rooms`)
}

async function saveTurnover(home: Home, q: string) {
  const day = today(home.timezone)
  const dates = [addDays(day, -1), day, ...(values.staging ? [addDays(day, 1)] : [])]
  const bookingIds: string[] = []
  for (const checkIn of dates) {
    const { booking } = (await call<{ booking: { booking_id: string } }>('POST', `/api/dashboard/bookings?${q}`, {
      product_id: home.product_id, idempotency_key: `lodging-demo:${home.product_id}:${checkIn}`,
      check_in_date: checkIn, check_out_date: addDays(checkIn, 1), adults: 2,
      guest_name: ['Pip Thimblewick', 'Tansy Pocketfern'][Math.floor(Date.parse(checkIn) / 86_400_000) % 2],
      total_minor: 0,
    }, [201])).data
    bookingIds.push(booking.booking_id)
  }
  const { cards } = (await call<{ cards: Array<{ id: string; line: string | null }> }>('GET', `/api/dashboard/today?${q}&range=today`)).data
  const departure = cards.find(card => card.id === `departure:${bookingIds[0]}`)
  const arrival = cards.find(card => card.id === `arrival:${bookingIds[1]}`)
  if (!departure || !arrival?.line?.includes('Not cleaned yet')) throw new StepError(`Today did not show ${home.name}'s arrival with an open clean and its departure on ${day}`)
  console.log(`Verified ${home.name}: Today shows a check-in, an open clean and a checkout on ${day}`)
}

/** Where the studio's pin sits: its building on Ocean Avenue. A pin the host has placed is theirs and stays. */
const STUDIO_PIN = { latitude: 34.0103, longitude: -118.4962 }

async function saveMapPin(home: Home, q: string, pin = STUDIO_PIN) {
  const path = `/api/dashboard/stay-homes/${home.product_id}`
  const read = async () => (await call<{ home: Home & { latitude: number | null; longitude: number | null } }>('GET', `${path}?${q}`)).data.home
  const before = await read()
  if (before.latitude === null || before.longitude === null) {
    await call('PATCH', `${path}?${q}`, pin)
    const saved = await read()
    if (saved.latitude !== pin.latitude || saved.longitude !== pin.longitude) throw new StepError(`${home.name} did not save its map pin`)
  }
  const sharing = (await call<CatalogScreenDocument>('GET', listingScreenEndpoint(DEMO.slug, home.product_id, 'location/sharing'))).data
  // The preview draws the saved pin for the specific location and the public area around it for the general one.
  const preview = sharing.fields.find(field => field.key === 'preview' && field.kind === 'pin')
  if (values.staging && !(preview?.value && preview.pin?.approximate_when)) throw new StepError(`${home.name}'s location sharing screen did not expose its saved pin`)
  if (sharing.title !== 'Location sharing') throw new StepError(`${home.name}'s location sharing screen did not open`)
  console.log(`Verified ${BASE}/dashboard/${DEMO.slug}/products/${home.product_id}/location/sharing with a saved pin`)
}

type CalendarNight = { date: string; available: boolean; booking_id: string | null; closed: boolean; min_stay_arrival: number; minimum_gap?: { from: string; to: string; detail: string } }
/** The two guests whose stays leave the villa's short gap; the step finds its own stays by them on a later run. */
const GAP_GUESTS = ['Wren Applethorpe', 'Bramble Quickfoot'] as const

/**
 * Two three-night stays on the villa a night apart, so the open night between them is shorter than its two-night minimum and the calendar explains
 * why it cannot be booked. A run that stopped after the first stay finishes the pair from it; a villa with such a night ahead keeps it.
 */
async function saveMinimumGap(home: Home, q: string) {
  const day = today(home.timezone)
  const read = async () => (await call<{ homes: Array<{ nights: CalendarNight[] }>; bookings: Array<{ booking_id: string; guest_name: string | null; check_in_date: string; status: string }> }>('GET',
    `/api/dashboard/bookings/calendar?${q}&unit=nights&product_id=${home.product_id}&from=${day}&to=${addDays(day, 180)}`)).data
  let calendar = await read()
  let gap = calendar.homes[0]?.nights.find(night => night.minimum_gap)
  if (!gap) {
    const nights = calendar.homes[0]?.nights ?? []
    const ours = calendar.bookings.filter(booking => booking.status !== 'cancelled' && GAP_GUESTS.includes(booking.guest_name as typeof GAP_GUESTS[number]))
    const earlier = ours.find(booking => booking.guest_name === GAP_GUESTS[0])?.check_in_date ?? (ours[0] ? addDays(ours[0].check_in_date, -4) : undefined)
    // Neither stay arrives on a Wednesday (the villa's closed check-in day) or inside the year-end five-night minimum.
    const fits = (night: CalendarNight | undefined) => Boolean(night && night.available && !night.booking_id && !night.closed && night.min_stay_arrival <= 3)
    const arrives = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay() !== 3
    const index = nights.findIndex((night, at) => at >= 80 && at + 7 <= nights.length && nights.slice(at, at + 7).every(fits) && arrives(night.date) && arrives(addDays(night.date, 4)))
    const first = earlier ?? nights[index]?.date
    if (!first) throw new StepError(`${home.name} has no free week between 80 and 180 days ahead for its short gap`)
    for (const [offset, guest] of [[0, GAP_GUESTS[0]], [4, GAP_GUESTS[1]]] as const) {
      if (ours.some(booking => booking.guest_name === guest)) continue
      const checkIn = addDays(first, offset)
      await call('POST', `/api/dashboard/bookings?${q}`, {
        product_id: home.product_id, idempotency_key: `lodging-demo:${home.product_id}:gap:${guest}:${checkIn}`,
        check_in_date: checkIn, check_out_date: addDays(checkIn, 3), adults: 2, guest_name: guest, total_minor: 0,
      }, [201])
    }
    calendar = await read()
    gap = calendar.homes[0]?.nights.find(night => night.minimum_gap)
    if (gap?.date !== addDays(first, 3) || !gap.minimum_gap?.detail) throw new StepError(`${home.name}'s calendar did not explain its open night on ${addDays(first, 3)} as shorter than its minimum`)
  }
  console.log(`Verified ${BASE}/dashboard/${DEMO.slug}/calendar: ${home.name}'s ${gap.date} reads "${gap.minimum_gap!.detail}"`)
}

/** Two quick replies: one kept to send by hand, one scheduled for the loft's stays the day before check-in. */
const QUICK_REPLIES = [
  { title: 'Wi-Fi and parking', body: 'Hi {{guest_first_name}}, the Wi-Fi name and password are on the card by the door, and you can park in the space marked Saltleaf.', schedule: null },
  { title: 'Arrival tomorrow', body: 'Hi {{guest_first_name}}, we look forward to your stay. Check-in opens at {{checkin_time}}, and your entry details arrive on the day.',
    schedule: { trigger: 'check_in', offset_days: -1, local_time: '10:00' } },
] as const

async function saveQuickReplies(home: Home, q: string) {
  // The list reads one kind at a time, and a quick reply kept to send by hand is not the automatic kind.
  const listed = async () => (await Promise.all(['automatic', 'quick_reply'].map(kind =>
    call<{ templates: Array<{ title: string }> }>('GET', `/api/dashboard/message-templates?${q}&kind=${kind}&limit=100&offset=0`)))).flatMap(page => page.data.templates)
  const saved = new Set((await listed()).map(template => template.title))
  for (const reply of QUICK_REPLIES) {
    if (saved.has(reply.title)) continue
    await call('POST', `/api/dashboard/message-templates?${q}`, { title: reply.title, body: reply.body, schedule: reply.schedule && { ...reply.schedule, product_ids: [home.product_id] } }, [201])
  }
  const path = `/dashboard/${DEMO.slug}/messages/settings/quick-replies`
  const page = JSON.stringify((await call('GET', `/api/dashboard/message-templates?${new URLSearchParams({ path })}`)).data)
  if (!QUICK_REPLIES.every(reply => page.includes(reply.title)) || !page.includes('Scheduled for 1 day before check-in at 10:00 AM')) {
    throw new StepError('Manage quick replies did not list both quick replies with the scheduled one\'s time')
  }
  console.log(`Verified ${BASE}${path}: ${QUICK_REPLIES.length} quick replies, one scheduled the day before check-in at 10:00 AM`)
}

async function saveWelcomeDraft(home: Home, q: string) {
  const path = `/api/dashboard/stay-homes/${home.product_id}?${q}`
  const { home: saved } = (await call<{ home: { house_manual: string | null } }>('GET', path)).data
  if (!saved.house_manual) await call('PATCH', path, { house_manual: 'Please leave shoes by the entrance and keep the balcony door closed when the air conditioning is running.' })
  const { cards } = (await call<{ cards: Array<{ draft: string | null; to: string | null; line: string | null }> }>('GET', `/api/dashboard/today?${q}&range=upcoming`)).data
  const card = cards.find(card => card.draft?.trim() && card.to && card.line?.includes(home.name))
  if (!card?.draft || !card.to) throw new StepError('Upcoming Today did not expose a nonempty welcome draft and conversation destination')
  console.log(`Verified ${BASE}/dashboard/${DEMO.slug}?range=upcoming: Today CTA carries a welcome draft from saved home instructions to ${BASE}${card.to}`)
}

async function saveRequiredPhotoChecklist(home: Home, organizationId: string, cleaner: { member_id: string; name: string }, q: string) {
  const path = `/api/dashboard/stay-homes/${home.product_id}/turnover-checklist?${q}`
  const { checklist } = (await call<{ checklist: HomeTurnoverChecklist }>('GET', path)).data
  if (!checklist.items.some(item => item.photo_required)) {
    await call('PUT', path, { expected_revision: checklist.revision,
      items: [...checklist.items.map(({ reference_photo, ...item }) => ({ ...item, reference_photo_id: reference_photo?.id ?? null })),
        { title: 'Leave the bed ready for arrival', type: 'confirm', instructions: 'Attach a photo of the freshly made bed.', photo_required: true }],
    })
  }
  const job = (await openCleans(organizationId)).find(task => task.product_id === home.product_id
    && task.assignee?.id === cleaner.member_id && task.checklist?.items.some(item => item.photo_required))
  if (!job) throw new StepError(`${home.name} has no open clean assigned to ${cleaner.name} asking for a required photo`)
  console.log(`Verified ${BASE}${job.path}: ${home.name}'s open clean is ${cleaner.name}'s and asks for a required photo`)
}

/** A shared group for the existing demo roster; Better Auth owns every seat. */
async function saveTeamConversation(organizationId: string, memberId: string, q: string) {
  const { members } = (await call<{ members: Array<{ id: string; member_id: string }> }>('GET', `/api/dashboard/team/members?${q}`)).data
  if (!members.some(member => member.member_id === memberId)) throw new StepError('The demo owner is missing from the team roster')
  if (members.length < 2) throw new StepError('Shared team conversation requires a second existing lodging member')
  const owner = members.find(member => member.member_id === memberId)!
  const [created] = await queryDemo<{ id: string }>(
    "SELECT json_extract(payload_json, '$.entityId') AS id FROM activity_entries WHERE organization_id = ? AND dedupe_key = ?",
    [organizationId, `team-group-create:${organizationId}:${owner.id}:lodging-demo:shared-team`],
  )
  const id = created?.id ?? (await call<{ conversation_id: string }>('POST', `/api/dashboard/team/threads?${q}`, {
    member_user_ids: members.map(member => member.id).sort(),
    ...(members.length > 2 ? { name: 'Saltleaf team', idempotency_key: 'lodging-demo:shared-team' } : {}),
  }, [200, 201])).data.conversation_id
  const { conversation } = (await call<{ conversation: { id: string; kind: string } }>('GET', `/api/messages/${id}`)).data
  if (conversation.id !== id || conversation.kind !== 'team') throw new StepError('The shared demo team conversation could not be read')
  console.log(`Verified ${BASE}/dashboard/${DEMO.slug}/messages/${id}: shared demo team conversation`)
}

async function queryDemo<T>(sql: string, params: unknown[]): Promise<T[]> {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID || process.env.CF_ACCOUNT_ID
  const token = process.env.CLOUDFLARE_API_TOKEN
  const { name } = readWranglerConfig({ config: 'wrangler.toml', env: values.staging ? 'staging' : undefined }, { hideWarnings: true })
  if (!account || !token || !name) throw new StepError('Demo lookup requires the Cloudflare account, API token and Worker name')

  const accountUrl = `https://api.cloudflare.com/client/v4/accounts/${account}`
  const headers = { authorization: `Bearer ${token}` }
  const response = await fetch(`${accountUrl}/workers/scripts/${name}/settings`, { headers })
  const { result } = await response.json() as { result?: { bindings?: Array<{ name: string; type: string; id: string }> } }
  const database = result?.bindings?.find(binding => binding.name === 'DB' && binding.type === 'd1')?.id
  if (!response.ok || !database) throw new StepError(`Could not resolve the deployed DB binding for ${name}: HTTP ${response.status}`)

  const read = await fetch(`${accountUrl}/d1/database/${database}/query`, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ sql, params }),
  })
  const payload = await read.json() as { success?: boolean; result?: Array<{ success?: boolean; results?: T[] }> }
  const rows = payload.result?.[0]
  if (!read.ok || !payload.success || !rows?.success || !rows.results) throw new StepError(`Could not read demo state: HTTP ${read.status}`)
  return rows.results
}

/** Invented buyers for the contacts earlier walks left under a placeholder, as "Owner", "Guest", "Owner Walk" or "Studio Checkout Verification". */
const WALK_BUYERS = ['Maple Tumbleworth', 'Juniper Hollyhock', 'Fennel Ashgrove', 'Clover Pennywhistle', 'Hazel Brightwater', 'Rowan Fiddlestone',
  'Saffron Meadowlark', 'Linden Oakhurst', 'Poppy Wrenfield', 'Basil Thornbury', 'Marigold Featherstone', 'Sorrel Larkspur', 'Thistle Copperfield',
  'Briar Wainwright', 'Laurel Puddingstone', 'Teasel Morrow', 'Bramble Ashcombe', 'Quill Hawthorne'] as const
/** A name that is a walk's or test's label: the words Walk, Test or Verification standing on their own, as "Owner Walk" or "Walk Test Chess Set". */
const WALK_WORDS = ['Walk', 'Test', 'Verification']
const wordIn = (column: string, word: string) => `(${column} GLOB '${word}' OR ${column} GLOB '${word} *' OR ${column} GLOB '* ${word}' OR ${column} GLOB '* ${word} *')`
const walkNamed = (column: string) => `(${WALK_WORDS.map(word => wordIn(column, word)).join(' OR ')})`
/** A buyer named for the walk that made them, for their role ("Owner", "Guest"), or for the check it ran ("V26 Reply Check"). */
const placeholderBuyer = (column: string) => `(${walkNamed(column)} OR ${column} IN ('Owner', 'Guest') OR ${wordIn(column, 'Check')})`
const GUEST_NAME = "json_extract(c.payload_json, '$.guest.name')"
const MEMBER_NAME = "json_extract(payments.price_snapshot_json, '$.membership.member_name')"
const MEMBER_CONVERSATION = `EXISTS (SELECT 1 FROM conversations c WHERE c.organization_id = payments.organization_id
  AND c.id = json_extract(payments.price_snapshot_json, '$.membership.conversation_id') AND ${GUEST_NAME} IS NOT NULL)`
/** An item bought under a walk's label whose product has a name of its own to take. */
const WALK_LINE = `FROM order_lines l JOIN products pr ON pr.organization_id = l.organization_id AND pr.id = l.product_id
  WHERE l.organization_id = ? AND ${walkNamed('l.title')} AND NOT ${walkNamed('pr.name')}`

/**
 * Renames what earlier walks left under placeholder names: the buyers on their conversations, which orders, bookings and Today name them
 * from; a membership's buyer as its payment recorded them, from that conversation; and items bought under a walk's label, to the product's
 * own name. Walk-named buyers take the list in the order they were made, as staging's were renamed, then the others take the names no buyer
 * has yet. Each rename is checked with its own selection afterwards, and a renamed row no longer matches, so a re-run adds nothing.
 */
async function renameWalkLeftovers(organizationId: string) {
  const [demo] = await queryDemo<{ id: string }>('SELECT id FROM organization WHERE id = ? AND slug = ?', [organizationId, DEMO.slug])
  if (!demo) throw new StepError(`Organization ${organizationId} is not ${DEMO.slug}; nothing was renamed`)
  const buyers = `FROM conversations c WHERE c.organization_id = ? AND ${placeholderBuyer(GUEST_NAME)}`
  const walked = await queryDemo<{ id: string }>(`SELECT c.id ${buyers} ORDER BY CASE WHEN ${walkNamed(GUEST_NAME)} THEN 0 ELSE 1 END, c.created_at, c.id`, [organizationId])
  const taken = new Set((await queryDemo<{ name: string }>(`SELECT DISTINCT ${GUEST_NAME} AS name FROM conversations c WHERE c.organization_id = ? AND ${GUEST_NAME} IS NOT NULL`, [organizationId])).map(row => row.name))
  const names = WALK_BUYERS.filter(name => !taken.has(name))
  if (walked.length > names.length) throw new StepError(`${walked.length} walk buyers need names; only ${names.length} unused names are written`)
  for (const [index, { id }] of walked.entries()) {
    await queryDemo(`UPDATE conversations SET payload_json = json_set(payload_json, '$.guest.name', ?) WHERE organization_id = ? AND id = ?`, [names[index], organizationId, id])
  }
  const members = `FROM payments WHERE organization_id = ? AND ${placeholderBuyer(MEMBER_NAME)}`
  await queryDemo(`UPDATE payments SET price_snapshot_json = json_set(price_snapshot_json, '$.membership.member_name',
      (SELECT ${GUEST_NAME} FROM conversations c WHERE c.organization_id = payments.organization_id AND c.id = json_extract(payments.price_snapshot_json, '$.membership.conversation_id')))
    WHERE organization_id = ? AND ${placeholderBuyer(MEMBER_NAME)} AND ${MEMBER_CONVERSATION}`, [organizationId])
  const lines = await queryDemo<{ title: string; name: string }>(`SELECT DISTINCT l.title, pr.name ${WALK_LINE}`, [organizationId])
  const orderTitles = (title: string) => `FROM payments WHERE organization_id = ? AND subject_type = 'order' AND instr(json_extract(price_snapshot_json, '$.title'), ${title}) > 0`
  for (const { title, name } of lines) {
    await queryDemo(`UPDATE order_lines SET title = ? WHERE organization_id = ? AND title = ?`, [name, organizationId, title])
    await queryDemo(`UPDATE payments SET price_snapshot_json = json_set(price_snapshot_json, '$.title', replace(json_extract(price_snapshot_json, '$.title'), ?, ?))
      WHERE organization_id = ? AND subject_type = 'order' AND instr(json_extract(price_snapshot_json, '$.title'), ?) > 0`, [title, name, organizationId, title])
  }
  const [left] = await queryDemo<{ count: number }>(`SELECT (SELECT COUNT(*) ${buyers}) + (SELECT COUNT(*) ${members}) + (SELECT COUNT(*) ${WALK_LINE})
    + (SELECT COUNT(*) FROM json_each(?) t WHERE EXISTS (SELECT 1 ${orderTitles('t.value')})) AS count`,
  [organizationId, organizationId, organizationId, JSON.stringify(lines.map(line => line.title)), organizationId])
  if (left?.count) throw new StepError(`${left.count} walk leftovers kept their placeholder names`)
  console.log(`Verified ${walked.length} walk buyers and ${lines.length} item names renamed; none left under a placeholder name`)
}

async function readReviewInvitations(organizationId: string, homeIds: string[]) {
  const now = new Date().toISOString()
  return queryDemo<{ booking_id: string; token: string | null }>(`SELECT rr.booking_id, CASE WHEN rr.submitted_at IS NULL AND rr.revoked_at IS NULL AND rr.expires_at > ?
                   AND rv.id IS NULL THEN rr.token END AS token
            FROM review_requests rr
            JOIN bookings b ON b.organization_id = rr.organization_id AND b.id = rr.booking_id
            JOIN organization o ON o.id = rr.organization_id
            LEFT JOIN reviews rv ON rv.organization_id = b.organization_id AND rv.booking_id = b.id
            WHERE o.id = ? AND o.slug = ? AND o.subdomain = ? AND o.vertical = 'lodging'
              AND b.product_id IN (SELECT value FROM json_each(?)) AND b.status = 'confirmed' AND b.ends_at < ?
              AND (rr.token IS NOT NULL OR rv.id IS NOT NULL)
            ORDER BY rr.created_at, rr.id`, [now, organizationId, DEMO.slug, DEMO.slug, JSON.stringify(homeIds), now])
}

async function saveGuestReviews(organizationId: string, homeIds: string[]) {
  const invitations = await readReviewInvitations(organizationId, homeIds)
  const questions = REVIEW_CATEGORIES.lodging.map(question => question.key)
  const comments = [
    'The room was spotless, and the check-in directions were easy to follow.',
    'We slept well. A clearer note about the entrance would have helped.',
    'The photos matched the place, and we got a quick answer to our question.',
    'The place was comfortable, but we had to ask twice about getting in.',
  ]
  const submitted: Array<{ overall: number } & Record<typeof questions[number], number>> = []
  for (const [index, invitation] of invitations.entries()) {
    if (!invitation.token) continue
    const query = new URLSearchParams({ token: invitation.token, locale: DEMO.sourceLocale })
    const validation = await fetch(`${TARGET.site}/api/public/review-requests/validate?${query}`, { redirect: 'error' })
    if (!validation.ok) throw new StepError(`Guest review invitation for booking ${invitation.booking_id} returned HTTP ${validation.status}`)
    const form = await validation.json() as { organization: { id: string }; visit: { subject: string }; questions: Array<{ key: string }> }
    if (form.organization.id !== organizationId || form.visit.subject !== 'lodging'
      || questions.length !== form.questions.length || !questions.every(key => form.questions.some(question => question.key === key))) {
      throw new StepError(`Guest review form for booking ${invitation.booking_id} did not match Saltleaf lodging`)
    }

    const rating = index === 3 ? 3 : index % 4 === 1 ? 4 : 5
    const categories = { cleanliness: rating, accuracy: Math.min(5, rating + 1), check_in: Math.max(3, rating - 1), communication: rating, location: rating, value: rating }
    const review = await fetch(`${TARGET.site}/api/public/review-requests/submit`, {
      method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', origin: TARGET.site },
      body: JSON.stringify({ token: invitation.token, rating, categories, publish: false, privateFeedback: comments[index % comments.length] }),
    })
    if (review.status !== 201) throw new StepError(`Guest review submission for booking ${invitation.booking_id} returned HTTP ${review.status}`)
    submitted.push({ overall: rating, ...categories })
  }
  console.log(`Submitted ${submitted.length} guest review(s); skipped ${invitations.length - submitted.length} used, expired or revoked invitation(s)`)
  for (const key of ['overall', ...questions] as const) {
    if (!submitted.length) break
    const scores = submitted.map(review => review[key])
    console.log(`${key}: ${scores.length} rating(s), average ${(scores.reduce((sum, score) => sum + score, 0) / scores.length).toFixed(1)}, ${(100 * scores.filter(score => score === 5).length / scores.length).toFixed(0)}% five-star`)
  }
}

/** The roster's cleaner cleans every home: each home's open cleans nobody has accepted go to them. */
async function saveCleaner(organizationId: string, homeIds: string[], q: string) {
  const { members } = (await call<{ members: Array<{ member_id: string; name: string; role: string }> }>('GET', `/api/dashboard/team/members?${q}`)).data
  const cleaner = members.find(member => member.role.split(',').includes('cleaner'))
  if (!cleaner) throw new StepError('The demo roster has no member with the cleaner role')
  for (const id of homeIds) {
    const { team } = (await call<{ team: { cleaner_ids: string[] } }>('GET', `/api/dashboard/stay-homes/${id}/cleaning?${q}`)).data
    if (team.cleaner_ids.includes(cleaner.member_id)) continue
    await call('PUT', `/api/messages/listings/${id}/participants?organization_id=${organizationId}`, { member_id: cleaner.member_id, access: 'tasks' })
    const { team: saved } = (await call<{ team: { cleaner_ids: string[] } }>('GET', `/api/dashboard/stay-homes/${id}/cleaning?${q}`)).data
    if (!saved.cleaner_ids.includes(cleaner.member_id)) throw new StepError(`${cleaner.name} did not become a cleaner of home ${id}`)
  }
  // A clean someone accepted stays with whoever holds it: reassigning clears the acceptance.
  const handed = (job: Job) => homeIds.includes(job.product_id!) && job.confirmation?.state !== 'confirmed'
  for (const job of await openCleans(organizationId)) {
    if (!handed(job) || job.assignee?.id === cleaner.member_id) continue
    await call('PATCH', `/api/organizations/${organizationId}/tasks/${job.id}`, { version: job.version, assigned_member_id: cleaner.member_id })
  }
  const left = (await openCleans(organizationId)).filter(job => handed(job) && job.assignee?.id !== cleaner.member_id)
  if (left.length) throw new StepError(`${left.length} unaccepted open clean(s) are not ${cleaner.name}'s`)
  console.log(`Verified ${cleaner.name} cleans all ${homeIds.length} homes and holds every open clean nobody has accepted`)
  return cleaner
}

type Job = { id: string; version: number; path: string; product_id: string | null; status: string; assignee: { id: string } | null; checklist: { items: Array<{ photo_required: boolean }> } | null; confirmation: { state: 'confirmed' | 'not_confirmed' | 'offered' } | null }

/** Today's and upcoming open cleans, as Today and the job list read them. */
async function openCleans(organizationId: string) {
  const jobs: Job[] = []
  for (const range of ['today', 'upcoming']) {
    const { sections } = (await call<{ sections: Array<{ tasks: Job[] }> }>('GET', `/api/organizations/${organizationId}/tasks?range=${range}&assignee=all&kind=turnover`)).data
    jobs.push(...sections.flatMap(section => section.tasks).filter(job => job.status === 'open' && !jobs.some(seen => seen.id === job.id)))
  }
  return jobs
}

/** Earlier guests of the loft who paid by bank transfer or in cash, enough that Earnings' last 12 months run past one page. */
const PAST_GUESTS = [
  'Clara Hughes', 'Tomás Ferreira', 'Grace Whitfield', 'Kenji Watanabe', 'Amélie Laurent', 'Owen Gallagher', 'Sara Lindgren', 'Ravi Menon',
  'Chloe Dubois', 'Mateus Costa', 'Hannah Becker', 'Liam O’Connor', 'Yuki Tanaka', 'Nina Petrova', 'Diego Herrera', 'Freya Nilsson',
  'Arjun Kapoor', 'Isla Murray', 'Felix Wagner', 'Leah Goldberg', 'Marco Bianchi', 'Zoe Castillo', 'Henrik Dahl', 'Ana Ribeiro',
] as const

async function saveEarningsHistory(home: Home, q: string) {
  const transactions = async () => (await call<{ next_cursor: string | null }>('GET', `/api/dashboard/payments?${q}&view=transactions`)).data
  if (!(await transactions()).next_cursor) {
    const day = today(home.timezone)
    const from = addDays(day, -300)
    const { homes: [calendar] } = (await call<{ homes: Array<{ nights: CalendarNight[] }> }>('GET',
      `/api/dashboard/bookings/calendar?${q}&unit=nights&product_id=${home.product_id}&from=${from}&to=${addDays(day, -14)}`)).data
    const free = (night: CalendarNight | undefined) => Boolean(night && !night.booking_id && !night.closed)
    const nights = calendar?.nights ?? []
    let guest = 0
    for (let at = 0; at + 2 < nights.length && guest < PAST_GUESTS.length; at++) {
      if (!free(nights[at]) || !free(nights[at + 1]) || !free(nights[at + 2])) continue
      const checkIn = nights[at]!.date
      const total = 3 * HOMES.find(spec => spec.name === home.name)!.base_price_minor
      await call('POST', `/api/dashboard/bookings?${q}`, {
        product_id: home.product_id, idempotency_key: `lodging-demo:${home.product_id}:history:${checkIn}`,
        check_in_date: checkIn, check_out_date: addDays(checkIn, 3), adults: 2, guest_name: PAST_GUESTS[guest], total_minor: total,
        payment: { amount_minor: total, method: guest % 3 === 2 ? 'cash' : 'bank_transfer', paid_on: checkIn },
      }, [201])
      guest++
      at += 9
    }
  }
  if (!(await transactions()).next_cursor) throw new StepError('Earnings for the last 12 months still fit on one page')
  console.log(`Verified ${BASE}/dashboard/${DEMO.slug}/earnings/transactions: the last 12 months run past one page`)
}

/**
 * A restaurant set up through website setup like a new owner's, with its seeded location removed, so the first-menu flow starts
 * from nothing. Only the run that creates it empties it; later runs leave what a walk made.
 */
const FIRST_MENU = { name: 'Juniper Table', subdomain: 'juniper-table-demo' } as const

async function saveFirstMenuWorkspace() {
  type Listed = { organizations: Array<{ id: string; slug: string }> }
  const find = async () => (await call<Listed>('GET', '/api/account/organizations?onboarding_status=active')).data.organizations.find(row => row.slug === FIRST_MENU.subdomain)
  const existing = await find()
  if (existing) {
    const q = `org=${encodeURIComponent(existing.slug)}`
    const { locations } = (await call<{ locations: unknown[] }>('GET', `/api/dashboard/locations?${q}`)).data
    const { products } = (await call<{ products: unknown[] }>('GET', `/api/editor/organizations/${existing.id}/products`)).data
    console.log(`${FIRST_MENU.name} exists with ${locations.length} location(s) and ${products.length} product(s); left as it is`)
    return
  }
  const answers = { vertical: 'restaurant', name: FIRST_MENU.name, place_id: '', country: 'US', street_address: '214 NW Juniper Street', address_line_2: '',
    city: 'Portland', region: 'OR', postal_code: '97209', timezone: 'America/Los_Angeles', source_locale: 'en', currency: 'USD', confirmation_mode: '' }
  // Setup's screen makes the address from the name; this workspace's own address is chosen on its draft.
  const draft = (await call<{ draft_id: string; updated_at: string }>('POST', '/api/dashboard/onboarding/drafts/active', { partial: true, paused_step: 'business', ...FIRST_MENU, vertical: answers.vertical })).data
  let step: string | undefined = 'type'
  for (let guard = 0; step && guard < 8; guard++) {
    step = (await call<{ next?: string }>('POST', '/api/dashboard/onboarding/step', { step, answers, draft_id: draft.draft_id, revision: draft.updated_at })).data.next
  }
  if (step) throw new StepError(`Website setup for ${FIRST_MENU.name} stopped at step "${step}" after 8 steps without finishing`)
  const found = await find()
  if (!found) throw new StepError(`Website setup did not make ${FIRST_MENU.name} an active workspace`)
  const q = `org=${encodeURIComponent(found.slug)}`
  type Locations = { locations: Array<{ id: string }> }
  for (const location of (await call<Locations>('GET', `/api/dashboard/locations?${q}`)).data.locations) {
    await call('DELETE', `/api/organizations/${found.id}/locations/${location.id}`)
  }
  const { locations } = (await call<Locations>('GET', `/api/dashboard/locations?${q}`)).data
  const { products } = (await call<{ products: unknown[] }>('GET', `/api/editor/organizations/${found.id}/products`)).data
  if (locations.length || products.length) throw new StepError(`${FIRST_MENU.name} still has ${locations.length} location(s) and ${products.length} product(s)`)
  console.log(`Verified ${BASE}/dashboard/${found.slug}: ${FIRST_MENU.name} has no locations and no menu`)
}

type CalendarStay = { booking_id: string; product_id: string; guest_name: string | null; check_in_date: string; check_out_date: string; status: string; channel: string }
/** The guest a run books to move when no stay is under way on a home whose remaining nights the other home has free. */
const MOVED_GUEST = 'Odette Marlowe'

/**
 * A guest moved to another home partway through their stay: the nights slept stay on the home booked, the rest follow them, so a day of the
 * stay lists it at the home it sleeps in. A stay under way that already moved is kept; otherwise one under way on the studio or villa, or one
 * booked from yesterday on whichever has the nights, moves to the other.
 */
async function saveMovedStay(homes: [Home, Home], q: string) {
  // Each stay's days are its home's: the villa's today can be the studio's tomorrow.
  const ids = homes.map(home => home.product_id)
  const day = (productId: string) => today(homes.find(home => home.product_id === productId)!.timezone)
  const first = [...ids.map(day)].sort()[0]!
  // A stay moved partway through is drawn on each home it was slept at, one segment per home.
  type Calendar = { homes: Array<{ home: Pick<Home, 'product_id'>; nights: CalendarNight[] }>; bookings: CalendarStay[]; segments?: CalendarStay[] }
  const read = async () => (await call<Calendar>('GET', `/api/dashboard/bookings/calendar?${q}&unit=nights&from=${addDays(first, -1)}&to=${addDays(first, 6)}`)).data
  const calendar = await read()
  const parts = (read: Calendar, stay: CalendarStay) => new Set((read.segments ?? []).filter(part => part.booking_id === stay.booking_id).map(part => part.product_id))
  const moved = (read: Calendar) => read.bookings.find(stay => stay.status === 'confirmed' && parts(read, stay).size > 1 && stay.check_out_date > addDays(day(stay.product_id), 1))
  let stay = moved(calendar)
  if (!stay) {
    const free = (productId: string, from: string, to: string) => calendar.homes.find(row => row.home.product_id === productId)?.nights
      .filter(night => night.date >= from && night.date < to).every(night => !night.booking_id && !night.closed) ?? false
    const other = (productId: string) => ids.find(id => id !== productId)!
    let move = calendar.bookings.find(stay => stay.status === 'confirmed' && stay.channel === 'direct' && parts(calendar, stay).size <= 1 && ids.includes(stay.product_id)
      && stay.check_in_date < day(stay.product_id) && stay.check_out_date > addDays(day(stay.product_id), 1) && free(other(stay.product_id), day(stay.product_id), stay.check_out_date))
    if (!move) {
      const from = ids.find(id => free(id, addDays(day(id), -1), addDays(day(id), 3)) && free(other(id), day(id), addDays(day(id), 3)))
      if (!from) throw new StepError(`Neither ${homes.map(home => home.name).join(' nor ')} has a guest under way to move, or the nights from yesterday to book one`)
      const { booking } = (await call<{ booking: { booking_id: string } }>('POST', `/api/dashboard/bookings?${q}`, {
        product_id: from, idempotency_key: `lodging-demo:${from}:moved:${day(from)}`, check_in_date: addDays(day(from), -1), check_out_date: addDays(day(from), 3),
        adults: 2, guest_name: MOVED_GUEST, total_minor: 0,
      }, [201])).data
      move = (await read()).bookings.find(row => row.booking_id === booking.booking_id)
      if (!move) throw new StepError(`The stay booked for ${MOVED_GUEST} on ${addDays(day(from), -1)} is not on the calendar`)
    }
    const { booking: { version } } = (await call<{ booking: { version: number } }>('GET', `/api/dashboard/bookings/${move.booking_id}?${q}`)).data
    await call('POST', `/api/dashboard/bookings/${move.booking_id}/home?${q}`, { version, product_id: other(move.product_id) })
    stay = moved(await read())
    if (stay?.booking_id !== move.booking_id) throw new StepError(`${move.guest_name}'s stay did not move from ${move.product_id} for its remaining nights`)
  }
  const sleeps = homes.find(home => home.product_id === stay.product_id)!
  const date = addDays(day(stay.product_id), 1)
  const path = `/dashboard/${DEMO.slug}/calendar/${date}`
  const { rows } = (await call<CatalogScreenDocument>('GET', `/api/dashboard/bookings/calendar?${new URLSearchParams({ view: 'screen', org: DEMO.slug, path })}`)).data
  const row = rows.find(candidate => candidate.id === `stay:${stay.booking_id}:current`)
  if (row?.summary !== sleeps.name) throw new StepError(`${path} did not list ${stay.guest_name}'s moved stay at ${sleeps.name}`)
  console.log(`Verified ${BASE}${path}: ${stay.guest_name}, moved partway through the stay, is listed at ${sleeps.name}`)
}

/**
 * The home page's Hero keeps Blawby's product image and its proportions, which a business's Hero editor does not draw, so a save from that
 * editor can be checked to send them back as they were. Only the run that finds them missing adds them; the business's site does not draw them.
 */
async function saveHiddenHeroMedia(organizationId: string) {
  type Block = { id: string; type: string; position: number; data: Record<string, unknown>; media?: Array<{ asset_id: string; slot: string; sort_order?: number }> }
  type Page = { id: string; page_id: string; product_id: string | null; locale: string; path: string; title: string; summary: string | null; page_type: string; recipe: string | null; sort_order: number; blocks: Block[]; document: { updated_at: string } }
  const pages = `/api/editor/organizations/${organizationId}/pages`
  const { pages: listed } = (await call<{ pages: Array<{ id: string; path: string; locale: string }> }>('GET', pages)).data
  const home = listed.find(page => page.path === '/' && page.locale === DEMO.sourceLocale)
  if (!home) throw new StepError('Saltleaf has no home page')
  const read = async () => (await call<{ page: Page }>('GET', `${pages}/${home.id}`)).data.page
  const page = await read()
  const hero = page.blocks.find(block => block.type === 'hero')
  if (!hero) throw new StepError(`${home.path} has no Hero section`)
  if (!hero.media?.some(item => item.slot === 'featured')) {
    const { media } = (await call<{ media: Array<{ id: string; file_name: string }> }>('GET', `/api/editor/organizations/${organizationId}/media?limit=100&kind=image`)).data
    const image = media.find(asset => asset.file_name === 'ao-nang-pool-villa-pool.jpg')
    if (!image) throw new StepError('The villa pool photo is not in the media library')
    const own = (block: Block) => ({ id: block.id, type: block.type, position: block.position, data: block.data,
      media: (block.media ?? []).map(({ asset_id, slot, sort_order }) => ({ asset_id, slot, ...(sort_order === undefined ? {} : { sort_order }) })) })
    const blocks = page.blocks.map(block => block.id !== hero.id ? own(block) : {
      ...own(block), data: { ...block.data, image_ratio: 'portrait', image_position: 'top' }, media: [...own(block).media, { asset_id: image.id, slot: 'featured', sort_order: 0 }],
    })
    await call('PATCH', `${pages}/${home.id}`, { id: page.id, page_id: page.page_id, ...(page.id === page.page_id ? { product_id: page.product_id } : {}), locale: page.locale, path: page.path,
      title: page.title, summary: page.summary ?? '', page_type: page.page_type, recipe: page.recipe || null, sort_order: page.sort_order, blocks, updated_at: page.document.updated_at })
  }
  const saved = (await read()).blocks.find(block => block.id === hero.id)
  if (!saved?.media?.some(item => item.slot === 'featured') || saved.data.image_ratio !== 'portrait') throw new StepError(`${home.path}'s Hero did not keep its product image and proportions`)
  console.log(`Verified ${BASE}/dashboard/${DEMO.slug}/website/pages/${home.id}/sections/${hero.id}: the Hero stores a product image and proportions its editor does not draw`)
}

/** A guest's review kept private reads "Private" on Website › Reviews; the guest reviews below are submitted that way. */
async function verifyPrivateReview() {
  const path = `/dashboard/${DEMO.slug}/website/reviews`
  const { rows } = (await call<CatalogScreenDocument>('GET', contentScreenEndpoint(DEMO.slug, 'reviews'))).data
  const row = rows.find(candidate => candidate.badge?.label === 'Private')
  if (!row) throw new StepError(`${path} lists no review kept private`)
  console.log(`Verified ${BASE}${path}: ${row.label}'s review reads "Private"`)
}

async function organization() {
  type Listed = { organizations: Array<{ id: string; slug: string; member_id: string }> }
  const listed = await call<Listed>('GET', '/api/account/organizations')
  let found: { id: string; slug: string } | undefined = listed.data.organizations.find(row => row.slug === DEMO.slug)
  if (!found) {
    const created = await call<{ id: string; slug: string }>('POST', '/api/auth/organization/create', {
      name: DEMO.name, slug: DEMO.slug, default_currency: DEMO.currency, timezone: DEMO.timezone, keepCurrentActiveOrganization: true,
    })
    console.log(`Created organization ${created.data.id}`)
    found = { id: created.data.id, slug: created.data.slug }
  }
  const active = await call<Listed>('GET', '/api/account/organizations?onboarding_status=active')
  if (!active.data.organizations.some(row => row.id === found.id)) {
    await call('POST', '/api/organizations', { organization_id: found.id, name: DEMO.name, subdomain: DEMO.slug, vertical: 'lodging', source_locale: DEMO.sourceLocale })
    console.log(`Provisioned ${DEMO.slug} as a lodging site`)
  }
  const membership = (await call<Listed>('GET', '/api/account/organizations?onboarding_status=active')).data.organizations.find(row => row.id === found.id)
  if (!membership?.member_id) throw new StepError(`No active membership for ${DEMO.slug}`)
  return membership
}

async function main() {
  await call('POST', '/api/auth/sign-in/email', { email, password, rememberMe: false })
  const org = await organization()
  const q = `org=${encodeURIComponent(org.slug)}`
  console.log(`Organization ${DEMO.name}: ${org.id}`)

  const homes = new Map<string, Home>()
  for (const home of (await call<{ homes: Home[] }>('GET', `/api/dashboard/stay-homes?${q}`)).data.homes) homes.set(home.name, home)
  const createdHomes = new Set<string>()
  for (const spec of HOMES) {
    if (homes.has(spec.name)) continue
    const { data: { home } } = await call<{ home: Home }>('POST', `/api/dashboard/stay-homes?${q}`, {
      idempotency_key: `lodging-demo:${org.id}:${spec.key}`,
      name: spec.name, assigned_member_id: org.member_id, timezone: spec.timezone, address: spec.address, city: spec.city, state: spec.state, country: spec.country, zip_code: spec.zip_code,
      phone: null, email: null, check_in_time: spec.check_in_time, ...(spec.check_in_end_time ? { check_in_end_time: spec.check_in_end_time } : {}), check_out_time: spec.check_out_time,
      max_guests: spec.max_guests, min_nights: spec.min_nights, base_price_minor: spec.base_price_minor,
    }, [201])
    homes.set(spec.name, home)
    createdHomes.add(spec.name)
    console.log(`Added ${spec.name}`)
  }

  for (const spec of HOMES) {
    if (!createdHomes.has(spec.name)) continue
    const home = homes.get(spec.name)!
    await call('PATCH', `/api/dashboard/stay-homes/${home.product_id}?${q}`, {
      description: spec.description, timezone: spec.timezone, check_in_time: spec.check_in_time, ...(spec.check_in_end_time ? { check_in_end_time: spec.check_in_end_time } : {}), check_out_time: spec.check_out_time,
      max_guests: spec.max_guests, min_nights: spec.min_nights, base_price_minor: spec.base_price_minor,
      address: { address: spec.address, city: spec.city, state: spec.state, country: spec.country, zip_code: spec.zip_code },
      property_type_group: spec.property_type_group, property_type: spec.property_type, bedrooms: spec.bedrooms, beds: spec.beds, bathrooms: spec.bathrooms, amenities: spec.amenities,
      cancellation_policy: spec.cancellation_policy, check_in_method: spec.check_in_method, check_in_instructions: spec.check_in_instructions,
      checkout_instructions: [{ task: 'gather_towels', details: null }, { task: 'turn_off', details: 'Air conditioning and lights' }, { task: 'lock_up', details: null }],
    })
    if (spec === HOMES[2]) continue
    const start = today(spec.timezone)
    const end = addDays(start, CALENDAR_DAYS)
    const nights = (body: Record<string, unknown>) => call('PUT', `/api/dashboard/stay-homes/${home.product_id}/nights?${q}`, body)
    // Friday and Saturday nights cost more for the next six months, starting
    // with this weekend's Saturday when the reset runs on one.
    const friday = addDays(start, -((new Date(`${start}T00:00:00Z`).getUTCDay() + 2) % 7))
    for (let week = 0; week < WEEKEND_WEEKS; week++) {
      const weekend = addDays(friday, week * 7)
      const from = weekend < start ? start : weekend
      const to = addDays(weekend, 2)
      if (from < to) await nights({ from, to, price_minor: spec.weekend_price_minor })
    }
    // Every year-end holiday in the window, the current one included: a higher
    // price and a five-night minimum on arrival.
    for (let year = Number(start.slice(0, 4)) - 1; year <= Number(end.slice(0, 4)); year++) {
      const from = `${year}-12-20` < start ? start : `${year}-12-20`
      const to = `${year + 1}-01-03` > end ? end : `${year + 1}-01-03`
      if (from < to) await nights({ from, to, price_minor: spec.holiday_price_minor, min_stay_arrival: 5 })
    }
    for (const [from, to] of spec.blocked) await nights({ from: addDays(start, from), to: addDays(start, to), closed: true })
    console.log(`Reset ${spec.name}: ${start} to ${end}, weekends ${spec.weekend_price_minor / 100}, holidays ${spec.holiday_price_minor / 100}, ${spec.blocked.length} blocked run(s)`)
  }

  const [studio, villa, unlisted] = HOMES
  for (const [spec, rooms] of [[studio, STUDIO_ROOMS], [villa, VILLA_ROOMS]] as const) {
    const id = homes.get(spec.name)!.product_id
    const path = `/api/dashboard/stay-homes/${id}`
    const { home } = (await call<{ home: Home }>('GET', `${path}?${q}`)).data
    if (home.airbnb_listings.length) throw new StepError(`${home.name} has Airbnb listings. Review its demo configuration before refreshing it.`)
    if (!home.published && createdHomes.has(spec.name)) await call('PATCH', `${path}?${q}`, { published: true })
    if (spec === studio) {
      await call('PATCH', `${path}?${q}`, {
        calendar_rules: { ...home.calendar_rules, pricing_rules: [...(home.calendar_rules?.pricing_rules ?? []).filter(rule => rule.rule_type !== 'STAYED_AT_LEAST_X_DAYS' || rule.threshold_one !== 28), { rule_type: 'STAYED_AT_LEAST_X_DAYS', threshold_one: 28, price_change: 20 }] },
        amenities: [...new Set([...home.amenities, ...spec.amenities])],
      })
      const productPath = `/api/editor/organizations/${org.id}/products/${id}`
      const product = (await call<{ product: { updated_at: string; agreement: unknown } }>('GET', productPath)).data.product
      await call('PATCH', productPath, { updated_at: product.updated_at, stay: { deposit_minor: 100_000 } })
      const savedDeposit = (await call<{ product: { stay: { deposit_minor: number } } }>('GET', productPath)).data.product.stay.deposit_minor
      if (savedDeposit !== 100_000) throw new StepError('Studio security deposit was not saved')
      const previousAgreement = (await call<{ text: string | null }>('GET', `/api/editor/organizations/${org.id}/products/${id}/agreement-template`)).data
      const createLease = previousAgreement.text === null && !product.agreement
      if (createLease) await call('PUT', `/api/editor/organizations/${org.id}/products/${id}/agreement-template`, {
        text: '# Residential lease\n\n{{business_name}} rents {{offering}} at {{address}} to {{client_name}} from {{start_date}} to {{end_date}}.\n\nRent: {{price}}. Security deposit: {{deposit}}.\n\nThe tenant agrees to the home’s published house rules. Cancellation terms: {{cancellation_policy}}.',
      })
      const refreshed = (await call<{ home: Home & { deposit_minor: number } }>('GET', `${path}?${q}`)).data.home
      if (!refreshed.amenities.includes('long_term_stays_allowed') || !refreshed.calendar_rules?.pricing_rules?.some(rule => rule.rule_type === 'STAYED_AT_LEAST_X_DAYS' && rule.threshold_one === 28 && rule.price_change === 20)) throw new StepError('Studio financial settings were not saved')
      const agreement = (await call<{ text: string | null }>('GET', `/api/editor/organizations/${org.id}/products/${id}/agreement-template`)).data
      if (createLease ? !agreement.text?.includes('# Residential lease') : agreement.text !== previousAgreement.text) throw new StepError('Studio lease template was not saved')
    }
    await saveRooms(path, q, home, rooms)
    if (spec !== villa) continue
    if (!home.restricted_checkin_weekdays.includes(3)) {
      await call('PUT', `/api/editor/organizations/${org.id}/products/${id}/booking`, {
        restricted_checkin_weekdays: [...home.restricted_checkin_weekdays, 3],
      })
    }
    const { home: saved } = (await call<{ home: Home }>('GET', `${path}?${q}`)).data
    if (!saved.restricted_checkin_weekdays.includes(3)) throw new StepError(`${saved.name} did not save its Wednesday check-in restriction`)
    const day = today(saved.timezone)
    const { homes: calendar } = (await call<{ homes: Array<{ nights: Array<{ date: string; booking_id: string | null }> }> }>('GET',
      `/api/dashboard/bookings/calendar?${q}&unit=nights&product_id=${id}&from=${day}&to=${addDays(day, 42)}`)).data
    const wednesday = calendar[0]?.nights.find(night => !night.booking_id && new Date(`${night.date}T00:00:00Z`).getUTCDay() === 3)?.date
    if (!wednesday) throw new StepError(`No free Wednesday in ${saved.name}'s next six weeks`)
    const selection = new URLSearchParams({ product_ids: JSON.stringify([id]), from: wednesday, to: addDays(wednesday, 1) })
    const { intro } = (await call<{ intro?: { rows: Array<{ id: string; summary: string }> } }>('GET',
      `/api/dashboard/stay-homes/nights?${q}&${selection}&concern=arrival`)).data
    if (!intro?.rows.some(row => row.id === `closed_to_arrival:${id}` && row.summary === 'Not allowed · weekly rule · Wed')) {
      throw new StepError(`Calendar did not show ${saved.name}'s Wednesday restriction on ${wednesday}`)
    }
    console.log(`Verified ${BASE}/dashboard/${DEMO.slug}/calendar/nights/arrival?view=homes&${selection}`)
  }

  const { home } = (await call<{ home: Home }>('GET', `/api/dashboard/stay-homes/${homes.get(unlisted.name)!.product_id}?${q}`)).data
  if (home.published || home.airbnb_listings.length) throw new StepError(`${home.name} must be an unlisted, unmapped demo home`)
  const day = today(home.timezone)
  const { homes: grid } = (await call<{ homes: Array<{ home: Pick<Home, 'product_id'>; status_label?: string }> }>('GET',
    `/api/dashboard/bookings/calendar?${q}&unit=nights&from=${day}&to=${addDays(day, 1)}`)).data
  const status = grid.find(row => row.home.product_id === home.product_id)?.status_label
  if (!status) throw new StepError(`${home.name} did not show its publication status in All Homes`)
  console.log(`Verified ${home.name}: unpublished, shown as “${status}” in All Homes`)
  await saveTurnover(home, q)
  await saveMapPin(homes.get(studio.name)!, q)
  await saveMinimumGap(homes.get(villa.name)!, q)
  await saveQuickReplies(home, q)
  if (values.staging) {
    await saveWelcomeDraft(home, q)
    await saveMapPin(homes.get(villa.name)!, q, { latitude: 8.0326, longitude: 98.8225 })
    await saveTeamConversation(org.id, org.member_id, q)
    const cleaner = await saveCleaner(org.id, HOMES.map(spec => homes.get(spec.name)!.product_id), q)
    await saveRequiredPhotoChecklist(home, org.id, cleaner, q)
    await saveEarningsHistory(home, q)
    await saveMovedStay([homes.get(studio.name)!, homes.get(villa.name)!], q)
    await saveHiddenHeroMedia(org.id)
    await saveFirstMenuWorkspace()
    await renameWalkLeftovers(org.id)
  }
  await saveGuestReviews(org.id, HOMES.map(spec => homes.get(spec.name)!.product_id))
  if (values.staging) await verifyPrivateReview()
  console.log(`Site: ${TARGET.site}`)
}

try {
  await main()
} catch (error) {
  // A step that cannot go on says which and why; the script is safe to run again.
  if (!(error instanceof StepError)) throw error
  console.error(error.message)
  process.exitCode = 1
}
