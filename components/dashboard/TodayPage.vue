<template>
  <DashboardIndexPanel :id="personalScope ? 'account-today' : 'org-today'" :title="$t('cms.today')">
    <template #center>
      <div class="tog" role="tablist" :aria-label="$t('cms.work_view')">
        <button v-for="item in ranges" :key="item.value" type="button" role="tab" :aria-selected="range === item.value" :tabindex="range === item.value ? 0 : -1" :data-testid="`today-range-${item.value}`" @click="range = item.value" @keydown="onRangeKeydown">{{ item.label }}</button>
      </div>
    </template>
    <template #right>
      <UDropdownMenu v-if="canCreate && canAddStay" :items="addItems" :content="{ align: 'end' }">
        <UButton icon="i-lucide-plus" color="neutral" variant="soft" square :aria-label="$t('cms.add')" />
      </UDropdownMenu>
      <UButton v-else-if="canCreate" icon="i-lucide-plus" color="neutral" variant="soft" square :aria-label="$t('cms.add_task')" data-testid="today-add-task" @click="createOpen = true" />
      <UButton v-else-if="canAddStay" :to="addStayPath" icon="i-lucide-plus" color="neutral" variant="soft" square :aria-label="$t('cms.add_stay')" />
    </template>

    <div class="mx-auto w-full" :class="personalScope ? 'max-w-[640px]' : 'max-w-[1200px]'">
      <UAlert v-if="doneError" class="mb-6" color="error" variant="soft" :title="$t('cms.the_task_could_not_be_updated')" :description="getErrorMessage(doneError, $t('cms.the_request_failed'))" />
      <DashboardEmptyState v-if="loadError" :failure="loadError" class="mb-6" :title="$t('cms.value_1_could_not_be_loaded', { value_1: range === 'today' ? $t('cms.today') : $t('cms.upcoming') })" :description="getErrorMessage(loadError, $t('cms.the_request_failed'))">
        <template #actions><UButton color="error" variant="soft" size="xs" @click="() => refresh()">{{ $t('cms.retry') }}</UButton></template>
      </DashboardEmptyState>

      <!-- A guest account's own visits. -->
      <template v-if="personalScope">
        <ul v-if="visits.length" class="space-y-4" role="list" data-testid="today-list">
          <li v-for="item in visits" :key="item.id"><TodayAgendaCard :item="item" /></li>
        </ul>
        <DashboardEmptyState v-else-if="!pending && !loadError" illustration="/images/empty-states/calendar.webp" :title="range === 'today' ? $t('cms.no_bookings_today') : $t('cms.no_upcoming_bookings')" />
      </template>

      <!-- The business's one list for the person looking. -->
      <template v-else-if="business">
        <DashboardEmptyState v-if="!business.cards.length && !business.website && !pending && !loadError" illustration="/images/empty-states/tasks.webp" :title="business.title" data-testid="today-title" />
        <h2 v-else class="wtitle" data-testid="today-title">{{ business.title }}</h2>
        <ul v-if="business.cards.length" class="wgrid" role="list" data-testid="today-list">
          <li v-for="item in business.cards" :key="item.id"><TodayItemCard :item="item" :busy="closing === item.id" @done="markDone" /></li>
        </ul>
        <DashboardSurface v-if="business.website" :presentation="dashboardPresentation" class="mx-auto mt-4 max-w-xl" data-testid="today-website">
          <!-- The site itself, drawn at half size, as a visitor would see it now. -->
          <div class="relative mb-4 aspect-video overflow-hidden rounded-xl bg-elevated">
            <iframe :src="business.website.preview_url" :title="business.website.preview_label" class="absolute left-0 top-0 h-[200%] w-[200%] origin-top-left scale-50 border-0" referrerpolicy="no-referrer" loading="lazy" />
          </div>
          <p class="mb-3 text-sm text-muted">{{ business.website.status_label }}</p>
          <div class="flex flex-wrap gap-3">
            <UButton :to="business.website.preview_url" target="_blank" icon="i-lucide-external-link" color="neutral" variant="soft">{{ business.website.preview_label }}</UButton>
            <UButton :to="business.website.action.to" :target="business.website.action.type === 'visit' ? '_blank' : undefined" color="neutral">{{ business.website.action.label }}</UButton>
          </div>
        </DashboardSurface>
      </template>

      <DashboardContentLoading v-if="pending && !loadError" :label="$t('cms.loading_agenda')" />
    </div>
    <TaskCreate v-if="canCreate && organizationId" v-model:open="createOpen" :organization-id="organizationId" :assignees="business?.assignees ?? []" :claim-options="business?.claim_options ?? null" @created="() => refresh()" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import TodayAgendaCard from './TodayAgendaCard.vue'
