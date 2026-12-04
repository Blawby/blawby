<template>
  <!-- The places calendar selects the same date range across locations and offerings. -->
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="min-h-0 flex-1" :class="selection && pane ? 'grid grid-cols-[minmax(0,1fr)_24rem] grid-rows-[minmax(0,1fr)] gap-6' : 'flex flex-col'">
      <div class="flex min-h-0 min-w-0 flex-col">
        <header class="flex items-center justify-between gap-3 py-2">
          <h2 class="min-w-0 truncate text-base font-semibold text-highlighted">{{ windowLabel }}</h2>
          <div class="flex items-center gap-1">
            <UButton icon="i-lucide-chevrons-left" color="neutral" variant="ghost" square class="hidden size-10 justify-center rounded-full sm:inline-flex" :aria-label="$t('cms.previous_month')" @click="step(-30)" />
            <UButton icon="i-lucide-chevron-left" color="neutral" variant="ghost" square class="size-10 justify-center rounded-full" :aria-label="$t('cms.previous_week')" @click="step(-7)" />
            <UButton :label="$t('cms.today')" color="neutral" variant="ghost" class="h-10 rounded-full px-4" @click="goToToday" />
            <UButton icon="i-lucide-chevron-right" color="neutral" variant="ghost" square class="size-10 justify-center rounded-full" :aria-label="$t('cms.next_week')" @click="step(7)" />
            <UButton icon="i-lucide-chevrons-right" color="neutral" variant="ghost" square class="hidden size-10 justify-center rounded-full sm:inline-flex" :aria-label="$t('cms.next_month')" @click="step(30)" />
          </div>
        </header>
        <DashboardEmptyState v-if="error" :failure="error" :title="words.loadError" :description="getErrorMessage(error, $t('cms.calendar_request_failed'))" :actions="[{ label: $t('cms.try_again'), color: 'neutral', variant: 'soft', onClick: () => refresh() }]" />
        <DashboardContentLoading v-else-if="status === 'pending' && !windowData" :label="$t('cms.loading_calendar')" />
        <DashboardEmptyState v-else-if="windowData && !rows.length && status === 'success' && hasRequestedWindow" :illustration="search ? '/images/empty-states/search-empty.webp' : '/images/empty-states/locations.webp'" :title="search ? $t('cms.no_results_for_value_1', { value_1: search }) : words.none" />
        <!-- The grid is its own scroller on both axes, edge to edge like Airbnb's multi-calendar: the day header pins to its top and the place column to its left, the corner over both. -->
        <ul v-else-if="windowData && listOnly && rows.length" class="divide-y divide-default">
          <li v-for="row in rows" :key="row.id">
            <NuxtLink :to="row.to" class="block py-3 font-medium">{{ row.name }}</NuxtLink>
          </li>
        </ul>
        <div v-else-if="windowData && !listOnly" class="-mx-4 min-h-0 overflow-auto overscroll-contain border-y border-default sm:-mx-6" :aria-busy="status === 'pending'" :inert="!hasRequestedWindow" :data-testid="`${words.testId}-grid`">
          <div
            ref="gridElement"
            class="grid w-max select-none [--place-column:10rem] sm:[--place-column:14rem]"
            role="grid"
            :aria-label="words.gridLabel"
            :aria-multiselectable="true"
            :style="{ gridTemplateColumns: `var(--place-column) repeat(${dates.length}, 4rem)` }"
            @pointermove="dragTo"
          >
            <div role="row" class="contents">
              <div role="columnheader" class="sticky left-0 top-0 z-30 border-b border-r border-default bg-default" />
              <div v-for="day in dates" :key="day" role="columnheader" :data-date="day" class="sticky top-0 z-20 border-b border-default px-1 py-1 text-center text-xs sm:py-2" :class="day === todayKey ? 'bg-[color-mix(in_oklab,var(--ui-primary)_10%,var(--ui-bg))]' : 'bg-default'">
                <span class="block text-muted">{{ day.endsWith('-01') || day === dates[0] ? formatCalendarDate(day, interfaceLocale, { month: 'short' }) : formatCalendarDate(day, interfaceLocale, { weekday: 'short' }) }}</span>
                <span class="block font-semibold" :class="day === todayKey ? 'text-primary' : 'text-highlighted'">{{ Number(day.slice(-2)) }}</span>
              </div>
            </div>
            <div v-for="(row, rowIndex) in rows" :key="row.id" role="row" class="contents">
              <div role="rowheader" class="sticky left-0 z-20 flex min-w-0 items-center gap-2 border-b border-r border-default bg-default px-2 py-1 sm:px-3" :class="selectedRow(row.id) ? 'shadow-[inset_3px_0_0_var(--ui-primary)]' : undefined">
                <UCheckbox v-if="selection" :model-value="selectedRow(row.id)" :aria-label="$t('cms.include_value_1', { value_1: row.name })" :disabled="editor.busy.value" @update:model-value="includeRow(row.id, Boolean($event))" />
                <NuxtLink :to="row.to" class="flex min-w-0 flex-1 flex-col hover:underline" :data-place="row.id">
                  <span class="truncate text-sm font-medium text-highlighted" :title="row.name">{{ row.name }}</span>
                  <span class="hidden truncate text-xs text-muted sm:block" :title="row.place.detail">{{ row.place.detail }}</span>
                </NuxtLink>
              </div>
              <div class="relative grid border-b border-default" :data-row-index="rowIndex" :style="{ gridColumn: `2 / span ${dates.length}`, gridTemplateColumns: `repeat(${dates.length}, 4rem)` }">
                <button
                  v-for="(cell, index) in row.cells"
                  :key="cell.date"
                  type="button"
                  role="gridcell"
                  :aria-selected="inSelection(rowIndex, index)"
                  :aria-label="cell.title"
                  :tabindex="cursor.row === rowIndex && cursor.day === index ? 0 : -1"
                  class="relative flex flex-col border-r border-default px-1.5 text-left text-xs leading-4 tabular-nums outline-none hover:bg-elevated focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-inverted"
                  :class="[
                    'min-h-16 justify-end py-1 sm:min-h-18',
                    cell.open ? 'bg-default text-highlighted' : 'bg-elevated/60 text-muted',
                    inSelection(rowIndex, index) && !chosenWeekday(cell.date) ? 'text-dimmed' : '',
                  ]"
                  :style="{ gridRow: 1, gridColumn: index + 1 }"
                  :title="cell.title"
                  :data-night="cell.date"
                  @pointerdown="startDrag($event, rowIndex, index)"
                  @click="choose(rowIndex, index)"
                  @keydown="keydown($event, rowIndex, index)"
                  @focus="cursor = { row: rowIndex, day: index }"
                >
                  <span v-if="cell.label" class="truncate" :class="cell.strike ? 'line-through' : ''">{{ cell.label }}</span>
                </button>
                <div v-if="dates.includes(todayKey)" class="pointer-events-none relative z-[1] bg-primary/10" :style="{ gridRow: 1, gridColumn: dates.indexOf(todayKey) + 1 }" aria-hidden="true" />
                <div
                  v-for="(piece, pieceIndex) in pills(rowIndex)"
                  :key="piece.column"
                  class="pointer-events-none z-[5] mx-0.5 flex h-10 min-w-0 items-center self-center rounded-lg px-2.5 text-xs font-semibold text-highlighted ring-2 ring-inset ring-inverted"
                  :style="{ gridRow: 1, gridColumn: `${piece.column} / span ${piece.span}` }"
                  :data-testid="`${words.testId}-selection`"
                  aria-hidden="true"
                >
                  <span v-if="pieceIndex === 0" class="truncate">{{ piece.label }}</span>
                </div>
                <NuxtLink
                  v-for="bar in row.bars"
                  :key="bar.key"
                  :to="bar.to"
                  :prefetch="false"
                  class="z-10 mx-0.5 flex h-8 min-w-0 items-center gap-1.5 self-center rounded-lg bg-primary px-2 text-xs font-medium text-inverted"
                  :style="{ gridRow: 1, gridColumn: bar.column, backgroundColor: STAY_CHANNEL_COLORS.direct }"
                  :title="bar.title"
                  :data-booked="bar.date"
                >
                  <span class="truncate">{{ bar.label }}</span>
                </NuxtLink>
              </div>
            </div>
          </div>
        </div>
      </div>
      <aside v-if="selection && pane && targets.length" class="max-h-full self-start overflow-y-auto rounded-2xl p-5 ring ring-default">
        <StayNightInspector v-bind="inspectorProps" v-on="editor.listeners" @clear="clearSelection" @weekdays="setWeekdays" />
      </aside>
    </div>
    <div v-if="selection && !pane && !drawerOpen" class="fixed inset-x-3 bottom-20 z-30 flex items-center justify-between gap-3 rounded-xl bg-inverted px-4 py-3 text-sm font-medium text-inverted shadow-lg" :data-testid="`${words.testId}-hint`">
      <span class="min-w-0 truncate">{{ awaitingEnd ? $t('cms.value_1_tap_the_last_value_2', { value_1: formatCalendarDate(selection.from, interfaceLocale, { weekday: 'short', month: 'short', day: 'numeric' }), value_2: words.unit }) : `${selectionLabel} · ${scopeLabel}` }}</span>
      <div class="flex shrink-0 items-center gap-1">
        <UButton :label="$t('cms.edit')" color="neutral" variant="solid" class="bg-default text-highlighted hover:bg-elevated" @click="drawerOpen = true" />
        <UButton :label="$t('cms.cancel')" color="neutral" variant="link" class="text-inverted" @click="clearSelection" />
      </div>
    </div>
    <UDrawer
      v-if="selection && !pane && targets.length"
      :open="drawerOpen"
      :title="$t('cms.selected_value_1', { value_1: words.units })"
      :description="`${selectionLabel} · ${scopeLabel}`"
      :dismissible="!editor.busy.value"
      no-body-styles
      handle-only
      :ui="{ content: 'max-h-[85dvh] rounded-t-3xl', header: 'sr-only', body: 'overflow-y-auto' }"
      @update:open="closeDrawer"
    >
      <template #body>
        <StayNightInspector v-bind="inspectorProps" v-on="editor.listeners" @clear="clearSelection" @weekdays="setWeekdays" />
      </template>
    </UDrawer>
  </div>
