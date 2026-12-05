<template>
  <DashboardIndexPanel id="org-calendar" :title="product?.name ?? $t('cms.calendar')">
    <template #right>
      <UButton v-if="!providerHours && canCreate" :label="$t('cms.add_availability')" icon="i-lucide-plus" :to="addTo(openDay)" :disabled="Boolean(level.child.value)" />
      <UButton v-else-if="providerHours && product.booking" :label="$t('cms.bookable_times')" icon="i-lucide-clock"
        :to="product.booking.assigned_member_id ? `${base}/team/${product.booking.assigned_member_id}/hours` : `${base}/team`" />
    </template>
    <div class="space-y-6">
      <div class="flex flex-wrap items-center gap-3">
        <UButton :label="$t('cms.calendar')" icon="i-lucide-arrow-left" :to="`${base}/calendar`" color="neutral" variant="outline" />
        <DashboardLocationFilter v-model="filters.locationId" :items="locationOptions" :disabled="Boolean(level.child.value)" />
        <UInput :model-value="search" icon="i-lucide-search" :aria-label="$t('cms.search_bookings')" :placeholder="$t('cms.search_bookings')"
          @update:model-value="value => replace({ q: String(value).trim() || undefined })" />
        <UButton v-if="physicalLocation" icon="i-lucide-settings" :aria-label="$t('cms.schedule_settings')" color="neutral" variant="soft" square
          :to="{ path: `${base}/products/${product.id}/booking/schedule`, query: { location_id: physicalLocation.id } }" />
      </div>
      <p v-if="creationUnavailable && !level.child.value" data-testid="calendar-availability-state" class="text-sm text-muted">
        {{ creationUnavailable.message }}
        <NuxtLink :to="creationUnavailable.to" class="font-medium text-highlighted underline">{{ creationUnavailable.label }}</NuxtLink>
      </p>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 v-if="view === 'list'" class="text-base font-semibold">{{ periodLabel }}</h2>
        <div class="flex gap-1">
          <UButton v-for="item in views" :key="item.value" :label="item.label" :aria-current="view === item.value ? 'page' : undefined"
            color="neutral" :variant="view === item.value ? 'solid' : 'soft'" @click="replace({ view: item.value })" />
        </div>
        <div class="flex gap-1">
          <UButton icon="i-lucide-chevron-left" :aria-label="$t(view === 'year' ? 'cms.previous_year' : 'cms.previous_month')" color="neutral" variant="ghost" @click="step(-1)" />
          <UButton :label="$t('cms.today')" color="neutral" variant="ghost" @click="replace({ month: nowMonth, date: undefined })" />
          <UButton icon="i-lucide-chevron-right" :aria-label="$t(view === 'year' ? 'cms.next_year' : 'cms.next_month')" color="neutral" variant="ghost" @click="step(1)" />
        </div>
      </div>
      <UAlert v-if="error" color="error" variant="soft" :description="getErrorMessage(error, $t('cms.calendar_request_failed'))"
        :actions="[{ label: $t('cms.try_again'), color: 'neutral', variant: 'soft', onClick: () => refresh() }]" />
      <DashboardContentLoading v-else-if="pending" :label="$t('cms.loading_calendar')" />
      <template v-else-if="view === 'list'">
        <DashboardEmptyState v-if="!visibleDays.length" illustration="/images/empty-states/calendar.webp" :title="$t('cms.nothing_scheduled_in_value_1', { value_1: periodLabel })" />
        <section v-for="[day, items] in visibleDays" :key="day" :data-day="day" class="divide-y divide-default">
          <NuxtLink :to="dateLink(day).to" class="block py-2 font-semibold">{{ formatCalendarDate(day, locale, dateLabel) }}</NuxtLink>
          <AgendaRow v-for="item in items" :key="item.id" :item="item" />
        </section>
      </template>
      <DashboardDateGrid v-else :grid="grid" :active-day="openDay" />
    </div>
  </DashboardIndexPanel>
</template>

<script lang="ts">
import type { ComputedRef, InjectionKey } from 'vue'
import type { LocationQueryRaw } from 'vue-router'
import type { DashboardLocation } from '~/composables/useDashboardOrganization'
import type { CalendarRowItem } from '~/lib/components/workspace/dashboard/AgendaRow.vue'
import type { BookableSession } from '~/server/utils/availability'
import type { Product } from '~/server/types/products'

export type CalendarSessionItem = CalendarRowItem & { kind: 'session'; day_key: string; session: BookableSession }
export const calendarSessionsKey = Symbol('calendar-sessions') as InjectionKey<{
  product: ComputedRef<Product | undefined>
  organizationId: string
  locations: ComputedRef<DashboardLocation[]>
  allLocations: ComputedRef<DashboardLocation[]>
  locationId: ComputedRef<string | null>
  scope: ComputedRef<string | null>
  location: ComputedRef<DashboardLocation | null>
  itemsOn: (date: string) => CalendarSessionItem[]
  status: ComputedRef<'loading' | 'ready' | 'error'>
  error: ComputedRef<unknown>
  addTo: (date: string) => { path: string; query: LocationQueryRaw }
  canCreate: ComputedRef<boolean>
  providerHours: ComputedRef<boolean>
  creationUnavailable: ComputedRef<{ message: string; label: string; to: string } | null>
  refresh: (date: string) => Promise<void>
}>
</script>