import TodayItemCard from './TodayItemCard.vue'
import TaskCreate from './TaskCreate.vue'
import { getErrorMessage } from '~/utils/errors'
import { agendaToTodayCard, todayFeedSchema, type BusinessToday, type TodayCard, type TodayFeedPayload, type TodayItem } from '~/shared/dashboard-today'
import { businessChanged } from '~/composables/useDashboardInvalidations'
import type { AgendaPayload } from '~/server/utils/dashboard-agenda'
import { addLocalDays, localDateAt } from '~/utils/timezone'
const { t, locale } = useI18n()


useSeoMeta({ title: () => t('cms.today_blawby'), robots: 'noindex, nofollow' })

const props = defineProps<{ personalScope?: boolean }>()
type Range = 'today' | 'upcoming'
const ranges: Array<{ label: string; value: Range }> = [{ get label() { return t('cms.today') }, value: 'today' }, { get label() { return t('cms.upcoming') }, value: 'upcoming' }]

const route = useRoute()
const router = useRouter()
const realtime = useDashboardInvalidations()
const orgSlug = computed(() => props.personalScope ? 'account' : String(route.params.org_slug ?? ''))
const organizationId = props.personalScope ? null : useDashboardOrganizationId()
const dashboardApi = props.personalScope ? applicationFetch : useDashboardApi()
const canAddStay = computed(() => !props.personalScope && business.value?.actions.add_stay === true)
const canCreate = computed(() => !props.personalScope && business.value?.actions.add_task === true)
const createOpen = ref(false)
const addStayPath = computed(() => `/dashboard/${encodeURIComponent(orgSlug.value)}/bookings/stay/new`)
const addItems = computed(() => [
  { get label() { return t('cms.add_task') }, icon: 'i-lucide-list-plus', onSelect: () => { createOpen.value = true } },
  { get label() { return t('cms.add_stay') }, icon: 'i-lucide-bed-double', to: addStayPath.value },
])

// A task someone added is done in one tap from its card.
const closing = ref<string | null>(null)
const doneError = ref<unknown>(null)
async function markDone(item: TodayItem) {
  if ((!item.done && !item.claim) || closing.value) return
  closing.value = item.id
  doneError.value = null
  try {
    if (item.claim) {
      const { path, version } = item.claim
      await applicationFetch(path, { method: 'PATCH', body: { claim: true, version },
        validate: (value): value is { task: { version: number; assignee: { you: true } } } => isRecord(value) && isRecord(value.task)
          && value.task.version === version + 1 && isRecord(value.task.assignee) && value.task.assignee.you === true })
    } else if (item.done) await applicationFetch(item.done.path, { method: 'POST', body: {}, validate: (value: unknown): value is { task: { status: string } } => isRecord(value) && isRecord(value.task) && value.task.status === 'done' })
    await refresh()
  } catch (cause) {
    doneError.value = cause
  } finally {
    closing.value = null
  }
}