</template>

<script setup lang="ts">
import { matchesSearch } from '~/shared/search'
import { getLocalTimeZone, parseDate, today } from '@internationalized/date'
import { useEventListener } from '@vueuse/core'
import type { LocationQueryRaw, RouteLocationRaw } from 'vue-router'
import type { Place, PlaceDay } from '~/server/domain/places'
import { STAY_CHANNEL_COLORS } from '~/shared/bookings'
import { addLocalDays, formatCalendarDate, isValidCalendarDate, isValidTimezone } from '~/utils/timezone'
import { getErrorMessage } from '~/utils/errors'
import { isPlaceDay, nightWeekday, placeDaySource, useStayNightEditor } from '~/composables/useStayNightEditor'
import StayNightInspector from './StayNightInspector.vue'
const { t, locale: interfaceLocale } = useI18n()


interface PlacesPayload { from: string; to: string; places: { place: Place; days: PlaceDay[] }[]; manage: boolean }
interface GridBar { key: string; date: string; column: number; label: string; title: string; to: RouteLocationRaw }
interface GridCell { date: string; open: boolean; held: boolean; label: string; strike: boolean; title: string }
interface GridRow { id: string; name: string; to: RouteLocationRaw; cells: GridCell[]; bars: GridBar[]; place: Place; days: PlaceDay[] }

