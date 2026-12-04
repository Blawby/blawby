<template>
  <!--
    The calendar, built on Tailwind Plus's Month and Year views. One month (or
    year) at a time with ‹ Today › controls, as Airbnb's host calendar pages;
    the month draws the guests in each cell at desktop width and dots on a
    phone. A day is a level of its own below this one, for both readers.
  -->
  <DashboardIndexPanel
    :id="personalScope ? 'account-calendar' : 'org-calendar'"
    :title="sessionProduct?.name ?? $t('cms.calendar')"
    :fill="gridView"
    :owns-header="view === 'homes'"
  >
    <template v-if="view !== 'homes'" #right>
      <div class="flex items-center gap-1">
        <UButton v-if="!personalScope && !sessionProduct && canCreateStay" :label="$t('cms.add_stay')" icon="i-lucide-plus" :to="`/dashboard/${route.params.org_slug}/bookings/stay/new`" :disabled="Boolean(level.child.value)" />
        <UButton v-if="sessionProduct && !providerHours && canCreate" :label="$t('cms.add_availability')" icon="i-lucide-plus" :to="addAvailabilityTo" :disabled="Boolean(level.child.value)" />
        <UButton v-else-if="providerHours && sessionProduct?.booking" :label="$t('cms.bookable_times')" icon="i-lucide-clock" :to="sessionProduct.booking.assigned_member_id ? `/dashboard/${route.params.org_slug}/team/${sessionProduct.booking.assigned_member_id}/hours` : `/dashboard/${route.params.org_slug}/team`" />
        <UButton
          v-if="!personalScope && !sessionProduct && chosenLocation && !selecting && view === 'month'"
          :label="$t('cms.select_dates')"
          color="neutral"
          variant="outline"
          class="mr-1"
          @click="startSelecting"
        />
        <AgendaFilters v-if="!personalScope && !sessionProduct && !gridView" :kinds="availableKinds" :organization-id="organizationId" />
        <!-- List, Month, Year behind one icon, as Airbnb's view menu. -->
        <UDropdownMenu :items="viewItems" :content="{ align: 'end' }" :ui="{ content: 'w-44' }">
          <UButton :icon="VIEWS[view].icon" color="neutral" variant="soft" square :aria-label="$t('cms.view_value_1', { value_1: VIEWS[view].label })" />
        </UDropdownMenu>
        <!-- The gear opens this location's availability settings, as Airbnb's opens the listing's. -->
        <UButton
          v-if="!personalScope && !sessionProduct && chosenLocation"
          icon="i-lucide-settings"
          color="neutral"
          variant="soft"
          square
          :aria-label="$t('cms.settings')"
          :to="{ path: `${level.path.value}/settings`, query: route.query }"
        />
      </div>
    </template>

    <!-- A grid scrolls inside itself, so its day header and home column stay in view; the level fills the panel and pads its own rows. -->
    <div :class="gridView ? ['flex min-h-0 flex-1 flex-col', view === 'places' && ['py-4 sm:py-6', dashboardGutterClass]] : undefined">
      <UAlert v-if="offeringsError" class="mb-6" color="error" variant="soft" :title="$t('cms.offerings_could_not_be_loaded')" :description="offeringsError" />
      <!-- Calendar chooses bookings or one offering's availability; Location narrows that scope. -->
      <div v-if="!personalScope && view !== 'homes'" class="flex flex-wrap items-center gap-3" :class="gridView ? 'mb-4 sm:mb-8' : 'mb-8'">
        <!-- One offering's availability goes back to the whole calendar. -->
        <UButton v-if="sessionProduct" :label="$t('cms.calendar')" icon="i-lucide-arrow-left" color="neutral" variant="outline" class="h-10 rounded-full" :to="`/dashboard/${route.params.org_slug}/calendar`" />
        <!-- Every home is its own location, so the Homes view narrows by city instead. -->
        <DashboardLocationFilter v-if="!gridView" v-model="filters.locationId" :items="locationItems" :disabled="Boolean(level.child.value)" />
        <!-- Places and agenda views share the cross-date booking search. -->
        <UInput :model-value="search" icon="i-lucide-search" :placeholder="searchLabel" :aria-label="searchLabel" :class="gridView ? 'min-w-0 flex-1 sm:w-72 sm:flex-none' : 'w-full sm:w-72'" :ui="{ base: 'rounded-full' }" @update:model-value="setSearch" />
        <UTooltip v-if="sessionProduct && physicalLocation" :text="$t('cms.repeating_times')">
          <UButton icon="i-lucide-settings" color="neutral" variant="soft" square class="size-10 justify-center rounded-full" :aria-label="$t('cms.schedule_settings')" :to="{ path: `/dashboard/${route.params.org_slug}/products/${sessionProduct.id}/booking/schedule`, query: { location_id: physicalLocation.id } }" />
        </UTooltip>
      </div>
      <!-- A booking search reads every date (#2103): a booking found outside this month opens its day, and the calendar moves there. -->
      <section v-if="bookingSearch" class="mb-6" :aria-label="$t('cms.bookings_found')" data-testid="calendar-booking-search">
        <DashboardEmptyState v-if="foundError" :failure="foundError" :title="$t('cms.bookings_could_not_be_searched')" :description="getErrorMessage(foundError, $t('cms.booking_search_failed'))" />
        <DashboardContentLoading v-else-if="finding && !foundBookings.length" :label="$t('cms.searching_bookings')" />
        <DashboardEmptyState v-else-if="!foundBookings.length" illustration="/images/empty-states/search-empty.webp" :title="$t('cms.no_results_for_value_1', { value_1: bookingSearch })" />
        <ul v-else class="divide-y divide-default overflow-hidden rounded-xl ring ring-default">
          <li v-for="booking in foundBookings" :key="booking.booking_id">
            <NuxtLink :to="bookingEditorPath(String(route.params.org_slug), booking.booking_id)" @click="openFoundBooking(booking, $event)" class="flex items-center justify-between gap-3 px-4 py-3 hover:bg-elevated/60" :data-booking-result="booking.booking_id">
              <span class="min-w-0">
                <span class="block truncate text-sm font-medium text-highlighted">{{ booking.guest_name ?? booking.product_name }}</span>
                <span class="block truncate text-xs text-muted">{{ [booking.product_name, formatCalendarDate(booking.day, interfaceLocale, { month: 'short', day: 'numeric', year: 'numeric' })].join(' · ') }}</span>
              </span>
              <span v-if="booking.status !== 'confirmed'" class="shrink-0 text-xs capitalize text-muted">{{ booking.status }}</span>
            </NuxtLink>
          </li>
        </ul>
        <div v-if="foundNext !== null" class="flex justify-center pt-2">
          <UButton color="neutral" variant="ghost" :loading="finding" @click="findBookings(bookingSearch, foundNext)">{{ $t('cms.more_bookings') }}</UButton>
        </div>
      </section>
      <UAlert
        v-if="locationError && view !== 'homes'"
        class="mb-6"
        color="error"
        variant="soft"
        :title="$t('cms.the_location_could_not_be_loaded')"
        :description="getErrorMessage(locationError, $t('cms.location_request_failed'))"
      />
      <p v-if="creationUnavailable && !level.child.value" data-testid="calendar-availability-state" class="mb-6 text-sm text-muted">
        {{ creationUnavailable.message }}
        <NuxtLink :to="creationUnavailable.to" class="font-medium text-highlighted underline">{{ creationUnavailable.label }}</NuxtLink>
      </p>

      <!-- The period and its date navigation share one quiet toolbar. -->
      <header v-if="!gridView" class="flex items-center justify-between py-2">
        <h2 class="text-base font-semibold text-highlighted">
          <time :datetime="view === 'year' ? String(shownYear) : monthKey">{{ periodLabel }}</time>
        </h2>
        <div class="flex items-center gap-1">
          <UButton icon="i-lucide-chevron-left" color="neutral" variant="ghost" square class="size-10 justify-center rounded-full" :aria-label="view === 'year' ? $t('cms.previous_year') : $t('cms.previous_month')" @click="step(-1)" />
          <UButton :label="$t('cms.today')" color="neutral" variant="ghost" class="hidden h-10 rounded-full px-4 md:inline-flex" @click="goToToday" />
          <UButton icon="i-lucide-chevron-right" color="neutral" variant="ghost" square class="size-10 justify-center rounded-full" :aria-label="view === 'year' ? $t('cms.next_year') : $t('cms.next_month')" @click="step(1)" />
        </div>
      </header>

      <ClientOnly v-if="view === 'homes'">
        <ExpoDashboardHost
          screen="all_homes"
          :document-path="allHomesPath"
          :initial-document="allHomesInitial"
          :select-calendar-mode="selectCalendarMode"
          class="min-h-0 flex-1"
        />
        <template #fallback>
          <DashboardContentLoading :label="$t('cms.loading_calendar')" />
        </template>
      </ClientOnly>
      <CalendarGrid v-else-if="view === 'places'" />
      <template v-else-if="view !== 'year'">
        <DashboardContentLoading v-if="month.status === 'loading'" :label="$t('cms.loading_month')" />
        <UAlert
          v-else-if="month.status === 'error'"
          color="error"
          variant="soft"
          :title="$t('cms.value_1_could_not_be_loaded', { value_1: periodLabel })"
          :description="getErrorMessage(month.cause, $t('cms.calendar_request_failed'))"
          :actions="[{ label: $t('cms.try_again'), color: 'neutral', variant: 'soft', onClick: () => loadBlock(monthKey) }]"
        />

        <!-- Month: Tailwind's grid. Each cell is the day; at desktop width it lists who is coming, on a phone it shows dots. -->
        <div v-else-if="view === 'month'" class="overflow-hidden rounded-xl shadow-sm ring ring-default lg:flex lg:flex-auto lg:flex-col">
          <div class="grid grid-cols-7 gap-px border-b border-default bg-border text-center text-xs/6 font-semibold text-muted">
            <div v-for="label in WEEKDAYS" :key="label.long" class="flex justify-center bg-default py-2">
              <span>{{ label.short }}</span>
              <span class="sr-only sm:not-sr-only">{{ label.rest }}</span>
            </div>
          </div>
          <div class="flex bg-border text-xs/6 text-muted">
            <div class="hidden w-full lg:grid lg:grid-cols-7 lg:grid-rows-6 lg:gap-px">
              <div
                v-for="day in days"
                :key="day.key"
                class="group relative min-h-28 px-3 py-2"
                :class="[day.inMonth ? 'bg-default text-highlighted' : 'bg-elevated/60 text-muted', isUnavailableKey(day.key) ? 'bg-elevated/40' : '', inSelection(day.key) ? 'bg-primary/15' : '', isSelectionEdge(day.key) ? 'ring-2 ring-inset ring-primary' : '', day.key === openDay ? 'ring-2 ring-inset ring-primary' : '']"
                :data-day="day.key"
              >
                <component
                  :is="selecting ? 'button' : NuxtLink"
                  :type="selecting ? 'button' : undefined"
                  :to="selecting ? undefined : dayTo(day.key)"
                  class="flex size-7 items-center justify-center rounded-full text-sm font-medium hover:bg-elevated"
                  :class="[day.key === todayKey ? 'bg-primary font-semibold text-inverted hover:bg-primary' : '', isUnavailableKey(day.key) ? 'text-muted line-through' : '']"
                  :aria-label="formatCalendarDate(day.key, interfaceLocale, { weekday: 'long', month: 'long', day: 'numeric' })"
                  @click="selecting ? extendSelection(day.key) : undefined"
                >{{ day.number }}</component>
                <ol v-if="itemsOn(day.key).length" class="mt-2 space-y-0.5">
                  <li v-for="item in itemsOn(day.key).slice(0, 2)" :key="item.id">
                    <component :is="item.to ? NuxtLink : 'div'" :to="item.to ?? undefined" :data-session-id="item.kind === 'session' ? item.session.id : undefined" class="group/item flex" :class="item.status === 'cancelled' ? 'text-muted line-through' : ''">
                      <p class="flex-auto truncate font-medium" :class="item.status === 'cancelled' ? '' : 'text-highlighted group-hover/item:text-primary'">{{ item.kind === 'session' ? timeOf(item) : item.title }}</p>
                      <time v-if="item.kind !== 'session'" :datetime="item.starts_at" class="ml-3 hidden flex-none text-muted xl:block">{{ timeOf(item) }}</time>
                    </component>
                  </li>
                  <li v-if="itemsOn(day.key).length > 2" class="text-muted">
                    <NuxtLink :to="dayTo(day.key)">{{ $t('cms.value_1_more', { value_1: itemsOn(day.key).length - 2 }) }}</NuxtLink>
                  </li>
                </ol>
              </div>
            </div>
            <div class="isolate grid w-full grid-cols-7 grid-rows-6 gap-px lg:hidden">
              <button
                v-for="day in days"
                :key="day.key"
                type="button"
                class="group relative flex h-14 flex-col px-3 py-2 focus:z-10"
                :class="[day.inMonth ? 'bg-default text-highlighted hover:bg-elevated' : 'bg-elevated/60 text-muted', inSelection(day.key) ? 'bg-primary/15' : '', isSelectionEdge(day.key) ? 'ring-2 ring-inset ring-primary' : '', day.key === openDay ? 'ring-2 ring-inset ring-primary' : '']"
                :data-day="day.key"
                :aria-label="formatCalendarDate(day.key, interfaceLocale, { weekday: 'long', month: 'long', day: 'numeric' })"
                @click="selecting ? extendSelection(day.key) : openDayAt(day.key)"
              >
                <time
                  :datetime="day.key"
                  class="ml-auto flex size-6 items-center justify-center rounded-full"
                  :class="[day.key === todayKey ? 'bg-primary font-semibold text-inverted' : '', isUnavailableKey(day.key) ? 'line-through' : '']"
                >{{ day.number }}</time>
                <span class="sr-only">{{ countFor(day.key) }} {{ sessionProduct ? $t('cms.scheduled_times') : $t('cms.bookings') }}</span>
                <span v-if="itemsOn(day.key).length" class="-mx-0.5 mt-auto flex flex-wrap-reverse">
                  <span v-for="item in itemsOn(day.key)" :key="item.id" class="mx-0.5 mb-1 size-1.5 rounded-full" :class="item.status === 'cancelled' ? 'bg-dimmed' : 'bg-primary'" />
                </span>
              </button>
            </div>
          </div>
        </div>

        <!-- List: the days of the month that have something, Airbnb's agenda, with the rows the day leaf draws. -->
        <DashboardEmptyState v-else-if="!scheduledDays.length" illustration="/images/empty-states/calendar.webp" :title="$t('cms.nothing_scheduled_in_value_1', { value_1: periodLabel })" />
        <div v-else class="divide-y divide-default border-y border-default">
          <div v-for="dayKey in scheduledDays" :key="dayKey" class="grid grid-cols-[3.5rem_1fr] gap-3 py-3" :data-day="dayKey">
            <NuxtLink :to="dayTo(dayKey)" class="pt-1 text-center">
              <span
                class="mx-auto flex size-7 items-center justify-center rounded-full text-sm font-medium"
                :class="dayKey === todayKey ? 'bg-primary font-semibold text-inverted' : isUnavailableKey(dayKey) ? 'text-muted line-through' : 'text-highlighted'"
              >{{ Number(dayKey.slice(-2)) }}</span>
              <span class="block text-xs text-muted">{{ formatCalendarDate(dayKey, interfaceLocale, { weekday: 'short' }) }}</span>
            </NuxtLink>
            <div class="min-w-0">
              <AgendaRow v-for="item in itemsOn(dayKey)" :key="item.id" :item="item" />
            </div>
          </div>
        </div>
      </template>

      <!-- Year: Tailwind's twelve small months; a dot where the day has something. -->
      <div v-else-if="view === 'year'" class="grid grid-cols-1 gap-x-8 gap-y-12 py-4 sm:grid-cols-2 xl:grid-cols-3">
        <section v-for="block in yearMonths" :key="block.key" class="text-center" :data-month="block.key">
          <button type="button" class="text-sm font-semibold text-highlighted hover:text-primary" @click="openMonth(block.key)">{{ block.label }}</button>
          <DashboardContentLoading v-if="block.status === 'loading'" :label="$t('cms.loading_value_1', { value_1: block.label })" />
          <UAlert
            v-else-if="block.status === 'error'"
            class="mt-6"
            color="error"
            variant="soft"
            :description="getErrorMessage(block.cause, $t('cms.calendar_request_failed'))"
            :actions="[{ label: $t('cms.try_again'), color: 'neutral', variant: 'soft', onClick: () => loadBlock(block.key) }]"
          />
          <template v-else>
            <div class="mt-6 grid grid-cols-7 text-xs/6 text-muted">
              <div v-for="label in WEEKDAYS" :key="label.long">{{ label.short }}</div>
            </div>
            <div class="isolate mt-2 grid grid-cols-7 gap-px overflow-hidden rounded-lg bg-border text-sm shadow-sm ring ring-default">
              <button
                v-for="day in block.days"
                :key="day.key"
                type="button"
                class="relative py-1.5 hover:bg-elevated focus:z-10"
                :class="day.inMonth ? 'bg-default text-highlighted' : 'bg-elevated/60 text-muted'"
                :data-day="day.key"
                :aria-label="formatCalendarDate(day.key, interfaceLocale, { weekday: 'long', month: 'long', day: 'numeric' })"
                @click="openDayAt(day.key)"
              >
                <time
                  :datetime="day.key"
                  class="mx-auto flex size-7 items-center justify-center rounded-full"
                  :class="[day.key === todayKey ? 'bg-primary font-semibold text-inverted' : '', isUnavailableKey(day.key) ? 'line-through' : '']"
                >{{ day.number }}</time>
                <span class="mx-auto mt-0.5 block size-1 rounded-full" :class="countFor(day.key) ? 'bg-primary' : 'bg-transparent'" />
              </button>
            </div>
          </template>
        </section>
      </div>
    </div>

    <template v-if="selecting" #footer>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="min-w-0">
          <p class="text-sm font-medium text-highlighted">{{ selectionLabel }}</p>
          <p class="text-xs text-muted">{{ selectionHint }}</p>
        </div>
        <div class="flex items-center gap-2">
          <UButton :label="$t('cms.cancel')" color="neutral" variant="ghost" @click="stopSelecting" />
          <UButton :label="$t('cms.open_dates')" color="neutral" variant="soft" :disabled="!selectionRange" :loading="writing === 'open'" @click="writeSelection('open')" />
          <UButton :label="selectionRange ? $t('cms.block_value_1', { value_1: selectionCountLabel }) : $t('cms.block')" :disabled="!selectionRange" :loading="writing === 'block'" @click="writeSelection('block')" />
        </div>
      </div>
    </template>
  </DashboardIndexPanel>
</template>

<script lang="ts">
import type { ComputedRef, InjectionKey, Ref } from 'vue'
import type { LocationQueryRaw } from 'vue-router'
import type { Product } from '~/server/types/products'
import type { DashboardLocation } from '~/composables/useDashboardOrganization'
import type { BookableSession } from '~/server/utils/availability'
import type { CalendarRowItem } from '~/lib/components/workspace/dashboard/AgendaRow.vue'
import type { AgendaItem, AgendaKind, AgendaLocation, AgendaPayload } from '~/server/utils/dashboard-agenda'

export type CalendarSessionItem = CalendarRowItem & { kind: 'session'; day_key: string; session: BookableSession }
export type CalendarItem = AgendaItem | CalendarSessionItem

/** The location the calendar is showing, owned by this level and read by the day leaf below it. */
export interface CalendarLocation {
  id: string
  status: string
  updated_at: string
  opening_hours: unknown
  special_hours: unknown
}
export const calendarDayKey = Symbol('calendar-day') as InjectionKey<{
  location: Ref<CalendarLocation | null | undefined>
  refreshLocation: () => Promise<void>
  locations: ComputedRef<{ label: string; value: string }[]>
  locationError: Ref<unknown>
  read: (date: string) => { items: CalendarItem[]; status: 'loading' | 'ready' | 'error'; error: unknown }
}>

/** Product sessions use the Calendar's existing period, day navigation and readback. */
export const calendarSessionsKey = Symbol('calendar-sessions') as InjectionKey<{
  product: ComputedRef<Product | undefined>
  organizationId: string
  locations: ComputedRef<DashboardLocation[]>
  allLocations: ComputedRef<DashboardLocation[]>
  locationId: ComputedRef<string | null>
  scope: ComputedRef<string | null>
  location: ComputedRef<DashboardLocation | null>
  itemsOn: (date: string) => CalendarItem[]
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
import type { CalendarCapabilities } from '~/shared/calendar-capabilities'
import type { DashboardHost } from '@blawby/dashboard/host'
import { bookingEditorPath } from '~/shared/messages-contract'
import { NuxtLink } from '#components'
import { CalendarDate, getDayOfWeek, getLocalTimeZone, parseDate, today } from '@internationalized/date'
import AgendaRow from '~/lib/components/workspace/dashboard/AgendaRow.vue'
import { dashboardGutterClass } from '~/lib/components/workspace/dashboard/dashboardPanelContext'
import AgendaFilters from './AgendaFilters.vue'
import CalendarGrid from './CalendarGrid.vue'
import ExpoDashboardHost from './ExpoDashboardHost.client.vue'
import { closureOnDate, getDateIntervals, parseOpeningHours, parseSpecialHours } from '~/shared/reservation-hours'
import { addLocalDays, formatCalendarDate, formatTimestamp, isValidCalendarDate, localNow } from '~/utils/timezone'
import { getErrorMessage } from '~/utils/errors'
import { isSessionsResponse, sessionCalendarMonth } from '~/utils/session-contract'
import { mediaStillUrl } from '~/shared/media-placement-contract'
import { matchesSearch } from '~/shared/search'
const { t, locale: interfaceLocale } = useI18n()


useSeoMeta({ title: () => t('cms.calendar_blawby'), robots: 'noindex, nofollow' })

// One calendar for both readers. Personal scope reads the account agenda,
// has no branch to filter, block or configure, and opens a day the same way.
const props = defineProps<{
  personalScope?: boolean
  sessionProduct?: Product
  sessionLocations?: DashboardLocation[]
  offeringsError?: string
  canCreateStay?: boolean
  capabilities?: CalendarCapabilities
  calendarScope?: unknown
  hasHomes?: boolean
  /** The organization has restaurant locations, experiences or consultations: the Places grid's rows. */
  hasPlaces?: boolean
}>()

// Named here rather than imported: the agenda module is the server's, and a value import would bundle it.
const AGENDA_KINDS = ['booking', 'post', 'stay'] as const satisfies readonly AgendaKind[]
// Weeks start on Sunday, as Airbnb's do.
const WEEKDAYS = [
  { short: 'S', rest: 'un', long: 'Sunday' }, { short: 'M', rest: 'on', long: 'Monday' }, { short: 'T', rest: 'ue', long: 'Tuesday' },
  { short: 'W', rest: 'ed', long: 'Wednesday' }, { short: 'T', rest: 'hu', long: 'Thursday' }, { short: 'F', rest: 'ri', long: 'Friday' }, { short: 'S', rest: 'at', long: 'Saturday' },
]
const route = useRoute()
if (Object.hasOwn(route.query, 'month') && (typeof route.query.month !== 'string' || !/^\d{4}-\d{2}$/.test(route.query.month) || !isValidCalendarDate(`${route.query.month}-01`))) throw createError({ statusCode: 400, get statusMessage() { return t('cms.choose_a_valid_calendar_month') } })
if (Object.hasOwn(route.query, 'date') && (typeof route.query.date !== 'string' || !isValidCalendarDate(route.query.date))) throw createError({ statusCode: 400, get statusMessage() { return t('cms.choose_a_valid_calendar_date') } })
if (typeof route.params.day === 'string' && !isValidCalendarDate(route.params.day)) throw createError({ statusCode: 400, get statusMessage() { return t('cms.choose_a_valid_calendar_day') } })
const router = useRouter()
const dashboardApi = props.personalScope ? applicationFetch : useDashboardApi()
const apiBase = props.personalScope ? '/api/account' : '/api/dashboard'
const realtime = props.personalScope ? null : useDashboardInvalidations()
const { filters, signature: filterSignature, query: filterQuery } = useAgendaFilters()

const timeZone = props.personalScope ? getLocalTimeZone() : (useDashboardOrganization().organization.value?.timezone ?? getLocalTimeZone())
const todayDate = today(timeZone)
const todayKey = todayDate.toString()

// The three views of Airbnb's calendar, and its multi-calendar of every home
// where the organization has homes, or of every place where it has restaurant
// locations, experiences or consultations; the URL carries which, and which
// month, so a reload lands where you were.
type CalendarView = 'list' | 'month' | 'year' | 'homes' | 'places'
const VIEWS: Record<CalendarView, { label: string; icon: string }> = {
  list: { get label() { return t('cms.list') }, icon: 'i-lucide-list' },
  month: { get label() { return t('cms.month') }, icon: 'i-lucide-layout-grid' },
  year: { get label() { return t('cms.year') }, icon: 'i-lucide-grid-3x3' },
  homes: { get label() { return t('cms.homes') }, icon: 'i-lucide-rows-3' },
  places: { get label() { return t('cms.places') }, icon: 'i-lucide-rows-4' },
}
const homesView = !props.personalScope && !props.sessionProduct && (props.capabilities?.modes.some(mode => mode.id === 'all_homes') ?? props.hasHomes)
const placesView = computed(() => !props.personalScope && !props.sessionProduct && props.hasPlaces)
// A business with homes opens on its multi-home grid, as Airbnb's and Hostaway's multi-calendars do; a view in the URL still wins.
const defaultView: CalendarView = props.capabilities?.default_mode === 'all_homes' || !props.capabilities && homesView ? 'homes' : 'month'
function requestedView(): CalendarView {
  const value = route.query.view
  if (value === 'list' || value === 'month' || value === 'year' || value === 'homes' && homesView || value === 'places' && placesView.value) return value
  return defaultView
}
const view = ref(requestedView())
watch(() => route.query.view, () => { view.value = requestedView() })
const selectCalendarMode: NonNullable<DashboardHost['selectCalendarMode']> = async (mode, date) => {
  if (mode === 'all_homes') return
  if (mode === 'homes') {
    await router.push({ path: `/dashboard/${route.params.org_slug}/products`, query: { kind: 'stay', location_id: route.query.location_id } })
    return
  }
  if (mode === 'places' && !placesView.value) throw new Error(t('cms.calendar_request_failed'))
  shownMonth.value = parseDate(date).set({ day: 1 })
  view.value = mode === 'bookings' ? 'list' : mode === 'availability' ? 'month' : 'places'
}
const gridView = computed(() => view.value === 'homes' || view.value === 'places')
const allHomesParams = computed(() => {
  const query = new URLSearchParams({ view: 'scope', org: String(route.params.org_slug) })
  if (typeof route.query.location_id === 'string') query.set('location_id', route.query.location_id)
  const from = typeof route.query.from === 'string' ? route.query.from
    : typeof route.query.date === 'string' ? route.query.date
      : typeof route.query.month === 'string' ? route.query.month + '-01' : undefined
  if (from) query.set('from', from)
  return query
})
const allHomesPath = computed(() => '/api/dashboard/bookings/calendar?' + allHomesParams.value)
const initialCalendarScope = shallowRef(props.calendarScope)
watch([allHomesPath, interfaceLocale, view], () => { initialCalendarScope.value = undefined }, { flush: 'sync' })
const allHomesInitial = computed(() => {
  const scope = initialCalendarScope.value
  return allHomesParams.value.size === 2 && isRecord(scope) && isRecord(scope.all_homes)
    && scope.all_homes.organization_id === organizationId ? scope : undefined
})

const searchLabel = computed(() => view.value === 'places' ? t('cms.search_places') : t('cms.search_bookings'))
const routeMonth = typeof route.query.month === 'string' && /^\d{4}-\d{2}$/.test(route.query.month) ? route.query.month : null
const routeDay = typeof route.params.day === 'string' ? route.params.day : null
const routeDate = typeof route.query.date === 'string' ? route.query.date : null
const shownMonth = shallowRef<CalendarDate>(routeDay ? parseDate(routeDay).set({ day: 1 }) : routeMonth ? firstOf(routeMonth) : routeDate ? parseDate(routeDate).set({ day: 1 }) : todayDate.set({ day: 1 }))
const shownYear = computed(() => shownMonth.value.year)
const monthKey = computed(() => monthKeyOf(shownMonth.value))

const viewItems = computed(() => [
  (Object.keys(VIEWS) as CalendarView[]).filter(key => (key !== 'homes' || homesView) && (key !== 'places' || placesView.value)).map(key => ({
    label: VIEWS[key].label,
    icon: VIEWS[key].icon,
    type: 'checkbox' as const,
    checked: view.value === key,
    onSelect: () => { view.value = key },
  })),
])
const locationItems = computed(() => locationOptions.value.map(option => ({ label: option.label, value: option.value, ...(option.imageUrl ? { avatar: { src: option.imageUrl } } : {}) })))

type CalendarBlock = { key: string; items: CalendarItem[] } & (
  | { status: 'loading' | 'ready' }
  | { status: 'error'; cause: unknown }
)
const EMPTY_MONTH: CalendarBlock = { key: '', status: 'loading', items: [] }

const calendarData = shallowRef(new Map<string, CalendarBlock>())
const locations = ref<AgendaLocation[]>([])
const availableKinds = ref<AgendaKind[]>([])
const generation = ref(0)
const month = computed<CalendarBlock>(() => calendarData.value.get(monthKey.value) ?? EMPTY_MONTH)

// With one location chosen the tiles say which days it cannot take — its own
// closures and the weekdays its hours never open. Across every location there
// is no one answer, so nothing is struck.
const isLocationHours = (value: unknown): value is { location: CalendarLocation } =>
  isRecord(value) && isRecord(value.location) && typeof value.location.id === 'string' && typeof value.location.status === 'string'
  && typeof value.location.updated_at === 'string' && 'opening_hours' in value.location && 'special_hours' in value.location
const isPlaceDates = (value: unknown): value is { place: { id: string } } => isRecord(value) && isRecord(value.place) && typeof value.place.id === 'string' && Array.isArray(value.days)
const organizationId = props.personalScope ? null : useDashboardOrganizationId()

const sessionProduct = computed(() => props.sessionProduct)
const productLocations = computed(() => (sessionProduct.value?.locations ?? []).map(placement => {
  const location = props.sessionLocations?.find(entry => entry.id === placement.location_id)
  if (!location) throw createError({ statusCode: 500, get statusMessage() { return t('cms.a_saved_offering_location_could_not_be_loaded') } })
  return location
}))
const scope = computed(() => filters.locationId === AGENDA_FILTER_ALL ? null : filters.locationId)
const physicalLocation = computed(() => productLocations.value.find(location => location.id === scope.value) ?? null)
const scopeError = computed(() => {
  if (!sessionProduct.value || !scope.value) return ''
  if (scope.value === 'online') return sessionProduct.value.booking?.held_online ? '' : t('cms.this_offering_does_not_have_online_availability')
  return physicalLocation.value ? '' : t('cms.this_location_is_not_assigned_to_the_offering')
})
const canCreate = computed(() => Boolean(sessionProduct.value?.booking && !scopeError.value && (physicalLocation.value ? physicalLocation.value.status === 'active' : scope.value !== 'online' && productLocations.value.some(location => location.status === 'active'))))
const providerHours = computed(() => Boolean(sessionProduct.value?.booking?.held_online && (scope.value === 'online' || !scope.value && !productLocations.value.some(location => location.status === 'active'))))
const creationUnavailable = computed(() => {
  const product = sessionProduct.value
  if (!product?.booking || canCreate.value || providerHours.value || scopeError.value) return null
  const office = product.kind === 'service'
  return {
    get message() { return physicalLocation.value ? t('cms.value_1_is_inactive', { value_1: physicalLocation.value.title }) : t('cms.no_active_value_1_is_assigned_to_this_value_2', { value_1: office ? t('cms.office_5cc3f8') : t('cms.location_e6eaea'), value_2: office ? t('cms.consultation') : t('cms.experience') }) },
    get label() { return office ? t('cms.edit_offices') : t('cms.edit_locations') },
    to: `/dashboard/${route.params.org_slug}/products/${product.id}/locations`,
  }
})
function addTo(date?: string) {
  return { path: `/dashboard/${route.params.org_slug}/calendar/sessions/new`, query: { product_id: sessionProduct.value?.id, location_id: physicalLocation.value?.id, date, month: monthKey.value, view: view.value === 'month' && defaultView === 'month' ? undefined : view.value } }
}
const addAvailabilityTo = computed(() => addTo(openDay.value ?? undefined))

const availabilityLocationId = computed(() => filters.locationId === AGENDA_FILTER_ALL && locations.value.length === 1 ? locations.value[0]!.id : filters.locationId)
const { data: locationReply, error: locationError, refresh: refreshLocation } = await useAsyncData(
  () => `calendar-location:${organizationId}:${availabilityLocationId.value}`,
  async () => props.sessionProduct || availabilityLocationId.value === AGENDA_FILTER_ALL || !organizationId
    ? null
    : (await dashboardApi<{ location: CalendarLocation }>(`/api/organizations/${organizationId}/locations/${availabilityLocationId.value}`, { validate: isLocationHours })).location,
)
const chosenLocation = computed(() => locationReply.value?.id === availabilityLocationId.value ? locationReply.value : null)
function isUnavailableKey(key: string): boolean {
  if (sessionProduct.value) return false
  const record = chosenLocation.value
  if (!record) return false
  if (record.status !== 'active') return true
  const special = parseSpecialHours(record.special_hours)
  if (closureOnDate(special, key)) return true
  const intervals = getDateIntervals(parseOpeningHours(record.opening_hours), special, key)
  return intervals !== null && intervals.length === 0
}

function putBlock(block: CalendarBlock): void {
  calendarData.value = new Map(calendarData.value).set(block.key, block)
}
function monthKeyOf(date: CalendarDate): string {
  return `${date.year}-${String(date.month).padStart(2, '0')}`
}
function firstOf(key: string): CalendarDate {
  const [year, monthNumber] = key.split('-').map(Number)
  return new CalendarDate(year!, monthNumber!, 1)
}
const periodLabel = computed(() => view.value === 'year'
  ? String(shownYear.value)
  : formatCalendarDate(shownMonth.value.toString(), interfaceLocale.value, { month: 'long', year: 'numeric' }))

/** Tailwind's 42 cells: the month, padded to whole weeks from Sunday. */
function cellsOf(first: CalendarDate): Array<{ key: string; number: number; inMonth: boolean }> {
  const start = first.subtract({ days: getDayOfWeek(first, 'en-US') })
  return Array.from({ length: 42 }, (_, index) => {
    const date = start.add({ days: index })
    return { key: date.toString(), number: date.day, inMonth: date.month === first.month }
  })
}
const days = computed(() => cellsOf(shownMonth.value))
const monthDays = computed(() => {
  const count = shownMonth.value.add({ months: 1 }).subtract({ days: 1 }).day
  return Array.from({ length: count }, (_, index) => shownMonth.value.add({ days: index }).toString())
})
const scheduledDays = computed(() => monthDays.value.filter(dayKey => itemsOn(dayKey).length))
const yearKeys = computed(() => Array.from({ length: 12 }, (_, index) => `${shownYear.value}-${String(index + 1).padStart(2, '0')}`))
const yearMonths = computed(() => yearKeys.value.map((key) => {
  const first = firstOf(key)
  const block = calendarData.value.get(key) ?? { ...EMPTY_MONTH, key }
  return { ...block, label: formatCalendarDate(first.toString(), interfaceLocale.value, { month: 'long' }), days: cellsOf(first) }
}))

const isAgendaItem = (value: unknown): value is AgendaItem =>
  isRecord(value) && typeof value.id === 'string' && typeof value.kind === 'string'
  && typeof value.starts_at === 'string' && typeof value.day_key === 'string'
  && typeof value.timezone === 'string' && typeof value.title === 'string'
  && typeof value.status === 'string' && (value.to === null || typeof value.to === 'string')
const isLocation = (value: unknown): value is AgendaLocation => isRecord(value) && typeof value.id === 'string' && typeof value.title === 'string'
const isAgendaPayload = (value: unknown): value is AgendaPayload =>
  isRecord(value) && Array.isArray(value.items) && value.items.every(isAgendaItem)
  && Array.isArray(value.available_kinds) && value.available_kinds.every(kind => AGENDA_KINDS.includes(kind as AgendaKind))
  && Array.isArray(value.locations) && value.locations.every(isLocation)

const places = (count: number) => `${count} ${count === 1 ? 'place' : 'places'}`

async function loadBlock(key: string, signal?: AbortSignal): Promise<void> {
  const dayOnly = key.length === 10
  const first = dayOnly ? parseDate(key) : firstOf(key)
  const last = dayOnly ? first : first.add({ months: 1 }).subtract({ days: 1 })
  const requested = generation.value
  putBlock({ key, status: 'loading', items: [] })
  try {
    const product = sessionProduct.value
    if (product) {
      if (scopeError.value) throw createError({ statusCode: 404, statusMessage: scopeError.value })
      // UTC bounds include the full local month even when a saved session's
      // timezone differs from the location's current configuration.
      const range = sessionCalendarMonth(key)
      const payload = await dashboardApi(`/api/editor/organizations/${organizationId}/products/${product.id}/sessions`, {
        query: { from: range.from, to: range.to },
        validate: isSessionsResponse,
        signal,
      })
      if (requested !== generation.value) return
      const items: CalendarSessionItem[] = payload.sessions.flatMap(session => {
        const dayKey = range.dayOf(session)
        if (!dayKey || (scope.value === 'online' ? session.location_id !== null : scope.value && session.location_id !== scope.value)) return []
        const location = session.location_id ? props.sessionLocations?.find(entry => entry.id === session.location_id) : null
        if (session.location_id && !location) throw new Error(t('cms.a_scheduled_time_s_saved_location_could_not_be_loaded'))
        return [{
          id: session.id, kind: 'session', day_key: dayKey, session,
          starts_at: session.starts_at, timezone: session.timezone, show_time_zone: true,
          title: product.name,
          get subtitle() { return t('cms.value_1_reserved_value_2', { value_1: places(session.claimed), value_2: session.capacity === null ? '' : ` · ${places(session.capacity)}` }) },
          status: session.status, location_title: location?.title ?? 'Online', guest_image_url: null,
          resource_image_url: mediaStillUrl(product.image),
          to: router.resolve({ path: `${level.path.value}/sessions/${session.id}`, query: { product_id: product.id, location_id: session.location_id ? productLocations.value.some(entry => entry.id === session.location_id) ? session.location_id : undefined : product.booking?.held_online ? 'online' : undefined, date: dayKey, month: key } }).fullPath,
        }]
      })
      putBlock({ key, status: 'ready', items })
      return
    }
    const payload = await dashboardApi<AgendaPayload>(`${apiBase}/agenda`, {
      query: { from: first.toString(), to: last.toString(), ...filterQuery.value },
      validate: isAgendaPayload,
      signal,
    })
    if (requested !== generation.value) return
    locations.value = payload.locations
    availableKinds.value = payload.available_kinds
    putBlock({ key, status: 'ready', items: payload.items })
  } catch (cause) {
    if (requested !== generation.value) return
    putBlock({ key, status: 'error', cause, items: [] })
  }
}

// An existing month can serve its days. The homes and places grids only need
// one day when there is no matching month already loaded.
function dayReadKey(date: string) {
  const key = date.slice(0, 7)
  const block = calendarData.value.get(key)
  return gridView.value && (!block || block.status === 'error') ? date : key
}

async function ensureLoaded(keys: string[]): Promise<void> {
  await Promise.all(keys.filter(key => calendarData.value.get(key)?.status !== 'ready' && calendarData.value.get(key)?.status !== 'loading').map(key => loadBlock(key)))
}
function neededKeys(): string[] {
  const months = view.value === 'year' ? yearKeys.value : gridView.value ? [] : [monthKey.value]
  const opened = openDay.value ? dayReadKey(openDay.value) : null
  return opened && !months.includes(opened) ? [...months, opened] : months
}
async function resetMonths(): Promise<void> {
  generation.value += 1
  calendarData.value = new Map()
  await ensureLoaded(neededKeys())
}

const itemsByDay = computed(() => {
  const groups = new Map<string, CalendarItem[]>()
  for (const block of calendarData.value.values()) {
    for (const item of block.items) {
      const days = [item.day_key]
      if (item.kind === 'stay' && item.ends_at) {
        const last = localNow(item.timezone, new Date(item.ends_at)).date
        for (let day = parseDate(item.day_key).add({ days: 1 }); day.toString() <= last; day = day.add({ days: 1 })) days.push(day.toString())
      }
      for (const day of days) {
        const rows = groups.get(day) ?? []
        if (!rows.some(row => row.id === item.id)) groups.set(day, [...rows, item])
      }
    }
  }
  return groups
})
const search = computed(() => typeof route.query.q === 'string' ? route.query.q : '')
function setSearch(value: string | number) {
  void router.replace({ query: { ...route.query, q: String(value ?? '') || undefined } })
}
function itemsOn(dayKey: string): CalendarItem[] {
  const items = itemsByDay.value.get(dayKey) ?? []
  return search.value ? items.filter(item => matchesSearch(search.value, [item.title, item.subtitle, item.location_title, 'name' in item ? item.name : null])) : items
}

// The business's bookings found by the search, across every date, newest first.
type FoundBooking = { unit: 'nights' | 'slot'; booking_id: string; status: string; product_name: string; guest_name: string | null; day: string }
type FoundBookings = { bookings: FoundBooking[]; pagination: { next_offset: number | null } }
const isFoundBookings = (value: unknown): value is FoundBookings => isRecord(value) && Array.isArray(value.bookings) && isRecord(value.pagination)
  && (value.pagination.next_offset === null || (Number.isInteger(value.pagination.next_offset) && Number(value.pagination.next_offset) >= 0))
  && value.bookings.every(booking => isRecord(booking) && typeof booking.booking_id === 'string' && Boolean(booking.booking_id.trim())
    && typeof booking.day === 'string' && isValidCalendarDate(booking.day)
    && typeof booking.product_name === 'string' && Boolean(booking.product_name.trim()) && typeof booking.status === 'string'
    && (booking.guest_name === null || typeof booking.guest_name === 'string'))
const bookingSearch = computed(() => props.personalScope || props.sessionProduct || view.value === 'homes' ? '' : search.value.trim())
const foundBookings = shallowRef<FoundBooking[]>([])
const foundNext = ref<number | null>(null)
const foundError = ref<unknown>(null)
const finding = ref(false)
async function openFoundBooking(booking: FoundBooking, event: MouseEvent): Promise<void> {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
  event.preventDefault()
  await router.replace({ path: route.path, query: { ...route.query, q: undefined, from: view.value === 'places' ? booking.day : undefined, date: booking.day, month: booking.day.slice(0, 7) } })
  await navigateTo(bookingEditorPath(String(route.params.org_slug), booking.booking_id))
}
async function findBookings(q: string, offset: number): Promise<void> {
  finding.value = true
  foundError.value = null
  try {
    const page = await dashboardApi<FoundBookings>('/api/dashboard/bookings/search', { query: { q, offset }, validate: isFoundBookings })
    if (q !== bookingSearch.value) return
    foundBookings.value = offset ? [...foundBookings.value, ...page.bookings] : page.bookings
    foundNext.value = page.pagination.next_offset
  } catch (error) {
    if (q === bookingSearch.value) foundError.value = error
  } finally {
    if (q === bookingSearch.value) finding.value = false
  }
}
watch(bookingSearch, (q, _previous, onCleanup) => {
  foundBookings.value = []
  foundNext.value = null
  foundError.value = null
  finding.value = Boolean(q)
  if (!q || import.meta.server) return
  const timer = setTimeout(() => { void findBookings(q, 0) }, 250)
  onCleanup(() => clearTimeout(timer))
}, { immediate: true })
// A tile counts what is still happening; a cancelled booking is listed on its
// day, marked, and not counted.
function countFor(dayKey: string): number {
  return itemsOn(dayKey).filter(item => item.status !== 'cancelled').length
}
function timeOf(item: CalendarItem): string {
  return item.starts_at.includes('T') ? formatTimestamp(item.starts_at, interfaceLocale.value, item.timezone, { hour: 'numeric', minute: '2-digit' }) : 'Time not set'
}

// The open day is the route below this level, so a reload and a deep link ring
// the same tile, and Back from the leaf clears it.
const level = useRouteLevel()
const openDay = computed(() => typeof route.params.day === 'string' ? route.params.day : null)
provide(calendarDayKey, {
  location: chosenLocation,
  locations: computed(() => locationItems.value.filter(item => item.value !== AGENDA_FILTER_ALL)),
  locationError,
  refreshLocation,
  read(date) {
    const block = calendarData.value.get(dayReadKey(date)) ?? EMPTY_MONTH
    const items = sessionProduct.value ? itemsOn(date) : itemsByDay.value.get(date) ?? []
    return { items: block.status === 'ready' ? items : [], status: block.status,
      error: block.status === 'error' ? block.cause : null }
  },
})
function dayTo(dayKey: string) {
  return { path: `${level.path.value}/${dayKey}`, query: route.query }
}
function openDayAt(dayKey: string): void {
  void navigateTo(dayTo(dayKey))
}

function step(direction: 1 | -1): void {
  shownMonth.value = shownMonth.value.add(view.value === 'year' ? { years: direction } : { months: direction })
}
function goToToday(): void {
  shownMonth.value = todayDate.set({ day: 1 })
}
// A month chosen from the year opens the month view on it.
function openMonth(key: string): void {
  shownMonth.value = firstOf(key)
  view.value = 'month'
}

// Select dates — Airbnb's Select nights. A first tap starts the range, a
// second ends it (either order), a third starts over.
const selecting = ref(false)
const selection = reactive<{ start: string | null; end: string | null }>({ start: null, end: null })
const writing = ref<'block' | 'open' | null>(null)
const writeError = ref<unknown>(null)

function startSelecting(): void {
  selecting.value = true
  selection.start = null
  selection.end = null
  writeError.value = null
  if (typeof route.params.day === 'string') void navigateTo({ path: level.path.value, query: route.query })
}
function stopSelecting(): void {
  selecting.value = false
  selection.start = null
  selection.end = null
}
function extendSelection(day: string): void {
  if (!selection.start || selection.end) {
    selection.start = day
    selection.end = null
    return
  }
  if (day < selection.start) {
    selection.end = selection.start
    selection.start = day
  } else {
    selection.end = day
  }
}
const selectionRange = computed(() => selection.start ? { from: selection.start, to: selection.end ?? selection.start } : null)
const selectionDays = computed(() => {
  const range = selectionRange.value
  if (!range) return 0
  return parseDate(range.to).compare(parseDate(range.from)) + 1
})
const selectionCountLabel = computed(() => selectionDays.value === 1 ? t('cms.1_day') : t('cms.value_1_days', { value_1: selectionDays.value }))
const selectionLabel = computed(() => {
  const range = selectionRange.value
  if (!range) return t('cms.choose_a_start_date')
  const from = formatCalendarDate(range.from, interfaceLocale.value, { month: 'short', day: 'numeric' })
  if (!selection.end) return t('cms.value_1_choose_an_end_date_or_block_this_day', { value_1: from })
  return `${from} – ${formatCalendarDate(range.to, interfaceLocale.value, { month: 'short', day: 'numeric' })}`
})
const selectionHint = computed(() => writeError.value
  ? getErrorMessage(writeError.value, t('cms.the_dates_were_not_saved'))
  : selectionRange.value ? t('cms.value_1_selected', { value_1: selectionCountLabel.value }) : t('cms.tap_a_day_to_start'))

function inSelection(dayKey: string): boolean {
  const range = selectionRange.value
  return !!range && dayKey >= range.from && dayKey <= range.to
}
function isSelectionEdge(dayKey: string): boolean {
  const range = selectionRange.value
  return !!range && (dayKey === range.from || dayKey === range.to)
}

async function writeSelection(action: 'block' | 'open'): Promise<void> {
  const record = chosenLocation.value
  const range = selectionRange.value
  if (!record || !range) return
  writing.value = action
  writeError.value = null
  try {
    // The one dates write every calendar uses: the place's closures, read back.
    await dashboardApi(`/api/dashboard/places/location/${record.id}/dates`, {
      method: 'PUT',
      body: { from: range.from, to: addLocalDays(range.to, 1), closed: action === 'block', updated_at: record.updated_at },
      validate: isPlaceDates,
    })
    await refreshLocation()
    stopSelecting()
  } catch (cause) {
    // A refusal means the location moved under us; the next attempt starts
    // from what is there now.
    writeError.value = cause
    await refreshLocation()
  } finally {
    writing.value = null
  }
}

const locationOptions = computed(() => [
  { get label() { return t('cms.all_locations') }, value: AGENDA_FILTER_ALL, imageUrl: null as string | null },
  ...(sessionProduct.value
    ? productLocations.value.map(location => ({ get label() { return location.status === 'active' ? location.title : t('cms.value_1_inactive_60c3bf', { value_1: location.title }) }, value: location.id, imageUrl: location.picture_url }))
    : locations.value.map(location => ({ label: location.title, value: location.id, imageUrl: location.image_url }))),
  ...(sessionProduct.value?.booking?.held_online ? [{ get label() { return t('cms.online') }, value: 'online', imageUrl: null }] : []),
])

if (organizationId) provide(calendarSessionsKey, {
  product: sessionProduct, organizationId, locations: productLocations, allLocations: computed(() => props.sessionLocations ?? []),
  locationId: computed(() => physicalLocation.value?.id ?? null), scope, location: physicalLocation,
  itemsOn, status: computed(() => month.value.status), error: computed(() => month.value.status === 'error' ? month.value.cause : null),
  addTo, canCreate, providerHours, creationUnavailable,
  refresh: async (date) => {
    const next = parseDate(date)
    view.value = 'month'
    shownMonth.value = next.set({ day: 1 })
    await nextTick()
    // Invalidate old reads; an explicit native signal also prevents the shared
    // transport from coalescing this required readback with a pre-write GET.
    generation.value += 1
    calendarData.value = new Map()
    await loadBlock(monthKey.value, new AbortController().signal)
    const saved = calendarData.value.get(monthKey.value)
    if (saved?.status === 'error') throw saved.cause
    if (saved?.status !== 'ready') throw new Error(t('cms.the_saved_availability_could_not_be_read_back'))
  },
})

// Carry the first scoped agenda into hydration before letting the grid and the
// day panel mount. Subsequent date and filter changes use the same reader.
const app = useNuxtApp()
const initialKeys = neededKeys()
if (initialKeys.length && (import.meta.server || app.isHydrating) && !props.personalScope) {
  const { data: initial } = await useAsyncData(`calendar-agenda:${route.fullPath.split('#')[0]}`, async () => {
    await ensureLoaded(initialKeys)
    return { blocks: [...calendarData.value.values()], locations: locations.value, kinds: availableKinds.value }
  })
  if (initial.value) {
    calendarData.value = new Map(initial.value.blocks.map(block => [block.key, block]))
    locations.value = initial.value.locations
    availableKinds.value = initial.value.kinds
  }
} else {
  await ensureLoaded(initialKeys)
}

// The URL says which view and which month; the data follows the period.
watch([view, monthKey], ([, month], [, previousMonth]) => {
  if (selecting.value) stopSelecting()
  void router.replace({ query: { ...route.query, view: view.value === 'month' && defaultView === 'month' ? undefined : view.value,
    month: month === monthKeyOf(todayDate) ? undefined : month,
    date: month === previousMonth ? route.query.date : undefined,
    from: gridView.value && month === previousMonth ? route.query.from : undefined } })
  void ensureLoaded(neededKeys())
})

// The filters own their place in the URL; the months reload for the new answer.
watch(filterSignature, () => {
  void resetMonths()
})
watch(openDay, (date) => {
  if (!date) return
  if (date.slice(0, 7) !== monthKey.value) shownMonth.value = parseDate(date).set({ day: 1 })
  void ensureLoaded(neededKeys())
}, { immediate: true })
if (realtime) {
  watch(realtime.event, event => {
    if (event?.type === 'access.changed') initialCalendarScope.value = undefined
    if (event?.type === 'stay.changed' || event?.type === 'nights.changed') void resetMonths()
  })
  watch(realtime.reconnectEpoch, epoch => { if (epoch > 0) void resetMonths() })
}
</script>
