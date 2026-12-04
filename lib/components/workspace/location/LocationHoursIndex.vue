<template>
  <!--
    Hours as Airbnb would draw them: an index of rows — the timezone, one row
    per weekday previewing its hours, and (for a location) its exceptions —
    each opening a leaf of its own. The location and the calendar mount the
    same index over the same field.
  -->
  <DashboardIndexPanel :id="id" :title="$t('cms.hours')" :auto-open="groups[0]?.items[0]?.to ?? null">
    <DashboardEmptyState v-if="editor.error.value" :failure="editor.error.value" :title="$t('cms.hours_could_not_be_loaded')" :description="editor.error.value" />
    <EditorNavigationList v-else :groups="groups" :active-item="level.child.value" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import EditorNavigationList, { type EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import type { useLocationEditor } from '~/lib/components/workspace/settings/LocationSettingsPage.vue'
import { timezoneLabel } from '~/utils/timezone'
import { WEEK_ROWS, dayHoursSummary } from './hours'
const { t } = useI18n()


const props = defineProps<{
  id: string
  editor: Awaited<ReturnType<typeof useLocationEditor>>
  /** A location's closures and one-off dates; the calendar marks those on its own days. */
  exceptions?: boolean
}>()

const level = useRouteLevel()
const route = useRoute()
const router = useRouter()
// Each row keeps the query — the calendar's location and view — so Close lands where it came from.
const to = (segment: string) => router.resolve({ path: `${level.path.value}/${segment}`, query: route.query }).fullPath

const groups = computed<EditorNavigationGroup[]>(() => {
  const form = props.editor.hoursForm.value
  return [
    { id: 'timezone', items: [{ id: 'timezone', icon: 'i-lucide-globe-2', get label() { return t('cms.timezone') }, summary: form.timezone ? timezoneLabel(form.timezone) : undefined, to: to('timezone') }] },
    { id: 'week', get label() { return t('cms.regular_opening_hours') }, items: WEEK_ROWS.map(day => ({ id: day.slug, label: day.label, summary: dayHoursSummary(form.hours, day.value), to: to(day.slug) })) },
    ...(props.exceptions
      ? [{ id: 'exceptions', items: [{ id: 'exceptions', icon: 'i-lucide-calendar-off', get label() { return t('cms.closures_and_date_exceptions') }, to: to('exceptions') }] }]
      : []),
  ]
})
</script>