// The server's Calendar document names the places window to read and the date it opens on.
const props = defineProps<{ endpoint: string; date: string; listOnly?: true }>()
const words = { unit: 'date', units: 'dates', rows: 'places', span: 'dates', none: 'No places yet.', gridLabel: 'Days at every place', loadError: 'The places calendar could not be loaded', testId: 'places' }
// Today and thirty days after it, paged by a week or a month; the URL keeps where you were and what is selected.
const WINDOW_DAYS = 31
const route = useRoute()
const router = useRouter()
const orgSlug = String(route.params.org_slug)
const api = useDashboardApi()
const pane = useDashboardPane()
const todayKey = today(useDashboardOrganization().organization.value?.timezone ?? getLocalTimeZone()).toString()
if (Object.hasOwn(route.query, 'from') && (typeof route.query.from !== 'string' || !isValidCalendarDate(route.query.from))) throw createError({ statusCode: 400, get statusMessage() { return t('cms.choose_a_valid_first_value_1', { value_1: words.unit }) } })
const from = computed(() => typeof route.query.from === 'string' ? route.query.from : props.date)
const search = computed(() => typeof route.query.q === 'string' ? route.query.q : '')
// Hold the rows in place while verifying a save.
const appliedSearch = ref(search.value)

/** The selection: the same days, [from, to), at each named row, narrowed to weekdays when any are named. */
const selection = computed(() => {
  const rowsQuery = route.query[words.rows]
  const spanQuery = route.query[words.span]
  if (rowsQuery === undefined && spanQuery === undefined) return null
  const [first, end] = typeof spanQuery === 'string' ? spanQuery.split('..') : []
  const ids = typeof rowsQuery === 'string' ? rowsQuery.split(',').filter(Boolean) : []
  if (!ids.length || !first || !end || !isValidCalendarDate(first) || !isValidCalendarDate(end) || end <= first) throw createError({ statusCode: 400, get statusMessage() { return t('cms.choose_valid_value_1_and_value_2', { value_1: words.rows, value_2: words.units }) } })
  return { rows: ids, from: first, to: end }
})
const to = computed(() => addLocalDays(from.value, WINDOW_DAYS))
const requestedDates = computed(() => Array.from({ length: WINDOW_DAYS }, (_, index) => addLocalDays(from.value, index)))
const weekdays = computed<number[] | null>(() => {
  const value = route.query.weekdays
  if (value === undefined) return null
  const days = typeof value === 'string' ? value.split(',').map(part => part ? Number(part) : NaN) : []
  if (!days.length || days.some(day => !Number.isInteger(day) || day < 0 || day > 6) || new Set(days).size !== days.length) throw createError({ statusCode: 400, get statusMessage() { return t('cms.choose_valid_weekdays') } })
  return [...days].sort()
})