<script setup lang="ts">
import { parseDate } from '@internationalized/date'
import { calendarMonthCells } from '~/shared/account-calendar'
import { businessCalendarLink } from '~/shared/business-calendar'
import type { BusinessCalendarScreen, CatalogScreenDocument } from '~/shared/catalog-screen'
import { mediaStillUrl } from '~/shared/media-placement-contract'
import { matchesSearch } from '~/shared/search'
import AgendaRow from '~/lib/components/workspace/dashboard/AgendaRow.vue'
import DashboardDateGrid from './DashboardDateGrid.vue'
import { isSessionsResponse } from '~/utils/session-contract'
import { formatCalendarDate, formatTimestamp, isValidCalendarDate, localDateAt } from '~/utils/timezone'
import { getErrorMessage } from '~/utils/errors'

const props = defineProps<{ product: Product; locations: DashboardLocation[]; calendar: BusinessCalendarScreen }>()
const { t, locale } = useI18n()
const route = useRoute()
const router = useRouter()
const level = useRouteLevel()
const { filters } = useAgendaFilters()
const api = useDashboardApi()
const slug = String(route.params.org_slug)
const base = `/dashboard/${encodeURIComponent(slug)}`
const view = computed(() => route.query.view === 'year' || route.query.view === 'list' ? route.query.view : 'month')
const month = computed(() => {
  const day = route.params.day
  if (isValidCalendarDate(day)) return day.slice(0, 7)
  const selected = route.query.month
  return typeof selected === 'string' && isValidCalendarDate(selected + '-01') ? selected : props.calendar.month
})
const now = computed(() => localDateAt(new Date(), props.calendar.timezone))
const nowMonth = computed(() => now.value.slice(0, 7))
const openDay = computed(() => typeof route.params.day === 'string' ? route.params.day : undefined)
const dateLabel = { weekday: 'long', month: 'long', day: 'numeric' } as const
const period = computed(() => parseDate((view.value === 'year' ? month.value.slice(0, 4) + '-01' : month.value) + '-01'))
const periodLabel = computed(() => view.value === 'year' ? String(period.value.year) : formatCalendarDate(period.value.toString(), locale.value, { month: 'long', year: 'numeric' }))
const views = computed(() => (['list', 'month', 'year'] as const).map(value => ({ value, label: t(`cms.${value}`) })))
const search = computed(() => typeof route.query.q === 'string' ? route.query.q : '')

const productLocations = computed(() => props.product.locations.map(placement => {
  const location = props.locations.find(entry => entry.id === placement.location_id)
  if (!location) throw createError({ statusCode: 500, statusMessage: t('cms.a_saved_offering_location_could_not_be_loaded') })
  return location
}))
const scope = computed(() => filters.locationId === AGENDA_FILTER_ALL ? null : filters.locationId)
const physicalLocation = computed(() => productLocations.value.find(location => location.id === scope.value) ?? null)
const providerHours = computed(() => Boolean(props.product.booking?.held_online && (scope.value === 'online' || !scope.value && !productLocations.value.some(location => location.status === 'active'))))
const canCreate = computed(() => !providerHours.value && Boolean(physicalLocation.value ? physicalLocation.value.status === 'active'
  : !scope.value && productLocations.value.some(location => location.status === 'active')))
const scopeError = computed(() => scope.value === 'online' && !props.product.booking?.held_online ? t('cms.this_offering_does_not_have_online_availability')
  : scope.value && scope.value !== 'online' && !physicalLocation.value ? t('cms.this_location_is_not_assigned_to_the_offering') : null)
const creationUnavailable = computed(() => {
  if (canCreate.value || providerHours.value || scopeError.value) return null
  const office = props.product.kind === 'service'
  return {
    message: physicalLocation.value ? t('cms.value_1_is_inactive', { value_1: physicalLocation.value.title })
      : t('cms.no_active_value_1_is_assigned_to_this_value_2', { value_1: office ? t('cms.office_5cc3f8') : t('cms.location_e6eaea'), value_2: office ? t('cms.consultation') : t('cms.experience') }),
    label: t(office ? 'cms.edit_offices' : 'cms.edit_locations'), to: `${base}/products/${props.product.id}/locations`,
  }
})
const locationOptions = computed(() => [
  { label: t('cms.all_locations'), value: AGENDA_FILTER_ALL },
  ...productLocations.value.map(location => ({ label: location.status === 'active' ? location.title : t('cms.value_1_inactive_60c3bf', { value_1: location.title }),
    value: location.id, ...(location.picture_url ? { avatar: { src: location.picture_url } } : {}) })),
  ...(props.product.booking?.held_online ? [{ label: t('cms.online'), value: 'online' }] : []),
])
function replace(patch: LocationQueryRaw) {
  return router.replace({ query: { ...route.query, ...patch } })
}
function step(delta: -1 | 1) {
  return replace({ month: period.value.add(view.value === 'year' ? { years: delta } : { months: delta }).toString().slice(0, 7), date: undefined })
}
function addTo(date?: string) {
  return { path: `${base}/calendar/sessions/new`, query: { product_id: props.product.id, location_id: physicalLocation.value?.id, date, month: month.value, view: view.value } }
}
function dateLink(date: string) {
  return businessCalendarLink(slug, { ...route.query, month: date.slice(0, 7) }, date)
}

