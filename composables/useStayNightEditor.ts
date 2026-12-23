import { platformText } from '~/shared/platform-locales'
import type { StayHome, StayNight } from '~/server/domain/stays'
import type { PlaceDay, PlaceKind } from '~/server/domain/places'
import type { CurrencyCode } from '~/shared/currencies'
import { MAX_STAY_NIGHTS, NIGHT_PRICE_CHANGE_PERCENT, changeNightPrice, resolveStayNightPolicy } from '~/shared/bookings'
import { majorAmountToMinor, minorAmountToMajor } from '~/shared/prices'
import { addLocalDays, isValidCalendarDate } from '~/utils/timezone'
import { getErrorMessage } from '~/utils/errors'

export type NightConcern = 'summary' | 'price' | 'custom' | 'minimum' | 'maximum' | 'arrival' | 'reset'
export type NightEditField = 'price_minor' | 'price_change_percent' | 'min_stay_arrival' | 'max_stay' | 'closed_to_arrival' | 'closed_to_departure'
export type NightDraft = Record<NightEditField, string>
export type NightPriceMode = 'set' | 'percent'
export type NightPatch = Record<string, boolean | number | null>
export type NightEditorHome = Pick<StayHome, 'product_id' | 'name' | 'internal_name' | 'timezone' | 'currency' | 'base_price_minor' | 'min_nights' | 'calendar_rules'>

/** One unit a calendar selection edits: a night at a home, or a day at a restaurant location or an offering. */
export interface CalendarSlot { date: string; closed: boolean }
/** One row's part of a selection: every selected slot as last read, before weekdays narrow them and held slots drop out. */
export interface EditorTarget<R extends { name: string }, S extends CalendarSlot> { home: R; nights: S[] }
/** The rows' names for the panel: "4 nights" at "homes", or "4 dates" at "places". */
export interface EditorNouns { unit: string; units: string; row: string; rows: string }

/**
 * What a row source is: how to tell its rows apart, which slots a guest or
 * the hours hold, what one write changes and what each slot reads after it.
 * Nights at homes take prices and stay rules; days at places take only open or block.
 */
export interface EditorSource<R extends { name: string }, S extends CalendarSlot> {
  id: (row: R) => string
  /** A slot held by a guest or the hours: shown, never written. */
  held: (slot: S) => boolean
  /** What a slot reads as: "Reserved", "Blocked by you", "Available". */
  label: (slot: S) => string
  /** Why the selected held slots cannot change, when nothing else is selected. */
  heldExplanation: (booked: S[]) => string
  /** The line under a write's reach: what the held slots keep. */
  heldLine: (booked: S[]) => string
  /** One write for one run of slots at one row; the server narrows it to the weekdays. */
  write: (row: R, range: { from: string; to: string }, weekdays: number[] | null, patch: NightPatch) => Promise<void>
  /** What a chosen slot reads after the patch; the refresh is checked against it. */
  expected: (row: R, before: S, patch: NightPatch) => Partial<S>
  nouns: EditorNouns
  pricing: boolean
}

const nullableAmount = (value: unknown) => value === null || typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const nullableRule = (value: unknown) => value === null || typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
const nullableText = (value: unknown) => value === null || typeof value === 'string'

/** A night as both calendars and the nights write return it. */
export function isStayNight(item: unknown): item is StayNight {
  return isRecord(item) && isValidCalendarDate(item.date)
    && typeof item.available === 'boolean' && typeof item.closed === 'boolean' && nullableText(item.booking_id) && nullableAmount(item.price_minor)
    && typeof item.min_stay_arrival === 'number' && nullableRule(item.min_stay_arrival) && nullableRule(item.max_stay)
    && typeof item.closed_to_arrival === 'boolean' && typeof item.closed_to_departure === 'boolean'
    && [null, 'host', 'import'].includes(item.source as string | null)
    && (item.channel === null || isRecord(item.channel) && ['pending', 'pushed', 'needs_review'].includes(String(item.channel.state)) && nullableText(item.channel.detail))
}