const isText = (value: unknown) => value === null || typeof value === 'string'
const isPlace = (value: unknown): value is Place => isRecord(value) && (value.kind === 'location' || value.kind === 'offering') && typeof value.id === 'string' && typeof value.name === 'string' && typeof value.detail === 'string'
  && isText(value.slug) && typeof value.timezone === 'string' && isValidTimezone(value.timezone) && isText(value.updated_at)
  && (value.provider === null || isRecord(value.provider) && typeof value.provider.member_id === 'string' && typeof value.provider.name === 'string')
const isWindow = (value: unknown): value is Record<string, unknown> & { manage: boolean } => isRecord(value) && value.from === from.value && value.to === to.value && typeof value.manage === 'boolean'
const isPlacesPayload = (value: unknown): value is PlacesPayload => isWindow(value) && Array.isArray(value.places)
  && value.places.every(entry => isRecord(entry) && isPlace(entry.place) && Array.isArray(entry.days) && entry.days.length === WINDOW_DAYS && entry.days.every((day, index) => isPlaceDay(day) && day.date === requestedDates.value[index]))

const realtime = useDashboardInvalidations()
const cacheKey = () => {
  const requested = new URL(props.endpoint, 'https://calendar.local')
  return `calendar:${words.testId}:${orgSlug}:${requested.searchParams.get('location_id') ?? ''}:${requested.searchParams.get('product_id') ?? ''}:${from.value}:${to.value}`
}
const { data, error, status, refresh, clear } = await useAsyncData<PlacesPayload>(
  cacheKey,
  async (_nuxtApp, { signal }) => {
    const reading = realtime.held.begin(cacheKey(), event => event.type === 'access.changed'
      || event.type === 'stay.changed' || event.type === 'nights.changed' || event.type === 'business.changed')
    const endpoint = new URL(props.endpoint, 'https://calendar.local')
    const payload = await api(endpoint.pathname, { query: { ...Object.fromEntries(endpoint.searchParams), from: from.value, to: to.value }, validate: isPlacesPayload, signal })
    realtime.held.hold(reading, payload, Date.now() + 30_000, 3)
    return payload
  },
  {
    getCachedData(key, app, ctx) {
      if (app.isHydrating) return app.payload.data[key]
      if (ctx.cause !== 'initial') return undefined
      const held = realtime.held.get(key)
      return isPlacesPayload(held) ? held : undefined
    },
  },
)
const hasRequestedWindow = computed(() => data.value?.from === from.value && data.value.to === to.value)
const windowData = shallowRef<PlacesPayload | null>(null)
watchEffect(() => {
  if (error.value) windowData.value = null
  else if (hasRequestedWindow.value) windowData.value = data.value ?? null
})
const dates = computed(() => {
  const visible = windowData.value
  if (!visible || hasRequestedWindow.value) return requestedDates.value
  const days = parseDate(visible.to).compare(parseDate(visible.from))
  return Array.from({ length: days }, (_, index) => addLocalDays(visible.from, index))
})
const matches = (name: string, detail: string) => matchesSearch(appliedSearch.value, [name, detail])
// A place's day: its reservations or booked sessions as a bar that opens the day; what is free, blocked or closed in the cell.
const rows = computed<GridRow[]>(() => (windowData.value?.places ?? [])
  .filter(entry => matches(entry.place.name, entry.place.detail))
  .map(({ place, days }) => {
    const id = `${place.kind}:${place.id}`
    const scope = place.kind === 'location' ? { location_id: place.id } : { product_id: place.id }
    const bars = days.flatMap((day, index): GridBar[] => day.booked ? [{ key: `${id}:${day.date}`, date: day.date, column: index + 1, get label() { return t('cms.value_1_booked', { value_1: day.booked }) }, get title() { return day.held?.kind === 'booked' ? day.held.text : t('cms.value_1_booked', { value_1: day.booked }) }, to: { path: `/dashboard/${orgSlug}/calendar/${day.date}`, query: scope } }] : [])
    const cells = days.map((day): GridCell => {
      const label = day.held?.kind === 'hours' || day.held?.kind === 'inactive' ? 'Closed' : day.closed ? 'Blocked' : day.free ? `${day.free} free` : ''
      return { date: day.date, open: !day.closed && day.held?.kind !== 'unscheduled', held: day.held !== null, strike: day.closed && !day.held, label,
        get title() { return `${place.name} · ${formatCalendarDate(day.date, interfaceLocale.value, { weekday: 'short', month: 'short', day: 'numeric' })} · ${day.held ? day.held.text : day.closed ? t('cms.blocked') : t('cms.available')}${day.free ? t('cms.value_1_free', { value_1: day.free }) : ''}${day.places_left ? t('cms.value_1_value_2_left_3d28aa', { value_1: day.places_left, value_2: day.places_left === 1 ? t('cms.place') : t('cms.places_a48fcb') }) : ''}` } }
    })
    return { id, name: place.name, to: { path: `/dashboard/${orgSlug}/calendar`, query: scope }, cells, bars, place, days }
  }))
