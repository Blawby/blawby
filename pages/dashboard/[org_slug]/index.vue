<template>
  <ExpoScreenEntry :key="screenKey" :screen="taskId ? 'layout' : 'today'"
    :document-path="documentPath" :org-slug="String(route.params.org_slug)" @loaded="title = $event.screen.title" />
</template>

<script setup lang="ts">
import { stringifyQuery } from 'vue-router'
import ExpoScreenEntry from '~/components/dashboard/ExpoScreenEntry.vue'
const route = useRoute()
const { t, locale } = useI18n()
const { organizationId } = useDashboardOrganization()
const taskId = computed(() => typeof route.params.task_id === 'string' ? route.params.task_id : undefined)
const tasksView = computed(() => route.query.view === 'tasks' && !taskId.value)
const title = ref('')
useSeoMeta({ title: () => taskId.value || tasksView.value ? title.value : t('cms.today_blawby'), robots: 'noindex, nofollow' })
const agendaPath = '/api/dashboard/today?'
const agendaQuery = computed(() => ({
  document: 'true',
  range: tasksView.value ? route.query.range : route.query.range === 'upcoming' ? 'upcoming' : 'today',
  locale: locale.value,
  org: String(route.params.org_slug),
  category: route.query.category,
  task_id: route.query.task_id,
  view: tasksView.value ? 'tasks' : undefined,
  ...(tasksView.value && {
    kind: route.query.kind,
    assignee: route.query.assignee,
    location_id: route.query.location_id,
    status: route.query.status,
    after: route.query.after,
  }),
}))
const documentPath = computed(() => {
  if (taskId.value) {
    if (!organizationId.value) throw createError({ statusCode: 404, statusMessage: t('cms.organization_not_found') })
    return `/api/organizations/${encodeURIComponent(organizationId.value)}/tasks/${encodeURIComponent(taskId.value)}?document=true`
  }
  return agendaPath + stringifyQuery({ ...agendaQuery.value, q: tasksView.value ? route.query.q : undefined, search: route.query.search })
})
// Changing a work filter updates the document in place so the strip keeps its
// scroll position. A count stays the same screen when search adds view=tasks.
const screenKey = computed(() => {
  if (taskId.value || route.query.task_id !== undefined) return documentPath.value
  const query = agendaQuery.value
  return agendaPath + stringifyQuery({
    ...query,
    kind: undefined,
    assignee: undefined,
    range: tasksView.value && !query.category ? undefined : query.range ?? 'today',
    view: query.category ? undefined : query.view,
  })
})

definePageMeta({ layout: 'dashboard', tab: 'today', key: route => route.params.task_id ? route.path : `today:${route.params.org_slug}` })
</script>