/** A place's day as the places calendar and the dates write return it. */
export function isPlaceDay(item: unknown): item is PlaceDay {
  return isRecord(item) && isValidCalendarDate(item.date) && typeof item.closed === 'boolean'
    && (item.held === null || isRecord(item.held) && ['booked', 'hours', 'inactive', 'unscheduled'].includes(String(item.held.kind)) && typeof item.held.text === 'string')
    && typeof item.booked === 'number' && Number.isInteger(item.booked) && item.booked >= 0
    && (item.free === null || typeof item.free === 'number' && Number.isInteger(item.free) && item.free >= 0)
    && (item.places_left === null || typeof item.places_left === 'number' && Number.isInteger(item.places_left) && item.places_left >= 0)
}

export const isBookedNight = (night: StayNight) => night.booking_id !== null

/** 0 Sunday to 6 Saturday, as the nights write reads weekdays. */
export const nightWeekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay()

/** The mark a night carries while the channel has not confirmed it: sending, or refused and needing review. Received nights carry none. */
export const CHANNEL_MARKS = { pending: 'i-lucide-arrow-up', needs_review: 'i-lucide-triangle-alert' } as const

/** A night the channel has not confirmed: still queued for it, or refused and needing review. */
export const channelNote = (night: StayNight, locale: string) => night.channel?.state === 'needs_review' ? night.channel.detail
  : night.channel?.state === 'pending' ? platformText(locale, 'cms_metadata.stay.not_on_the_channel_yet_detail', { detail: night.channel.detail ?? platformText(locale, 'cms_metadata.stay.waiting_to_be_sent') }) : null

export const nightMinimumLabel = (nights: number, locale: string) => platformText(locale, 'cms_metadata.stay.minimum_stay_count_night_minimum_stay_count_nights', { count: nights })

const SETTINGS = ['closed', 'price_minor', 'min_stay_arrival', 'max_stay', 'closed_to_arrival', 'closed_to_departure'] as const

/** Nights at homes: the one nights write per run, which also pushes to the channel. */
export function stayNightSource(api: ReturnType<typeof useDashboardApi>, signal: AbortSignal, locale: () => string, locationId?: string): EditorSource<NightEditorHome, StayNight> {
  const text = (key: string, values?: Record<string, string | number>) => platformText(locale(), key, values)
  return {
    id: home => home.product_id,
    held: isBookedNight,
    label: night => night.booking_id ? text('cms_metadata.stay.reserved') : night.closed ? text('cms_metadata.stay.blocked_by_you') : night.available ? text('cms.available') : text('cms.unavailable'),
    heldExplanation: () => text('cms_metadata.stay.booked_nights_belong_to_their_reservations_open_the_stay_to_manage_it'),
    heldLine: booked => text('cms_metadata.stay.count_booked_night_is_left_out_count_booked_nights_are_left_out', { count: booked.length }),
    async write(home, range, weekdays, patch) {
      await api(`/api/dashboard/stay-homes/${encodeURIComponent(home.product_id)}/nights`, {
        method: 'PUT', query: { location_id: locationId }, body: { ...range, ...(weekdays ? { weekdays } : {}), ...patch }, signal,
        validate: (value): value is { nights: StayNight[]; channel_push: unknown } => isRecord(value) && isRecord(value.home) && value.home.product_id === home.product_id
          && Array.isArray(value.nights) && value.nights.every(isStayNight) && Object.hasOwn(value, 'channel_push'),
      })
    },
    expected(home, before, patch) {
      const listing = resolveStayNightPolicy(home, before.date)
      if (patch.reset) return { source: null, closed: false, ...listing, max_stay: null, closed_to_arrival: false, closed_to_departure: false }
      const { price_change_percent: percent, ...settings } = patch
      return {
        ...settings,
        ...(settings.price_minor === null ? { price_minor: listing.price_minor } : {}),
        ...(settings.min_stay_arrival === null ? { min_stay_arrival: listing.min_stay_arrival } : {}),
        ...(typeof percent === 'number' && before.price_minor !== null ? { price_minor: changeNightPrice(before.price_minor, percent) } : {}),
      }
    },
    get nouns() { return { unit: text('cms.night'), units: text('cms.nights'), row: text('cms.home_4ea140'), rows: text('cms.homes_cd6688') } },
    pricing: true,
  }
}