const windowLabel = computed(() => `${formatCalendarDate(dates.value[0]!, interfaceLocale.value, { month: 'short', day: 'numeric' })} – ${formatCalendarDate(dates.value.at(-1)!, interfaceLocale.value, { month: 'short', day: 'numeric', year: 'numeric' })}`)
/** One place's own calendar on a date: the month narrowed to the location, or the offering's calendar. */
function placeTo(place: Place, date: string) {
  return { path: `/dashboard/${orgSlug}/calendar`, query: { ...(place.kind === 'location' ? { location_id: place.id } : { product_id: place.id, date }), month: date.slice(0, 7) } }
}
// Nothing moves the selection or the rows while a save runs: its read-back compares the rows it wrote.
function setQuery(changes: LocationQueryRaw) {
  if (editor.busy.value) return
  void router.replace({ query: { ...route.query, ...changes } })
}
function moveTo(day: string) {
  setQuery({ from: day === todayKey ? undefined : day, [words.rows]: undefined, [words.span]: undefined, weekdays: undefined })
}
function step(count: number) { moveTo(parseDate(from.value).add({ days: count }).toString()) }
function goToToday() { moveTo(todayKey) }

// Selecting: a first day anchors the selection; a second day, a drag or Shift with an arrow spans every row and day between them.
const anchor = ref<{ row: string; day: number } | null>(null)
const cursor = ref({ row: 0, day: 0 })
const drawerOpen = ref(false)
const gridElement = useTemplateRef<HTMLElement>('gridElement')
const drag = ref<{ row: number; day: number; moved: boolean } | null>(null)
let suppressClick = false
const selectedRow = (id: string) => Boolean(selection.value?.rows.includes(id))
const span = computed(() => {
  const value = selection.value
  // A selection outside the window on screen (a link kept past its dates) selects nothing here.
  if (!hasRequestedWindow.value || !value || value.to <= from.value || value.from >= to.value) return null
  const start = value.from < from.value ? 0 : dates.value.indexOf(value.from)
  const end = value.to >= to.value ? WINDOW_DAYS : dates.value.indexOf(value.to)
  return end > start ? { start, end } : null
})
const inSelection = (row: number, day: number) => Boolean(span.value && selectedRow(rows.value[row]!.id) && day >= span.value.start && day < span.value.end)
const chosenWeekday = (date: string) => !weekdays.value || weekdays.value.includes(nightWeekday(date))
const awaitingEnd = computed(() => Boolean(anchor.value && selection.value?.rows.length === 1 && span.value && span.value.end - span.value.start === 1))
function select(rowA: number, dayA: number, rowB: number, dayB: number) {
  const [top, bottom] = rowA <= rowB ? [rowA, rowB] : [rowB, rowA]
  const [first, last] = dayA <= dayB ? [dayA, dayB] : [dayB, dayA]
  setQuery({ [words.rows]: rows.value.slice(top, bottom + 1).map(row => row.id).join(','), [words.span]: `${dates.value[first]}..${addLocalDays(dates.value[last]!, 1)}`, weekdays: undefined })
}
function choose(row: number, day: number) {
  if (suppressClick) { suppressClick = false; return }
  const start = anchor.value && rows.value.findIndex(entry => entry.id === anchor.value!.row)
  if (anchor.value && awaitingEnd.value && typeof start === 'number' && start >= 0 && !(start === row && anchor.value.day === day)) {
    select(start, anchor.value.day, row, day)
    anchor.value = null
    drawerOpen.value = true
    return
  }
  anchor.value = { row: rows.value[row]!.id, day }
  select(row, day, row, day)
}
function startDrag(event: PointerEvent, row: number, day: number) {
  suppressClick = false
  if (event.button !== 0 || event.pointerType === 'touch' || editor.busy.value) return
  drag.value = { row, day, moved: false }
}
function cellAt(event: PointerEvent) {
  const element = document.elementsFromPoint(event.clientX, event.clientY).find((item): item is HTMLElement => item instanceof HTMLElement && item.dataset.rowIndex !== undefined)
  if (!element) return null
  const box = element.getBoundingClientRect()
  return { row: Number(element.dataset.rowIndex), day: Math.min(WINDOW_DAYS - 1, Math.max(0, Math.floor((event.clientX - box.left) / (box.width / WINDOW_DAYS)))) }
}
function dragTo(event: PointerEvent) {
  const origin = drag.value
  const cell = origin && cellAt(event)
  if (!origin || !cell || (!origin.moved && cell.row === origin.row && cell.day === origin.day)) return
  origin.moved = true
  select(origin.row, origin.day, cell.row, cell.day)
}
function endDrag() {
  if (drag.value?.moved) {
    suppressClick = true
    anchor.value = null
    drawerOpen.value = true
  }
  drag.value = null
}
// A drag ends wherever the pointer is let go, on the grid or off it.
const pointerTarget = computed(() => import.meta.client ? window : undefined)
useEventListener(pointerTarget, 'pointerup', endDrag)
useEventListener(pointerTarget, 'pointercancel', () => { drag.value = null })
function keydown(event: KeyboardEvent, row: number, day: number) {
  const moves: Record<string, [number, number]> = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }
  if (event.key === 'Escape') { clearSelection(); return }
  const move = moves[event.key]
  if (!move) return
  event.preventDefault()
  const next = { row: Math.min(rows.value.length - 1, Math.max(0, row + move[0])), day: Math.min(WINDOW_DAYS - 1, Math.max(0, day + move[1])) }
  cursor.value = next
  void nextTick(() => gridElement.value?.querySelector<HTMLElement>(`[data-row-index="${next.row}"] [data-night="${dates.value[next.day]}"]`)?.focus())
  if (!event.shiftKey) return
  if (!anchor.value) anchor.value = { row: rows.value[row]!.id, day }
  const start = rows.value.findIndex(entry => entry.id === anchor.value!.row)
  if (start >= 0) select(start, anchor.value.day, next.row, next.day)
}
function includeRow(id: string, include: boolean) {
  const ids = (selection.value?.rows ?? []).filter(entry => entry !== id)
  if (include) ids.push(id)
  if (!ids.length) { clearSelection(); return }
  setQuery({ [words.rows]: rows.value.map(row => row.id).filter(entry => ids.includes(entry)).join(',') })
}
function setWeekdays(days: number[] | null) { setQuery({ weekdays: days?.join(',') }) }
function clearSelection() {
  if (editor.busy.value) return
  anchor.value = null
  drawerOpen.value = false
  setQuery({ [words.rows]: undefined, [words.span]: undefined, weekdays: undefined })
}
function closeDrawer(open: boolean) {
  if (editor.busy.value) return
  drawerOpen.value = open
  if (!open) editor.edit('summary')
}