const range = computed<Range>({
  get: () => route.query.range === 'upcoming' ? 'upcoming' : 'today',
  set: value => { void router.replace({ query: { ...route.query, range: value === 'upcoming' ? 'upcoming' : undefined } }) },
})
function onRangeKeydown(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : (ranges.findIndex(item => item.value === range.value) + 1) % 2
  range.value = ranges[index]!.value
  ;(event.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus()
}

const isBusinessToday = (value: unknown): value is BusinessToday => isRecord(value) && typeof value.title === 'string' && Array.isArray(value.cards) && Array.isArray(value.assignees) && typeof value.resolved_at === 'string'
const isFeed = (value: unknown): value is TodayFeedPayload => todayFeedSchema.safeParse(value).success
const isAgenda = (value: unknown): value is AgendaPayload => isRecord(value) && Array.isArray(value.items)

const todayKey = () => `today:${orgSlug.value}:${range.value}:${locale.value}`
const { data, pending, error: loadError, refresh } = await useAsyncData(
  todayKey,
  async (_app, { signal }): Promise<{ business: BusinessToday | null; visits: TodayCard[] }> => {
    if (!props.personalScope) {
      if (import.meta.server) {
        const provider = useRequestEvent()?.context.dashboardDocumentProvider as { today: (orgSlug: string) => Promise<unknown> } | undefined
        const business = await provider?.today(orgSlug.value)
        if (!isBusinessToday(business)) throw createError({ statusCode: 502, get statusMessage() { return t('cms.invalid_today_response') } })
        return { business, visits: [] }
      }
      const key = todayKey()
      realtime.held.take(key)
      const reading = realtime.held.begin(key, businessChanged)
      const business = await dashboardApi<BusinessToday>('/api/dashboard/today', { query: { range: range.value, locale: locale.value }, validate: isBusinessToday, signal })
      realtime.held.hold(reading, business, Date.now() + 30_000, 2)
      return { business, visits: [] }
    }
    if (range.value === 'today') return { business: null, visits: (await applicationFetch<TodayFeedPayload>('/api/account/today', { query: { locale: locale.value }, validate: isFeed, signal })).cards }
    // A guest's upcoming visits: the next year of their own agenda, after today.
    const now = new Date()
    // From yesterday's UTC date, so every zone's tomorrow is inside; each visit is then compared in its own zone.
    const from = addLocalDays(now.toISOString().slice(0, 10), -1)
    const agenda = await applicationFetch<AgendaPayload>('/api/account/agenda', { query: { from, to: addLocalDays(from, 364), kinds: 'booking,stay' }, validate: isAgenda, signal })
    return { business: null, visits: agenda.items.filter(item => item.day_key > localDateAt(now, item.timezone)).map(item => agendaToTodayCard(item, { resolved_at: now.toISOString(), locale: locale.value })) }
  },
  {
    getCachedData(key, app, ctx) {
      if (app.isHydrating) return app.payload.data[key]
      if (props.personalScope || ctx.cause !== 'initial') return undefined
      const business = realtime.held.get(key)
      return isBusinessToday(business) ? { business, visits: [] } : undefined
    },
  },
)
const business = computed(() => data.value?.business ?? null)
const visits = computed(() => data.value?.visits ?? [])

watch(realtime.event, (event) => {
  if (event && businessChanged(event)) void refresh()
})
watch(realtime.reconnectEpoch, epoch => { if (epoch > 0) void refresh() })
function resume() { if (document.visibilityState === 'visible') void refresh() }
// Today changes at the viewer's midnight with no write; re-read each minute while visible.
let minute: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  window.addEventListener('focus', resume)
  document.addEventListener('visibilitychange', resume)
  minute = setInterval(resume, 60_000)
})
onBeforeUnmount(() => {
  window.removeEventListener('focus', resume)
  document.removeEventListener('visibilitychange', resume)
  if (minute) clearInterval(minute)
})
</script>

<style scoped>
.tog { display: flex; min-width: 0; gap: 12px; }
.tog button { min-height: 46px; padding: 0 clamp(12px, 5vw, 24px); border-radius: 999px; background: var(--ui-bg-elevated); color: var(--ui-text-highlighted); font-size: 15px; font-weight: 600; }
.tog button[aria-selected="true"] { background: var(--ui-bg-inverted); color: var(--ui-text-inverted); box-shadow: 0 3px 8px rgb(0 0 0 / 14%); }
.tog button:focus-visible { outline: 2px solid var(--ui-text-highlighted); outline-offset: 2px; }
.wtitle { margin: 8px 0 24px; text-align: center; font-size: 28px; line-height: 34px; font-weight: 700; letter-spacing: -.02em; color: var(--ui-text-highlighted); text-wrap: balance; }
.wgrid { display: grid; gap: 20px; grid-template-columns: repeat(auto-fill, minmax(300px, 380px)); justify-content: center; align-items: start; }
.wgrid + .wgrid { margin-top: 20px; }
@media (max-width: 767px) { .wgrid { gap: 12px; grid-template-columns: 1fr; } .wgrid + .wgrid { margin-top: 12px; } }
</style>