export type PlaceRow = { kind: PlaceKind; id: string; name: string }

/** Days at places: the one dates write per run, which blocks a location's days or an offering's unclaimed sessions. */
export function placeDaySource(api: ReturnType<typeof useDashboardApi>, signal: AbortSignal, locale: () => string): EditorSource<PlaceRow, PlaceDay> {
  const text = (key: string, values?: Record<string, string | number>) => platformText(locale(), key, values)
  return {
    id: place => `${place.kind}:${place.id}`,
    held: day => day.held !== null,
    label: day => day.held?.kind === 'booked' ? text('cms_metadata.stay.booked') : day.held?.kind === 'inactive' ? text('cms_metadata.stay.inactive') : day.held?.kind === 'hours' ? text('cms_metadata.stay.outside_opening_hours') : day.held?.kind === 'unscheduled' ? text('cms_metadata.stay.no_scheduled_times') : day.closed ? text('cms_metadata.stay.blocked_by_you') : text('cms.available'),
    heldExplanation: booked => booked.some(day => day.held?.kind === 'booked')
      ? text('cms_metadata.stay.booked_dates_belong_to_their_reservations_and_bookings_open_the_day_to_manage_them')
      : booked.some(day => day.held?.kind === 'inactive') ? text('cms_metadata.stay.these_places_are_inactive_activate_them_before_opening_dates')
        : booked.some(day => day.held?.kind === 'unscheduled') ? text('cms_metadata.stay.these_dates_have_no_scheduled_times_add_times_before_opening_them')
          : text('cms_metadata.stay.these_dates_are_outside_opening_hours_change_the_hours_to_open_them'),
    heldLine: booked => text('cms_metadata.stay.count_held_date_is_left_out_reservations_and_bookings_keep_their_dates_count_held_dates_are_left_out', { count: booked.length }),
    async write(place, range, weekdays, patch) {
      if (typeof patch.closed !== 'boolean' || Object.keys(patch).length !== 1) throw new Error(text('cms_metadata.stay.places_take_only_open_or_block'))
      await api(`/api/dashboard/places/${place.kind}/${encodeURIComponent(place.id)}/dates`, {
        method: 'PUT', body: { ...range, ...(weekdays ? { weekdays } : {}), closed: patch.closed }, signal,
        validate: (value): value is { place: PlaceRow; days: PlaceDay[] } => isRecord(value) && isRecord(value.place) && value.place.id === place.id && value.place.kind === place.kind && Array.isArray(value.days) && value.days.every(isPlaceDay),
      })
    },
    expected: (_place, _before, patch) => ({ closed: patch.closed === true }),
    get nouns() { return { unit: text('cms_metadata.stay.date'), units: text('cms_metadata.stay.dates'), row: text('cms.place'), rows: text('cms.places_a48fcb') } },
    pricing: false,
  }
}

/**
 * The night inspector's model, one for every calendar that edits slots: a
 * home's own calendar selects nights at one home, the multi-calendar the same
 * nights at several homes, and the places grid the same days at several
 * places. Each row is one write per run of slots, so each row's change
 * succeeds or fails on its own.
 */
