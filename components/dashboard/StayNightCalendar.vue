<template>
  <DashboardIndexPanel id="stay-night-calendar" :title="bulk ? $t('cms.edit_selected_nights') : homeOption?.internal_name ?? $t('cms.calendar')" fill>
    <template #right>
      <div class="flex w-[calc(100vw-2rem)] flex-wrap items-center gap-2 sm:w-auto">
        <!-- One home's nights go back to every home's calendar. -->
        <UButton :label="$t('cms.calendar')" icon="i-lucide-arrow-left" color="neutral" variant="outline" :to="`/dashboard/${route.params.org_slug}/calendar`" :disabled="busy" />
        <UButton v-if="manage && !bulk" :label="$t('cms.add_stay')" icon="i-lucide-plus" :to="addStayTo" :disabled="busy || Boolean(level.child.value)" />
        <UButton v-if="data && level.mode.value === 'index'" :label="$t('cms.select_nights')" color="neutral" variant="outline" class="hidden sm:inline-flex" :disabled="busy" @click="openDates" />
        <UDropdownMenu :items="viewItems" :content="{ align: 'end' }">
          <UButton :icon="views[view].icon" color="neutral" variant="soft" square :aria-label="$t('cms.view_value_1', { value_1: views[view].label })" :disabled="busy" />
        </UDropdownMenu>
      </div>
    </template>
    <UAlert v-if="offeringsError" class="m-6" color="error" variant="soft" :title="$t('cms.offerings_could_not_be_loaded')" :description="offeringsError" />
    <UAlert v-if="initialError" class="m-6" color="error" variant="soft" :title="$t('cms.the_nightly_calendar_could_not_be_loaded')" :description="initialError" />
    <div v-else class="min-h-0 flex-1" :class="level.mode.value === 'index' ? 'lg:grid lg:grid-cols-[minmax(0,7fr)_minmax(18rem,3fr)]' : undefined">
      <div class="min-w-0 overflow-y-auto px-4 pb-24 sm:px-6 lg:pb-8" :aria-busy="status === 'pending'">
        <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div v-if="data" class="w-full sm:w-auto">
            <p class="text-sm text-muted">{{ data.home.timezone }} · {{ data.home.currency }}</p>
            <StayNightMinimum :nights="data.home.min_nights" is-default />
          </div>
          <div class="flex gap-2">
            <UButton v-if="data && level.mode.value === 'index'" :label="$t('cms.select_nights')" color="neutral" variant="outline" class="sm:hidden" :disabled="busy" @click="openDates" />
            <UButton :label="$t('cms.today')" color="neutral" variant="outline" :disabled="busy" @click="goToToday" />
          </div>
        </div>
        <UAlert v-if="error" class="mb-4" color="error" variant="soft" :description="getErrorMessage(error, $t('cms.calendar_request_failed'))" />
        <UAlert v-if="writeError && !selectedNights.length" class="mb-4" color="error" variant="soft" :description="writeError" />
        <UCalendar
          v-if="view === 'month'"
          v-model="selectedDates"
          :placeholder="placeholder"
          multiple
          :min-value="currentDay ?? undefined"
          :year-controls="false"
          :view-control="false"
          :week-starts-on="0"
          weekday-format="short"
          color="neutral"
          :disabled="busy || status === 'pending'"
          :ui="calendarUi"
          class="w-full"
          @update:placeholder="changeMonth"
        >
          <template #heading="{ value }"><span class="block text-left text-3xl font-semibold text-highlighted">{{ value }}</span></template>
          <template #day="{ day }">
            <span
              class="flex size-full flex-col justify-between overflow-hidden rounded-2xl p-1 sm:p-3"
              :class="selected(day) ? 'bg-inverted text-inverted' : night(day)?.available === false ? 'bg-muted text-muted' : 'bg-default text-highlighted'"
              :data-testid="`stay-night-${day.toString()}`"
              :title="nightTitle(day)"
              v-night-minimum-description="night(day)?.min_stay_arrival"
            >
              <span class="flex items-center justify-between gap-1">
                <span class="block text-sm sm:text-base" :class="night(day)?.available === false ? 'line-through' : ''">{{ day.day }}</span>
                <UIcon v-if="channelState(day)" :name="CHANNEL_MARKS[channelState(day)!]" class="size-3.5 shrink-0" :class="channelState(day) === 'pending' ? 'text-muted' : 'text-warning'" :data-testid="`stay-night-channel-${channelState(day)}`" aria-hidden="true" />
              </span>
              <StayNightMinimum v-if="data && night(day) && night(day)!.min_stay_arrival !== data.home.min_nights" :nights="night(day)!.min_stay_arrival" />
              <span v-if="night(day)?.booking_id" class="hidden truncate text-xs sm:block">{{ stayLabel(day) }}</span>
              <span class="block break-all text-[10px] leading-tight tabular-nums sm:hidden">{{ night(day) ? night(day)!.price_minor === null ? $t('cms.no_price') : compactMoney(night(day)!.price_minor!) : '…' }}</span>
              <span class="hidden truncate text-sm sm:block">{{ night(day) ? night(day)!.price_minor === null ? $t('cms.no_price') : money(night(day)!.price_minor!) : '…' }}</span>
            </span>
          </template>
        </UCalendar>
        <template v-else>
          <header class="mb-6 flex items-center justify-between gap-3">
            <h2 class="text-3xl font-semibold text-highlighted">{{ placeholder?.year }}</h2>
            <div class="flex gap-1">
              <UButton icon="i-lucide-chevron-left" :aria-label="$t('cms.previous_year')" color="neutral" variant="ghost" square :disabled="busy" @click="stepYear(-1)" />
              <UButton icon="i-lucide-chevron-right" :aria-label="$t('cms.next_year')" color="neutral" variant="ghost" square :disabled="busy" @click="stepYear(1)" />
            </div>
          </header>
          <div v-if="view === 'year'" class="grid gap-8 sm:grid-cols-2 xl:grid-cols-3">
            <UCalendar
              v-for="month in yearMonths"
              :key="month.toString()"
              :placeholder="month"
              :month-controls="false"
              :year-controls="false"
              :view-control="false"
              :week-starts-on="0"
              color="neutral"
              :disabled="busy || status === 'pending'"
              :ui="{ grid: 'w-full', cellTrigger: 'relative w-full' }"
              @update:model-value="openYearDate"
            >
              <template #heading><UButton :label="formatCalendarDate(month.toString(), registryLocale, { month: 'long' })" color="neutral" variant="link" @click="openYearDate(month)" /></template>
              <template #day="{ day }">
                <span :class="night(day)?.available === false ? 'font-semibold underline decoration-2 underline-offset-4' : ''" :title="nightTitle(day)">{{ day.day }}</span>
                <UIcon v-if="channelState(day)" :name="CHANNEL_MARKS[channelState(day)!]" class="absolute -right-1 -top-1 size-3" :class="channelState(day) === 'pending' ? 'text-muted' : 'text-warning'" aria-hidden="true" />
              </template>
            </UCalendar>
          </div>
          <div v-else-if="data" class="divide-y divide-default border-y border-default">
            <DashboardEmptyState v-if="!listedStays.length && !error && status === 'success'" illustration="/images/empty-states/calendar.webp" :title="$t('cms.no_stays_in_value_1', { value_1: placeholder?.year })" />
            <component :is="stay.to ? NuxtLink : 'div'" v-for="stay in listedStays" :key="stay.booking_id" :to="stayTo(stay.booking_id)" class="flex items-center justify-between gap-4 py-5">
              <div>
                <p class="font-medium text-highlighted">{{ stay.guest_name || $t('cms.guest_name_not_provided') }}</p>
                <p class="mt-1 text-sm text-muted">{{ formatCalendarDate(stay.check_in_date, registryLocale, { month: 'short', day: 'numeric' }) }} – {{ formatCalendarDate(stay.check_out_date, registryLocale, { month: 'short', day: 'numeric', year: 'numeric' }) }}</p>
              </div>
              <span class="flex shrink-0 flex-col items-end gap-1">
                <span v-if="(stay.owed_minor ?? 0) > 0" class="flex items-center gap-1.5 text-sm font-medium text-error" :data-owed="stay.booking_id"><i18n-t keypath="cms.content_1_payment_overdue" scope="global"><template #content_1><span class="size-2 rounded-full bg-error" aria-hidden="true" /></template></i18n-t></span>
                <span v-if="stay.channel" class="text-sm text-muted">{{ STAY_CHANNEL_LABELS[stay.channel] }}</span>
              </span>
            </component>
          </div>
        </template>
        <p v-if="view === 'month' && selectedCount" class="mt-4 text-sm text-muted">{{ $t('cms.value_1_value_2_select_more_dates_individually_or_use_select_nights', { value_1: selectedCount, value_2: selectedCount === 1 ? $t('cms.night_selected') : $t('cms.nights_selected') }) }}</p>
      </div>
      <aside v-if="pane && level.mode.value === 'index'" class="min-w-0 overflow-y-auto border-l border-default p-6 xl:p-8">
        <StayNightInspector v-if="(editor.nights.value.length || editor.booked.value.length) && data" v-bind="inspectorProps" v-on="editor.listeners" @dates="openDates" @clear="clearSelection" @weekdays="weekdays = $event" />
        <EditorNavigationList v-else-if="data" :groups="overviewGroups" />
      </aside>
    </div>
    <template v-if="!pane && level.mode.value === 'index' && selectedNights.length" #footer>
      <UButton :label="$t('cms.edit_value_1', { value_1: dateLabel })" color="neutral" block :disabled="busy" @click="drawerOpen = true" />
    </template>
  </DashboardIndexPanel>
  <UDrawer
    v-if="!pane && level.mode.value === 'index' && data && selectedNights.length"
    :open="drawerOpen"
    :title="$t('cms.selected_nights')"
    :description="dateLabel"
    :dismissible="!busy"
    no-body-styles
    handle-only
    :ui="{ content: 'max-h-[85dvh] rounded-t-3xl', body: 'overflow-y-auto' }"
    @update:open="closeDrawer"
  >
    <template #body>
      <StayNightInspector v-bind="inspectorProps" v-on="editor.listeners" @dates="openDates" @clear="clearSelection" @weekdays="weekdays = $event" />
    </template>
  </UDrawer>
  <StayNightRangeDialog
    v-if="currentDay"
    v-model:open="datesOpen"
    :first-night="currentDay.toString()"
    :selection="selectedRange"
    :past-message="$t(bulk ? 'cms.choose_today_or_a_future_night_in_the_selected_homes_timezones' : 'cms.choose_today_or_a_future_night_in_the_home_s_timezone')"
    :select="chooseDates"
  />
