<template>
  <DashboardIndexPanel :id="panelId" :title="screen?.title ?? ''" :fill="Boolean($slots.operation)" :column="control?.day ? 'leaf' : undefined">
    <template v-if="screen?.back_to" #leading><DashboardNavbarLeading :to="screen.back_to" /></template>
    <div :class="$slots.operation ? ['flex min-h-0 flex-1 flex-col py-4 sm:py-6', dashboardGutterClass] : undefined">
      <DashboardContentLoading v-if="pending && !screen" :label="$t('cms.loading_calendar')" />
      <UAlert v-if="error || failure" color="error" variant="soft" :description="getErrorMessage(error || failure, $t('cms.the_calendar_could_not_be_loaded'))" />
      <template v-if="screen && control">
        <div class="mb-6 flex flex-wrap items-center gap-3">
          <USelect v-for="filter in filters" :key="filter.label" :aria-label="filter.label" :model-value="filter.value" :items="filter.choices"
            @update:model-value="value => changeFilter(filter, String(value))" />
          <UButton v-if="control.clear_filters" :label="control.clear_filters.label" :to="control.clear_filters.to" color="neutral" variant="ghost" replace />
          <UInput v-if="control.search" :model-value="control.search.value" :aria-label="control.search.label" :placeholder="control.search.label"
            type="search" @update:model-value="search" />
          <UInput v-if="control.date_picker" :model-value="control.date_picker.value.slice(0, 7)" :aria-label="control.date_picker.label"
            type="month" @update:model-value="jump" />
          <UButton v-if="control.selection && !selecting" :label="control.selection.label" color="neutral" variant="outline" @click="startSelecting" />
        </div>
        <p v-if="control.day && control.location_filter?.choices.length === 2" class="mb-4 text-sm text-muted">{{ control.location_filter?.choices[1]?.label }}</p>
        <p v-if="control.location_hint" class="mb-4 text-sm text-muted">{{ control.location_hint }}</p>
        <DashboardSurface v-if="control.availability" class="mb-6" :presentation="screen.presentation">
          <p class="text-sm text-muted">{{ control.availability.title }}</p>
          <p class="mt-2 text-lg font-medium">{{ control.availability.detail }}</p>
          <UButton v-if="control.availability.action?.kind === 'route'" class="mt-4" :label="control.availability.action.label"
            :to="control.availability.action.to" color="neutral" variant="soft" />
          <UButton v-else-if="control.availability.action?.kind === 'submit'" class="mt-4" :label="control.availability.action.label"
            :loading="saving" color="neutral" variant="soft" @click="save(control.availability.action)" />
        </DashboardSurface>
        <div v-if="selecting && control.selection" class="mb-6 flex flex-wrap items-end gap-3">
          <UFormField :label="control.selection.labels.first_date">
            <UInput v-model="firstDate" type="date" :disabled="saving" />
          </UFormField>
          <UFormField :label="control.selection.labels.last_date">
            <UInput v-model="lastDate" type="date" :disabled="saving" />
          </UFormField>
          <UButton :label="control.selection.labels.block" :disabled="!selection" :loading="saving" @click="saveSelection(true)" />
          <UButton :label="control.selection.labels.open" :disabled="!selection" :loading="saving" color="neutral" variant="soft" @click="saveSelection(false)" />
          <UButton :label="control.selection.labels.cancel" :disabled="saving" color="neutral" variant="ghost" @click="selecting = false" />
        </div>
        <section v-if="control.search?.value" data-testid="calendar-booking-search" class="mb-6">
          <p v-if="!searchRows.length" role="status" class="text-sm text-muted">{{ control.search.empty_label }}</p>
          <ul v-else class="divide-y divide-default overflow-hidden rounded-xl ring ring-default">
            <li v-for="row in searchRows" :key="row.id">
              <NuxtLink :to="row.to" :data-booking-result="row.id.slice('search:'.length)"
                class="block px-4 py-3 hover:bg-elevated/60" @click="openFound(row, $event)">
                <span class="block truncate text-sm font-medium">{{ row.label }}</span>
                <span class="block truncate text-xs text-muted">{{ row.summary }}</span>
              </NuxtLink>
            </li>
          </ul>
          <UButton v-if="append" class="mt-3" :label="append.label" :loading="appending" color="neutral" variant="ghost" @click="loadMore" />
        </section>
        <DashboardScreenDocument :document="main">
          <template #date-grid="{ grid }">
            <DashboardDateGrid :grid="grid" :active-day="activeDay" :selecting="selecting" :selection="selection" @choose="choose" />
          </template>
        </DashboardScreenDocument>
        <slot name="operation" />
      </template>
    </div>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import { dashboardGutterClass } from '~/lib/components/workspace/dashboard/dashboardPanelContext'