const selectedRows = computed(() => span.value ? rows.value.filter(row => selectedRow(row.id)) : [])
const slice = <T,>(items: T[]) => items.slice(span.value!.start, span.value!.end)
const targets = computed(() => selectedRows.value.map(row => ({ home: row.place, nights: slice(row.days) })))
const editor = useStayNightEditor<Place, PlaceDay>({
  source: placeDaySource,
  targets,
  orgSlug,
  weekdays,
  manage: () => Boolean(data.value?.manage),
  loading: () => status.value === 'pending',
  refresh: async () => {
    await refresh()
    if (error.value) throw error.value
  },
})
const dayCount = computed(() => span.value ? span.value.end - span.value.start : 0)
const selectionLabel = computed(() => {
  if (!span.value) return ''
  const first = dates.value[span.value.start]!
  const last = dates.value[span.value.end - 1]!
  const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
  return `${formatCalendarDate(first, interfaceLocale.value, options)}${first === last ? '' : ` – ${formatCalendarDate(last, interfaceLocale.value, options)}`}`
})
const countLabel = (count: number) => `${count} ${count === 1 ? words.unit : words.units}`
const scopeLabel = computed(() => `${targets.value.length === 1 ? targets.value[0]!.home.name : `${targets.value.length} ${words.rows}`} · ${countLabel(dayCount.value)}`)
/** What prevents availability at the selected place. */
const blocker = computed(() => {
  if (!span.value || selectedRows.value.length !== 1) return null
  const row = selectedRows.value[0]!
  const place = row.place
  const held = slice(row.days).find(day => day.held && day.held.kind !== 'booked')?.held
  if (!held) return null
  const action = place.kind === 'location'
    ? { get label() { return t('cms.edit_hours') }, to: `/dashboard/${orgSlug}/locations/${place.slug}/hours` }
    : place.provider
      ? { get label() { return t('cms.bookable_times') }, to: `/dashboard/${orgSlug}/team/${place.provider.member_id}/hours` }
      : { get label() { return t('cms.repeating_times') }, to: `/dashboard/${orgSlug}/products/${place.id}/booking/schedule` }
  return { text: held.text, action }
})
const inspectorProps = computed(() => {
  const row = selectedRows.value.length === 1 ? selectedRows.value[0] : undefined
  return {
    blocker: blocker.value?.text ?? null,
    blockerAction: blocker.value?.action ?? null,
    ...editor.inspector.value,
    stayTo: () => undefined,
    dateLabel: selectionLabel.value,
    scope: scopeLabel.value,
    calendarTo: row && span.value ? placeTo(row.place, dates.value[span.value.start]!) : undefined,
  }
})
/** The selection on one row: a pill over each run of writable days, broken around held ones, the first piece counting what a save writes. */
function pills(row: number) {
  if (!span.value || !selectedRow(rows.value[row]!.id)) return []
  const pieces: { column: number; span: number; label: string }[] = []
  const cells = rows.value[row]!.cells
  for (let index = span.value.start; index < span.value.end; index++) {
    if (cells[index]!.held) continue
    const last = pieces.at(-1)
    if (last && last.column + last.span === index + 1) last.span += 1
    else pieces.push({ column: index + 1, span: 1, label: '' })
  }
  const free = slice(cells).filter(cell => !cell.held)
  const chosen = free.filter(cell => chosenWeekday(cell.date)).length
  if (pieces[0]) pieces[0].label = weekdays.value ? t('cms.value_1_of_value_2', { value_1: chosen, value_2: countLabel(free.length) }) : countLabel(free.length)
  return pieces
}
// Filters can remove the row the keyboard cursor was on; keep one day in the tab order.
watch(() => rows.value.length, rowCount => {
  const days = WINDOW_DAYS
  const { row, day } = cursor.value
  if (row >= rowCount || day >= days) cursor.value = { row: Math.min(row, Math.max(0, rowCount - 1)), day: Math.min(day, days - 1) }
})
watch([search, () => editor.busy.value], ([value, busy]) => { if (!busy) appliedSearch.value = value })
watch(() => route.query[words.rows] === undefined ? null : `${String(route.query[words.rows])}|${String(route.query[words.span])}`, () => editor.edit('summary'))

watch(realtime.event, event => {
  if (event?.type === 'access.changed') {
    clear()
    windowData.value = null
    void refresh()
  } else if ((event?.type === 'stay.changed' || event?.type === 'nights.changed' || event?.type === 'business.changed') && !editor.busy.value) {
    void refresh({ dedupe: 'defer' })
  }
}, { flush: 'sync' })
watch(realtime.reconnectEpoch, epoch => { if (epoch > 0 && !editor.busy.value) void refresh() })
</script>