</template>

<script setup lang="ts">
import { parseDate, today, type CalendarDate, type DateValue } from '@internationalized/date'
import type { Directive } from 'vue'
import { parseCalendarEditorHomeIds } from '~/shared/home-calendar-viewport'
import { bookingConversationOrRecordPath } from '~/shared/messages-contract'
import type { StayCalendarStay, StayHome, StayNight } from '~/server/domain/stays'
import { MAX_STAY_NIGHTS, STAY_CALENDAR_DAYS, STAY_CHANNEL_LABELS, parseStayCalendarRules } from '~/shared/bookings'
import StayNightInspector from './StayNightInspector.vue'
import StayNightMinimum from './StayNightMinimum.vue'
import StayNightRangeDialog from './StayNightRangeDialog.vue'
import EditorNavigationList from './EditorNavigationList.vue'
import { isCurrencyCode } from '~/shared/currencies'
import { formatMinorAmount, minorAmountToMajor } from '~/shared/prices'
import { stayCancellationPolicies, stayLongTermCancellationPolicies } from '~/shared/stay-listing'
import { addLocalDays, formatCalendarDate, isValidCalendarDate, isValidTimezone } from '~/utils/timezone'
import { CHANNEL_MARKS, channelNote, isStayNight, nightMinimumLabel, stayNightSource, useStayNightEditor } from '~/composables/useStayNightEditor'
import { getErrorMessage } from '~/utils/errors'
const { t } = useI18n()
const NuxtLink = resolveComponent('NuxtLink')