import DashboardDateGrid from './DashboardDateGrid.vue'
import DashboardScreenDocument from './DashboardScreenDocument.vue'
import DashboardSurface from './DashboardSurface.vue'
import type { BusinessCalendarScreen, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { addLocalDays, isValidCalendarDate } from '~/utils/timezone'
import { getErrorMessage } from '~/utils/errors'

type Screen = CatalogScreenDocument & { business_calendar: BusinessCalendarScreen }
type Selection = NonNullable<BusinessCalendarScreen['selection']>
type ScopeFilter = NonNullable<BusinessCalendarScreen['location_filter']>
type Save = Pick<Selection, 'path' | 'method' | 'readback' | 'location_id'> & { body: { from: string; to: string; closed: boolean; updated_at: string } }
const props = defineProps<{
  panelId: string
  screen?: Screen
  pending: boolean
  error?: unknown
  read: (endpoint: string, signal?: AbortSignal) => Promise<Screen>
  refresh: () => Promise<void>
}>()
const route = useRoute()
const router = useRouter()
const control = computed(() => props.screen?.business_calendar)
const activeDay = computed(() => typeof route.params.day === 'string' ? route.params.day : undefined)
const filters = computed(() => [control.value?.location_filter, control.value?.kind_filter, control.value?.assignee_filter]
  .filter((filter): filter is ScopeFilter => !!filter && filter.choices.length > (control.value?.day && filter === control.value.location_filter ? 2 : 1)))
const main = computed(() => ({
  ...props.screen!,
  rows: (props.screen?.rows ?? []).filter(row => row.group !== 'booking-search'),
  groups: props.screen?.groups?.filter(group => group.id !== 'booking-search'),
  toolbar: props.screen?.toolbar?.filter(row => !row.append),
  empty_title: control.value?.operation || control.value?.search?.value && props.screen?.empty_title === control.value.search.empty_label ? undefined : props.screen?.empty_title,
}))
const failure = ref<unknown>(null)
const saving = ref(false)
const selecting = ref(false)
const firstDate = ref('')
const lastDate = ref('')
const selection = computed(() => isValidCalendarDate(firstDate.value) && (!lastDate.value || isValidCalendarDate(lastDate.value))
  ? { from: firstDate.value < (lastDate.value || firstDate.value) ? firstDate.value : lastDate.value || firstDate.value,
      to: firstDate.value > lastDate.value ? firstDate.value : lastDate.value } : null)
let inputTimer: ReturnType<typeof setTimeout> | undefined
let pageRequest: AbortController | undefined
const appending = ref(false)
const extra = shallowRef<CatalogRow[]>([])
const appendedControl = shallowRef<CatalogRow | null | undefined>()
const append = computed(() => appendedControl.value === undefined ? props.screen?.toolbar?.find(row => row.append) : appendedControl.value)
const searchRows = computed(() => [...props.screen?.rows.filter(row => row.group === 'booking-search') ?? [], ...extra.value])

watch(() => route.fullPath, () => {
  selecting.value = false
  failure.value = null
  extra.value = []
  appendedControl.value = undefined
  clearTimeout(inputTimer)
  pageRequest?.abort()
})
onScopeDispose(() => { clearTimeout(inputTimer); pageRequest?.abort() })
function changeFilter(filter: ScopeFilter, value: string) {
  const choice = filter.choices.find(item => item.value === value)
  if (choice) return router.replace(choice.to)
}
function withValue(destination: string, key: string, value: string) {
  const target = new URL(destination, 'https://calendar.local')
  if (value) target.searchParams.set(key, value)
  else target.searchParams.delete(key)
  return target.pathname + target.search
}
function search(value: string | number) {
  const action = control.value?.search
  if (!action) return
  clearTimeout(inputTimer)
  inputTimer = setTimeout(() => { void router.replace(withValue(action.to, action.input_key, String(value).trim())) }, 250)
}
function jump(value: string | number) {
  const action = control.value?.date_picker
  if (action && isValidCalendarDate(`${value}-01`)) return router.replace(withValue(action.to, action.input_key, String(value)))
}
async function openFound(row: CatalogRow, event: MouseEvent) {
  const anchor = row.query?.calendar_to
  if (!anchor || !row.to || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
  event.preventDefault()
  await router.replace(anchor)
  await router.push(row.to)
}
async function loadMore() {
  const action = append.value
  if (!action?.document || !action.append_group || appending.value) return
  const request = new AbortController()
  pageRequest = request
  appending.value = true
  failure.value = null
  try {
    const page = await props.read(action.document.endpoint, request.signal)
    if (request.signal.aborted) return
    const existing = new Set(searchRows.value.map(row => row.id))
    extra.value = [...extra.value, ...page.rows.filter(row => row.group === action.append_group && !existing.has(row.id))]
    appendedControl.value = page.toolbar?.find(row => row.append && row.append_group === action.append_group) ?? null
  } catch (cause) {
    if (!request.signal.aborted) failure.value = cause
  } finally {
    if (pageRequest === request) appending.value = false
  }
}
function startSelecting() {
  selecting.value = true
  firstDate.value = ''
  lastDate.value = ''
}
function choose(day: string) {
  if (!firstDate.value || lastDate.value) {
    firstDate.value = day
    lastDate.value = ''
  } else lastDate.value = day
}
async function saveSelection(closed: boolean) {
  const action = control.value?.selection
  if (action && selection.value) return save({ ...action, body: { from: selection.value.from,
    to: addLocalDays(selection.value.to, 1), closed, updated_at: action.updated_at } })
}
async function save(action: Save) {
  if (saving.value) return
  const requested = route.fullPath
  saving.value = true
  failure.value = null
  try {
    const days = Array.from({ length: Math.round((Date.parse(action.body.to) - Date.parse(action.body.from)) / 86_400_000) }, (_, index) => addLocalDays(action.body.from, index))
    const valid = (value: unknown): value is { place: { id: string }; days: { date: string; closed: boolean }[] } => {
      if (!isRecord(value) || !isRecord(value.place) || value.place.id !== action.location_id || !Array.isArray(value.days)) return false
      const actual = new Map(value.days.flatMap(day => isRecord(day) && typeof day.date === 'string' ? [[day.date, day] as const] : []))
      return days.every(date => {
        const day = actual.get(date)
        if (!day) return false
        if (action.body.closed) return day.closed === true
        return day.closed === false || (isRecord(day.held) && day.held.kind === 'hours')
      })
    }
    await applicationFetch(action.path, { method: action.method, body: action.body, validate: valid })
    await applicationFetch(action.readback, {
      query: { from: action.body.from, to: action.body.to },
      validate: (value): value is unknown => isRecord(value) && Array.isArray(value.places) && value.places.some(valid),
    })
    if (requested !== route.fullPath) return
    await props.refresh()
    selecting.value = false
  } catch (cause) {
    if (requested === route.fullPath) failure.value = cause
  } finally {
    saving.value = false
  }
}
</script>