export function useStayNightEditor<R extends { name: string }, S extends CalendarSlot>(options: {
  source: (api: ReturnType<typeof useDashboardApi>, signal: AbortSignal, locale: () => string) => EditorSource<R, S>
  targets: ComputedRef<EditorTarget<R, S>[]>
  weekdays: Ref<number[] | null>
  firstEditableNight?: (home: R, now: Date) => string
  manage: () => boolean
  loading: () => boolean
  /** Reads the calendar again; the targets then hold what was saved. */
  refresh: () => Promise<void>
  orgSlug: string
}) {
  const { locale } = useI18n()
  const text = (key: string, values?: Record<string, string | number>) => platformText(locale.value, key, values)
  const api = useDashboardApi(computed(() => ({ orgSlug: options.orgSlug })))
  const mutation = new AbortController()
  onScopeDispose(() => mutation.abort())
  const source = options.source(api, mutation.signal, () => locale.value)
  const concern = ref<NightConcern>('summary')
  const busy = ref(false)
  const errorMessage = shallowRef<(() => string) | null>(null)
  const resultMessage = shallowRef<(() => string) | null>(null)
  const error = computed({ get: () => errorMessage.value?.() ?? '', set: (value: string) => { errorMessage.value = value ? () => value : null } })
  const result = computed(() => resultMessage.value?.() ?? '')
  const priceMode = ref<NightPriceMode>('set')
  const draft = reactive<NightDraft>({ price_minor: '', price_change_percent: '', min_stay_arrival: '', max_stay: '', closed_to_arrival: 'keep', closed_to_departure: 'keep' })
  const dirtyFields = ref<NightEditField[]>([])

  const onWeekday = (date: string) => !options.weekdays.value || options.weekdays.value.includes(nightWeekday(date))
  const chosen = (slot: S) => onWeekday(slot.date) && !source.held(slot)
  /** The slots a save writes; held slots and other weekdays are left out. */
  const nights = computed(() => options.targets.value.flatMap(target => target.nights.filter(chosen)))
  /** The selected slots that are held, which the inspector shows and never writes. */
  const booked = computed(() => options.targets.value.flatMap(target => target.nights.filter(slot => onWeekday(slot.date) && source.held(slot))))
  /** Every selected date, at any row. */
  const dates = computed(() => [...new Set(options.targets.value.flatMap(target => target.nights.map(slot => slot.date)))].sort())
  const rangeWeekdays = computed(() => [...new Set(options.targets.value.flatMap(target => target.nights.map(slot => nightWeekday(slot.date))))].sort())
  const homes = computed(() => options.targets.value.map(target => target.home))
  const stayNights = computed(() => nights.value.filter((slot): slot is S & StayNight => isStayNight(slot)))
  const stayHomes = computed(() => homes.value.filter((home): home is R & NightEditorHome => source.pricing && isRecord(home) && 'currency' in home))
  const currency = computed<CurrencyCode | null>(() => source.pricing && stayHomes.value.every(home => home.currency === stayHomes.value[0]?.currency) ? stayHomes.value[0]?.currency ?? null : null)
  const notice = computed(() => [...new Set(stayNights.value.flatMap(night => channelNote(night, locale.value) ?? []))].join(' '))

  function edit(value: NightConcern) {
    concern.value = value
    dirtyFields.value = []
    priceMode.value = currency.value ? 'set' : 'percent'
    resultMessage.value = null
    for (const field of Object.keys(draft) as NightEditField[]) {
      const first = field === 'price_change_percent' ? undefined : stayNights.value[0]?.[field]
      const same = stayNights.value.length === nights.value.length && stayNights.value.every(night => field !== 'price_change_percent' && night[field] === first)
      draft[field] = field === 'closed_to_arrival' || field === 'closed_to_departure' ? 'keep'
        : same && typeof first === 'number' ? field === 'price_minor' ? currency.value ? minorAmountToMajor(first, currency.value) : '' : String(first) : ''
    }
    errorMessage.value = null
  }
  function setField(field: NightEditField, value: string) {
    draft[field] = value
    if (!dirtyFields.value.includes(field)) dirtyFields.value.push(field)
  }
  function setPriceMode(mode: NightPriceMode) { priceMode.value = mode }

  /** What each slot reads after the patch: a chosen slot takes it, every other slot keeps what it had. */
  function expected(home: R, before: S, patch: NightPatch): Partial<S> {
    if (!chosen(before)) return Object.fromEntries(SETTINGS.filter(field => field in before).map(field => [field, before[field as keyof S]])) as Partial<S>
    return source.expected(home, before, patch)
  }

  /** Each row's runs of free slots in date order: one write each, with the weekdays narrowing it on the server. */
  function runs(target: EditorTarget<R, S>) {
    const free = target.nights.filter(slot => !source.held(slot)).map(slot => slot.date).sort()
    const ranges: { from: string; to: string }[] = []
    for (const date of free) {
      const last = ranges.at(-1)
      if (last?.to === date) last.to = addLocalDays(date, 1)
      else ranges.push({ from: date, to: addLocalDays(date, 1) })
    }
    return ranges.filter(range => target.nights.some(slot => slot.date >= range.from && slot.date < range.to && chosen(slot)))
  }

  /** Every row is written, one after another; a row that fails does not stop the others. */
  async function write(patch: NightPatch) {
    const targets = options.targets.value
    if (busy.value || !options.manage() || !nights.value.length) return
    const now = new Date()
    const firstEditableNight = options.firstEditableNight
    if (firstEditableNight && targets.some(({ home, nights }) => {
      const firstNight = firstEditableNight(home, now)
      return nights.some(night => chosen(night) && night.date < firstNight)
    })) {
      errorMessage.value = () => text(targets.length > 1 ? 'cms.choose_today_or_a_future_night_in_the_selected_homes_timezones' : 'cms.choose_today_or_a_future_night_in_the_home_s_timezone')
      return
    }
    busy.value = true
    errorMessage.value = null
    resultMessage.value = null
    const failures: { home: R; message: () => string }[] = []
    const saved: EditorTarget<R, S>[] = []
    let savedSlots = 0
    const attempted = targets.flatMap((target) => {
      const ranges = runs(target)
      return ranges.length ? [{ target, ranges }] : []
    })
    for (const { target, ranges } of attempted) {
      try {
        for (const range of ranges) {
          await source.write(target.home, range, options.weekdays.value, patch)
          savedSlots += target.nights.filter(slot => slot.date >= range.from && slot.date < range.to && chosen(slot)).length
        }
        saved.push({ home: target.home, nights: target.nights })
      } catch (cause) {
        if (mutation.signal.aborted) return
        failures.push({ home: target.home, message: () => getErrorMessage(cause, source.pricing ? text('cms_metadata.stay.the_nights_could_not_be_saved') : text('cms_metadata.stay.the_dates_could_not_be_saved')) })
      }
    }
    try {
      await options.refresh()
      const after = new Map(options.targets.value.map(target => [source.id(target.home), new Map(target.nights.map(slot => [slot.date, slot]))]))
      for (const { home, nights: previous } of saved) {
        const mismatch = previous.some((slot) => {
          const read = after.get(source.id(home))?.get(slot.date)
          return !read || Object.entries(expected(home, slot, patch)).some(([field, value]) => read[field as keyof S] !== value)
        })
        if (mismatch) failures.push({ home, message: () => text('cms_metadata.stay.the_saved_calendar_does_not_match_the_selected_settings_review_the_calendar_before_making_another_ch') })
      }
    } catch (readError) {
      const message = () => getErrorMessage(readError, text('cms_metadata.stay.the_saved_calendar_could_not_be_read_back'))
      for (const { home } of saved) failures.push({ home, message })
    }
    const rows = attempted.length
    if (!failures.length) edit('summary')
    const synced = failures.length ? [] : stayNights.value.filter(night => night.channel)
    if (synced.length) {
      const state = (value: 'pending' | 'needs_review') => synced.filter(night => night.channel!.state === value).length
      const received = synced.filter(night => night.channel!.state === 'pushed').length
      const pending = state('pending')
      const review = state('needs_review')
      resultMessage.value = () => text('cms_metadata.stay.airbnb_received_received_pending_sending_review_need_review', { received, pending, review })
    }
    if (failures.length && 'price_change_percent' in patch) {
      // A failed home may still have committed its nights (a refused channel push), so the percent is not offered again.
      dirtyFields.value = dirtyFields.value.filter(field => field !== 'price_change_percent')
      draft.price_change_percent = ''
    }
    if (failures.length) {
      const savedRows = rows - new Set(failures.map(failure => source.id(failure.home))).size
      const totalSlots = nights.value.length
      errorMessage.value = () => {
        const details = failures.map(failure => `${rows > 1 ? `${'internal_name' in failure.home ? failure.home.internal_name : failure.home.name}: ` : ''}${failure.message()}`).join(' ')
        const summary = rows > 1
          ? text(source.pricing ? 'cms_metadata.stay.saved_of_total_homes_saved' : 'cms_metadata.stay.saved_of_total_places_saved', { saved: savedRows, total: rows })
          : savedSlots ? text(source.pricing ? 'cms_metadata.stay.saved_of_total_nights_saved' : 'cms_metadata.stay.saved_of_total_dates_saved', { saved: savedSlots, total: totalSlots }) : ''
        return [summary, details].filter(Boolean).join(' ')
      }
    }
    busy.value = false
  }

  async function save() {
    if (concern.value === 'reset') { await write({ reset: true }); return }
    const patch: NightPatch = {}
    try {
      for (const field of dirtyFields.value) {
        const value = draft[field].trim()
        if (field === 'price_minor' && priceMode.value === 'percent' || field === 'price_change_percent' && priceMode.value === 'set') continue
        if (field === 'closed_to_arrival' || field === 'closed_to_departure') {
          if (value !== 'keep') patch[field] = value === 'block'
        } else if (field === 'price_change_percent') {
          const percent = Number(value)
          if (!Number.isInteger(percent) || percent === 0 || Math.abs(percent) > NIGHT_PRICE_CHANGE_PERCENT) { errorMessage.value = () => text('cms_metadata.stay.change_prices_by_a_whole_percent_from_limit_to_limit_other_than_0', { limit: NIGHT_PRICE_CHANGE_PERCENT }); return }
          patch[field] = percent
        } else if (!value) patch[field] = null
        else if (field === 'price_minor') {
          if (!currency.value) { errorMessage.value = () => text('cms_metadata.stay.homes_use_different_currencies_use_adjust_by_percentage'); return }
          patch[field] = majorAmountToMinor(value, currency.value)
        } else {
          const count = Number(value)
          if (field === 'min_stay_arrival' && (!Number.isInteger(count) || count < 1)) { errorMessage.value = () => text('cms_metadata.stay.minimum_nights_must_be_at_least_1'); return }
          if (!Number.isInteger(count) || count < 1 || count > MAX_STAY_NIGHTS) { errorMessage.value = () => text('cms_metadata.stay.nightly_stay_overrides_must_be_whole_numbers_from_1_to_limit', { limit: MAX_STAY_NIGHTS }); return }
          patch[field] = count
        }
      }
      if (!Object.keys(patch).length) { errorMessage.value = () => text('cms_metadata.stay.choose_a_setting_to_change'); return }
      await write(patch)
    } catch (cause) { errorMessage.value = () => getErrorMessage(cause, text('cms_metadata.stay.check_the_night_settings')) }
  }

  const inspector = computed(() => ({
    orgSlug: options.orgSlug, homes: stayHomes.value, currency: currency.value, nights: nights.value, booked: booked.value, dates: dates.value, rangeWeekdays: rangeWeekdays.value, weekdays: options.weekdays.value,
    manage: options.manage(), busy: busy.value || options.loading(), error: error.value, notice: notice.value, result: result.value,
    concern: concern.value, draft, priceMode: priceMode.value, dirty: dirtyFields.value.length > 0,
    nouns: source.nouns, pricing: source.pricing,
    labels: nights.value.length ? nights.value.map(source.label) : booked.value.map(source.label),
    heldExplanation: nights.value.length ? '' : source.heldExplanation(booked.value),
    heldLine: booked.value.length && nights.value.length ? source.heldLine(booked.value) : '',
  }))
  const listeners = { edit, cancel: () => edit('summary'), field: setField, priceMode: setPriceMode, patch: write, save }
  return { concern, busy, error, result, nights, booked, inspector, listeners, edit, write }
}