const { locale: registryLocale } = useI18n()


type Home = Pick<StayHome, 'product_id' | 'name' | 'internal_name' | 'timezone' | 'currency' | 'base_price_minor' | 'min_nights' | 'calendar_rules' | 'cancellation_policy' | 'long_term_cancellation_policy'>
// A manager reads each stay's channel; a member's turnover has none.
type HomeWindowRow = { home: Home; nights: StayNight[]; night_editor?: { can_edit_price: boolean } }
type CalendarStay = StayCalendarStay & { to?: string }
interface CalendarPayload {
  home: Home
  nights: StayNight[]
  bookings: CalendarStay[]
  entries: HomeWindowRow[]
}
const props = defineProps<{ productId: string; homes: Pick<StayHome, 'product_id' | 'name' | 'internal_name' | 'timezone'>[]; manage: boolean; homeError: string; offeringsError?: string }>()
const route = useRoute()
const level = useRouteLevel()
const router = useRouter()
const orgSlug = String(route.params.org_slug)
const api = useDashboardApi(computed(() => ({ orgSlug })))
const pane = useDashboardPane()
const homeOption = computed(() => props.homes.find(home => home.product_id === props.productId))
const initialError = computed(() => props.homeError || (!homeOption.value ? t('cms.that_place_to_stay_is_not_available_in_this_organization') : ''))
const requestedMonth = typeof route.query.month === 'string' ? `${route.query.month}-01` : null
if (route.query.month !== undefined && (!requestedMonth || !isValidCalendarDate(requestedMonth))) throw createError({ statusCode: 400, get statusMessage() { return t('cms.choose_a_valid_calendar_month') } })
// The multi-calendar opens a home on the night that was tapped, selected.
if (route.query.date !== undefined && (typeof route.query.date !== 'string' || !isValidCalendarDate(route.query.date))) throw createError({ statusCode: 400, get statusMessage() { return t('cms.choose_a_valid_calendar_date') } })
const requestedDate = isValidCalendarDate(route.query.date) ? parseDate(route.query.date) : null
const first = route.query.from
const last = route.query.to
const selectionError = () => createError({ statusCode: 400, get statusMessage() { return t('cms.choose_a_valid_calendar_date') } })
const requestedHomes = route.query.product_ids === undefined ? [props.productId] : parseCalendarEditorHomeIds(route.query.product_ids)
if (!requestedHomes?.includes(props.productId)) throw selectionError()
const productIds = requestedHomes
const bulk = productIds.length > 1
const span = isValidCalendarDate(first) && isValidCalendarDate(last) ? parseDate(last).compare(parseDate(first)) : 0
if ((first !== undefined || last !== undefined) && (requestedDate && requestedDate.toString() !== first || span < 1 || span > STAY_CALENDAR_DAYS)) {
  throw selectionError()
}
if (bulk && span < 1) throw selectionError()
const selectedFirst = isValidCalendarDate(first) ? parseDate(first) : requestedDate
const locationId = computed(() => typeof route.query.location_id === 'string' ? route.query.location_id : undefined)
const placeholder = shallowRef<DateValue | undefined>(requestedMonth ? parseDate(requestedMonth) : selectedFirst ?? (homeOption.value ? today(homeOption.value.timezone) : undefined))
const views = { month: { get label() { return t('cms.month') }, icon: 'i-lucide-layout-grid' }, year: { get label() { return t('cms.year') }, icon: 'i-lucide-grid-3x3' }, list: { get label() { return t('cms.list') }, icon: 'i-lucide-list' } } as const
type CalendarView = keyof typeof views
const view = computed<CalendarView>(() => {
  if (route.query.view === undefined) return 'month'
  if (typeof route.query.view !== 'string' || !Object.hasOwn(views, route.query.view)) throw createError({ statusCode: 400, get statusMessage() { return t('cms.choose_month_year_or_list') } })
  return route.query.view as CalendarView
})
const viewItems = computed(() => [Object.entries(views).map(([key, value]) => ({ ...value, type: 'checkbox' as const, checked: view.value === key, onSelect: () => changeView(key as CalendarView) }))])
const selectedDates = shallowRef<DateValue[]>(selectedFirst ? Array.from({ length: span || 1 }, (_, index) => selectedFirst.add({ days: index })) : [])
const selectedRanges = computed(() => {
  const ranges: { from: string; to: string }[] = []
  for (const date of [...new Set(selectedDates.value.map(day => day.toString()))].sort()) {
    const last = ranges.at(-1)
    if (last?.to === date) last.to = addLocalDays(date, 1)
    else ranges.push({ from: date, to: addLocalDays(date, 1) })
  }
  return ranges
})
const selectedCount = computed(() => selectedDates.value.length)
const selectedRange = computed(() => selectedRanges.value.length === 1 ? selectedRanges.value[0]! : null)
const addStayTo = computed(() => ({ path: `/dashboard/${route.params.org_slug}/bookings/stay/new`, query: { product_id: props.productId, ...(selectedRange.value ? { check_in_date: selectedRange.value.from, check_out_date: selectedRange.value.to } : {}) } }))
const yearMonths = computed(() => placeholder.value ? Array.from({ length: 12 }, (_, month) => placeholder.value!.set({ month: month + 1, day: 1 })) : [])
const monthRange = computed(() => {
  const first = placeholder.value?.set({ day: 1 })
  return first ? view.value === 'month' ? { from: first.subtract({ days: 7 }).toString(), to: first.add({ months: 1, days: 7 }).toString() }
    : { from: first.set({ month: 1 }).toString(), to: first.set({ month: 1 }).add({ years: 1 }).toString() } : null
})
const readRanges = computed(() => {
  if (!monthRange.value) return []
  const merged: { from: string; to: string }[] = []
  for (const range of [monthRange.value, ...selectedRanges.value].sort((a, b) => a.from.localeCompare(b.from))) {
    const last = merged.at(-1)
    if (last && range.from <= last.to) {
      if (range.to <= last.to) continue
      if (range.to <= addLocalDays(last.from, STAY_CALENDAR_DAYS)) last.to = range.to
      else merged.push({ from: last.to, to: range.to })
    } else merged.push({ ...range })
  }
  return merged
})
const nullableAmount = (value: unknown) => value === null || typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const nullableRule = (value: unknown, maximum: number) => value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= maximum)
const nullableText = (value: unknown) => value === null || typeof value === 'string'
function isHomeWindow(value: unknown): value is HomeWindowRow {
  if (!isRecord(value) || !isRecord(value.home) || !Array.isArray(value.nights)) return false
  const home = value.home
  if (typeof home.product_id !== 'string' || !productIds.includes(home.product_id) || typeof home.name !== 'string' || typeof home.internal_name !== 'string' || typeof home.timezone !== 'string' || !isCurrencyCode(home.currency)
    || !nullableAmount(home.base_price_minor) || typeof home.min_nights !== 'number' || !nullableRule(home.min_nights, MAX_STAY_NIGHTS)
    || !(home.cancellation_policy === null || typeof home.cancellation_policy === 'string' && Object.hasOwn(stayCancellationPolicies(registryLocale.value), home.cancellation_policy))
    || !(home.long_term_cancellation_policy === null || typeof home.long_term_cancellation_policy === 'string' && Object.hasOwn(stayLongTermCancellationPolicies(registryLocale.value), home.long_term_cancellation_policy))) return false
  if (!isValidTimezone(home.timezone)) return false
  parseStayCalendarRules(home.calendar_rules)
  return (value.night_editor === undefined || isRecord(value.night_editor) && typeof value.night_editor.can_edit_price === 'boolean')
    && value.nights.every(isStayNight)
}
function isCalendar(value: unknown): value is { homes: HomeWindowRow[]; bookings: CalendarStay[] } {
  return isRecord(value) && Array.isArray(value.homes) && value.homes.length === productIds.length
    && value.homes.every(isHomeWindow) && new Set(value.homes.map(row => row.home.product_id)).size === productIds.length
    && Array.isArray(value.bookings) && value.bookings.every(stay => isRecord(stay) && stay.unit === 'nights'
      && typeof stay.booking_id === 'string' && nullableText(stay.conversation_id) && typeof stay.product_id === 'string' && productIds.includes(stay.product_id)
      && isValidCalendarDate(stay.check_in_date) && isValidCalendarDate(stay.check_out_date) && stay.check_out_date > stay.check_in_date
      && (stay.to === undefined || typeof stay.to === 'string') && nullableText(stay.guest_name)
      && (props.manage ? Object.hasOwn(STAY_CHANNEL_LABELS, String(stay.channel)) : !('channel' in stay)) && typeof stay.status === 'string')
}
const cacheKey = () => `stay-night-calendar:${orgSlug}:${props.productId}:${JSON.stringify(productIds)}:${locationId.value ?? ''}:${readRanges.value.map(range => `${range.from}:${range.to}`).join('|')}`
const { data, error, status, refresh } = await useAsyncData(
  cacheKey,
  async (_nuxtApp, { signal }) => {
    const ranges = readRanges.value
    if (initialError.value || !ranges.length) return null
    const entries = new Map<string, HomeWindowRow>()
    const bookings = new Map<string, CalendarStay>()
    for (const { from, to } of ranges) {
      const result = await api('/api/dashboard/bookings/calendar', {
        query: { unit: 'nights', ...(bulk ? { product_ids: JSON.stringify(productIds) } : { product_id: props.productId }),
          location_id: locationId.value, from, to }, signal, validate: isCalendar,
      })
      for (const row of result.homes) {
        if (row.nights.length !== parseDate(to).compare(parseDate(from)) || row.nights.some((night, index) => night.date !== addLocalDays(from, index))) {
          throw new Error(t('cms.the_calendar_did_not_return_every_requested_night_in_order'))
        }
        const before = entries.get(row.home.product_id)
        if (before && !before.night_editor) delete row.night_editor
        entries.set(row.home.product_id, { ...row, nights: [...before?.nights ?? [], ...row.nights] })
      }
      for (const booking of result.bookings) bookings.set(booking.booking_id, booking)
    }
    if (bulk && [...entries.values()].some(row => !row.night_editor)) throw createError({ statusCode: 403, statusMessage: t('cms.that_place_to_stay_is_not_available_in_this_organization') })
    const main = entries.get(props.productId)!
    return { home: main.home, nights: main.nights, entries: [...entries.values()], bookings: [...bookings.values()] } satisfies CalendarPayload
  },
  {
    getCachedData(cacheKey, nuxtApp, ctx) {
      if (ctx?.cause === 'refresh:manual' || ctx?.cause === 'refresh:hook') return undefined
      return nuxtApp.payload.data[cacheKey] as CalendarPayload | null | undefined
    },
  },
)