const window = computed(() => {
  const last = period.value.add(view.value === 'year' ? { years: 1 } : { months: 1 })
  return { from: period.value.subtract({ days: 1 }).toDate('UTC').toISOString(), to: last.add({ days: 1 }).toDate('UTC').toISOString() }
})
const { data, error, pending, refresh } = await useAsyncData(
  () => `session-calendar:${props.calendar.organization_id}:${props.product.id}:${scope.value}:${window.value.from}:${window.value.to}`,
  async (_app, { signal }) => {
    if (scopeError.value) throw new Error(scopeError.value)
    const endpoint = `/api/editor/organizations/${encodeURIComponent(props.calendar.organization_id)}/products/${encodeURIComponent(props.product.id)}/sessions`
    const response = await api(endpoint, { query: window.value, validate: isSessionsResponse, signal })
    return response.sessions
  },
)
const items = computed<CalendarSessionItem[]>(() => (data.value ?? []).flatMap(session => {
  if (scope.value === 'online' ? session.location_id !== null : scope.value && session.location_id !== scope.value) return []
  const day = localDateAt(new Date(session.starts_at), session.timezone)
  const location = session.location_id ? props.locations.find(entry => entry.id === session.location_id) : null
  if (session.location_id && !location) throw new Error(t('cms.a_scheduled_time_s_saved_location_could_not_be_loaded'))
  const to = router.resolve({ path: `${base}/calendar/sessions/${encodeURIComponent(session.id)}`, query: {
    product_id: props.product.id, location_id: session.location_id ?? (props.product.booking?.held_online ? 'online' : undefined), date: day, month: day.slice(0, 7), view: view.value,
  } }).fullPath
  return [{ id: session.id, kind: 'session', day_key: day, session, starts_at: session.starts_at, timezone: session.timezone, show_time_zone: true,
    title: props.product.name, subtitle: t('cms.value_1_reserved_value_2', { value_1: `${session.claimed}`, value_2: session.capacity === null ? '' : ` · ${session.capacity}` }),
    status: session.status, location_title: location?.title ?? t('cms.online'), guest_image_url: null, resource_image_url: mediaStillUrl(props.product.image), to }]
}))
const byDay = computed(() => Map.groupBy(items.value.filter(item => !search.value || matchesSearch(search.value, [item.title, item.subtitle, item.location_title])), item => item.day_key))
const visibleDays = computed(() => [...byDay.value].filter(([date]) => date.startsWith(month.value)))
const grid = computed<NonNullable<CatalogScreenDocument['date_grid']>>(() => ({
  title: periodLabel.value,
  weekdays: ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].map(day => t(`cms.${day}`)),
  months: Array.from({ length: view.value === 'year' ? 12 : 1 }, (_, offset) => {
    const date = period.value.add({ months: offset })
    const key = date.toString().slice(0, 7)
    return { key, label: formatCalendarDate(date.toString(), locale.value, { month: 'long' }),
      ...businessCalendarLink(slug, { ...route.query, view: 'month', month: key }), days: calendarMonthCells(date).map(day => {
        const rows = (byDay.value.get(day.key) ?? []).map(item => ({ id: item.id, to: item.to ?? undefined, label: formatTimestamp(item.starts_at, locale.value, item.timezone, { hour: 'numeric', minute: '2-digit' }) }))
        return { date: day.key, label: String(day.number), today: day.key === now.value, in_month: day.inMonth, accessibility_label: formatCalendarDate(day.key, locale.value, dateLabel),
          entries: rows.map(row => row.label), entry_rows: view.value === 'month' ? rows.slice(0, 2) : undefined,
          overflow_label: view.value === 'month' && rows.length > 2 ? t('cms.value_1_more', { value_1: rows.length - 2 }) : undefined, ...dateLink(day.key) }
      }) }
  }),
}))
provide(calendarSessionsKey, {
  product: computed(() => props.product), organizationId: props.calendar.organization_id, locations: productLocations, allLocations: computed(() => props.locations),
  locationId: computed(() => physicalLocation.value?.id ?? null), scope, location: physicalLocation,
  itemsOn: date => byDay.value.get(date) ?? [], status: computed(() => pending.value ? 'loading' : error.value ? 'error' : 'ready'),
  error: computed(() => error.value), addTo, canCreate, providerHours, creationUnavailable,
  async refresh(date) {
    await replace({ view: 'month', month: date.slice(0, 7), date })
    await refresh()
    if (error.value) throw error.value
  },
})
</script>