if (import.meta.client) {
  onMounted(() => {
    const key = cacheKey()
    if (useNuxtApp().payload.data[key]) {
      void refresh()
    }
  })
}
const nightsByDate = computed(() => new Map((data.value?.nights ?? []).map(night => [night.date, night])))
const staysById = computed(() => new Map((data.value?.bookings ?? []).map(stay => [stay.booking_id, stay])))
const stayTo = (id: string) => {
  const stay = staysById.value.get(id)
  return stay?.to ? bookingConversationOrRecordPath(orgSlug, id, stay.conversation_id) : undefined
}
const night = (day: DateValue) => nightsByDate.value.get(day.toString())
// The Calendar day slot supplies content inside its date trigger.
const vNightMinimumDescription: Directive<HTMLElement, number | undefined> = (content, { value }) => {
  const trigger = content.closest('[data-slot="cellTrigger"]')
  if (value === undefined) trigger?.removeAttribute('aria-description')
  else trigger?.setAttribute('aria-description', nightMinimumLabel(value, registryLocale.value))
}
function stayLabel(day: DateValue) {
  const bookingId = night(day)?.booking_id
  const stay = bookingId ? staysById.value.get(bookingId) : undefined
  return stay ? [stay.guest_name || 'Guest name not provided', ...(stay.channel ? [STAY_CHANNEL_LABELS[stay.channel]] : [])].join(' · ') : t('cms.reserved')
}
const selectedNights = computed(() => selectedDates.value.flatMap(day => nightsByDate.value.get(day.toString()) ?? []))
const selectedKeys = computed(() => new Set(selectedDates.value.map(day => day.toString())))
const timezones = computed(() => new Set(data.value?.entries.map(row => row.home.timezone)))
const latestLocalDay = () => Array.from(timezones.value, zone => today(zone)).sort((a, b) => b.compare(a))[0]
const currentDay = computed(latestLocalDay)
const targets = computed(() => {
  const entries = data.value?.entries ?? []
  const rows = entries.map(row => ({ home: row.home, nights: row.nights.filter(day => selectedKeys.value.has(day.date)) }))
  return rows.length === productIds.length && rows.every(row => row.nights.length === selectedCount.value) ? rows : []
})
const mayEdit = computed(() => Boolean(data.value?.entries.length) && data.value!.entries.every(row => row.night_editor))
const mayEditPrice = computed(() => mayEdit.value && data.value!.entries.every(row => row.night_editor?.can_edit_price))
const selected = (day: DateValue) => selectedDates.value.some(date => date.toString() === day.toString())
const listedStays = computed(() => (data.value?.bookings ?? []).filter(stay => stay.product_id === props.productId && stay.status !== 'cancelled' && monthRange.value && stay.check_in_date < monthRange.value.to && stay.check_out_date > monthRange.value.from).sort((a, b) => a.check_in_date.localeCompare(b.check_in_date) || a.booking_id.localeCompare(b.booking_id)))
const money = (value: number) => data.value ? formatMinorAmount(value, data.value.home.currency) : ''
const compactMoney = (value: number) => data.value ? minorAmountToMajor(value, data.value.home.currency).replace(/\.0+$/, '') : ''
/** A night the channel has not confirmed: still queued for it, or refused and needing review. */
const channelState = (day: DateValue) => {
  const state = night(day)?.channel?.state
  return state === 'pending' || state === 'needs_review' ? state : null
}
function nightTitle(day: DateValue) {
  const value = night(day)
  const note = value ? channelNote(value, registryLocale.value) : null
  return value ? `${day.toString()} · ${value.booking_id ? stayLabel(day) : value.closed ? t('cms.blocked') : t('cms.available')} · ${value.price_minor === null ? t('cms.no_price') : money(value.price_minor)} · ${nightMinimumLabel(value.min_stay_arrival, registryLocale.value)}${note ? ` · ${note}` : ''}` : day.toString()
}
const dateLabel = computed(() => {
  const range = selectedRange.value
  if (!range) return selectedCount.value ? t('cms.value_1_separate_nights', { value_1: selectedCount.value }) : ''
  const end = addLocalDays(range.to, -1)
  const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
  if (range.from.slice(0, 4) !== String(placeholder.value?.year) || end.slice(0, 4) !== range.from.slice(0, 4)) options.year = 'numeric'
  return `${formatCalendarDate(range.from, registryLocale.value, options)}${selectedCount.value > 1 ? ` – ${formatCalendarDate(end, registryLocale.value, options)}` : ''}`
})
const drawerOpen = ref(Boolean(selectedFirst))
const datesOpen = ref(false)
const queryWeekdays = route.query.weekdays
const requestedWeekdays = typeof queryWeekdays === 'string' ? queryWeekdays.split(',').map(part => part ? Number(part) : NaN) : []
if (queryWeekdays !== undefined && (!requestedWeekdays.length || requestedWeekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)
  || new Set(requestedWeekdays).size !== requestedWeekdays.length)) {
  throw createError({ statusCode: 400, statusMessage: t('cms.choose_valid_weekdays') })
}
const weekdays = ref<number[] | null>(queryWeekdays === undefined ? null : requestedWeekdays)
const editor = useStayNightEditor({
  source: (api, signal, locale) => stayNightSource(api, signal, locale, locationId.value),
  orgSlug,
  targets,
  weekdays,
  firstEditableNight: () => latestLocalDay()?.toString(),
  manage: () => mayEdit.value,
  loading: () => status.value === 'pending',
  refresh: async () => {
    await refresh()
    if (error.value) throw error.value
  },
})
const { busy, error: writeError } = editor
const productPath = computed(() => `/dashboard/${orgSlug}/products/${encodeURIComponent(props.productId)}`)
const inspectorProps = computed(() => ({
  ...editor.inspector.value,
  stayTo,
  dateLabel: dateLabel.value,
  scope: bulk ? productIds.length + ' ' + t('cms.homes_cd6688') : data.value ? `${data.value.home.timezone} · ${data.value.home.currency}` : '',
  selectDates: true,
  canEditPrice: mayEditPrice.value,
  homeEditorTo: !bulk && mayEditPrice.value ? productPath.value : undefined,
}))
const overviewGroups = computed(() => [{ id: 'home', items: [
  { id: 'price', get label() { return t('cms.pricing') }, get summary() { return data.value?.home.base_price_minor == null ? t('cms.no_base_nightly_price_set') : t('cms.value_1_per_night', { value_1: money(data.value.home.base_price_minor) }) }, to: `${productPath.value}/price` },
  { id: 'availability', get label() { return t('cms.availability') }, get summary() { return data.value ? t('cms.value_1_night_minimum', { value_1: data.value.home.min_nights }) : t('cms.loading_availability') }, to: `/dashboard/${String(route.params.org_slug)}/products/${props.productId}/availability` },
  { id: 'cancellation', get label() { return t('cms.cancellations') }, summary: [data.value?.home.cancellation_policy ? stayCancellationPolicies(registryLocale.value)[data.value.home.cancellation_policy].label : 'Short-term policy not set', data.value?.home.long_term_cancellation_policy ? stayLongTermCancellationPolicies(registryLocale.value)[data.value.home.long_term_cancellation_policy].label : 'Long-term policy not set'].join(' · '), to: `/dashboard/${String(route.params.org_slug)}/products/${props.productId}/cancellation` },
] }])
function clearSelection() {
  if (busy.value) return
  selectedDates.value = []
  drawerOpen.value = false
}
function closeDrawer(open: boolean) {
  if (busy.value) return
  drawerOpen.value = open
  if (!open) editor.edit('summary')
}
function openDates() {
  if (currentDay.value) datesOpen.value = true
}
async function chooseDates(start: CalendarDate, end: CalendarDate) {
  if (!await changeMonth(start)) return writeError.value
  // Reka focuses the last selected value; keep a range edit on its start.
  selectedDates.value = Array.from({ length: end.compare(start) + 1 }, (_, index) => end.subtract({ days: index }))
  if (!pane.value) drawerOpen.value = true
}
async function changeMonth(value: DateValue) {
  if (busy.value) { writeError.value = t('cms.wait_for_the_current_calendar_changes_to_finish_before_choosing_another_month'); return false }
  const month = value.toString().slice(0, 7)
  try {
    await router.replace({ query: { ...route.query, month } })
    placeholder.value = value
    return true
  } catch (cause) {
    writeError.value = getErrorMessage(cause, t('cms.the_month_could_not_be_opened'))
    return false
  }
}
function goToToday() { if (currentDay.value) void changeMonth(currentDay.value) }
async function changeView(value: CalendarView) {
  if (busy.value) return
  try {
    await router.replace({ query: { ...route.query, view: value } })
  } catch (cause) { writeError.value = getErrorMessage(cause, t('cms.the_calendar_view_could_not_be_opened')) }
}
async function openYearDate(value: unknown) {
  if (value == null) return
  if (!isRecord(value) || typeof value.toString !== 'function' || !isValidCalendarDate(value.toString())) { writeError.value = t('cms.choose_a_valid_calendar_date'); return }
  if (!await changeMonth(parseDate(value.toString()))) return
  await changeView('month')
}
function stepYear(direction: number) { if (placeholder.value) void changeMonth(placeholder.value.add({ years: direction })) }
watch(selectedDates, () => {
  weekdays.value = null
  editor.edit('summary')
})
watch(() => route.query.month, value => {
  if (value === undefined) { placeholder.value = currentDay.value ?? undefined; return }
  if (typeof value !== 'string' || !isValidCalendarDate(`${value}-01`)) throw createError({ statusCode: 400, get statusMessage() { return t('cms.choose_a_valid_calendar_month') } })
  placeholder.value = parseDate(`${value}-01`)
})
const realtime = useDashboardInvalidations()
watch(realtime.event, event => {
  if ((event?.type === 'stay.changed' || event?.type === 'nights.changed') && typeof event.product_id === 'string' && productIds.includes(event.product_id) && !busy.value) void refresh()
})
watch(realtime.reconnectEpoch, epoch => { if (epoch > 0 && !busy.value) void refresh() })
const calendarUi = {
  header: 'gap-3 pb-6', heading: 'text-left', body: 'pt-0', grid: 'w-full',
  gridWeekDaysRow: 'mb-2 grid-cols-7 gap-1 sm:gap-2', headCell: 'py-3 text-xs font-normal text-muted',
  gridBody: 'gap-1 sm:gap-2', gridRow: 'grid-cols-7 place-items-stretch gap-1 sm:gap-2', cell: 'min-w-0 w-full',
  cellTrigger: 'group m-0 block h-24 w-full rounded-2xl border border-default p-0 text-left sm:h-28 xl:h-32 data-outside-view:invisible data-selected:bg-inverted data-highlighted:bg-inverted data-highlighted:text-inverted',
}
</script>
