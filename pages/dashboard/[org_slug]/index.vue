<template>
  <ExpoScreenEntry :key="documentPath" :screen="taskId ? 'layout' : 'today'" :document-path="documentPath" :org-slug="String(route.params.org_slug)" @loaded="title = $event.screen.title" />
</template>

<script setup lang="ts">
import { stringifyQuery } from 'vue-router'
import ExpoScreenEntry from '~/components/dashboard/ExpoScreenEntry.vue'
const route = useRoute()
const { t, locale } = useI18n()
const { organizationId } = useDashboardOrganization()
const taskId = computed(() => typeof route.params.task_id === 'string' ? route.params.task_id : undefined)
const title = ref('')
useSeoMeta({ title: () => taskId.value ? title.value : t('cms.today_blawby'), robots: 'noindex, nofollow' })
const documentPath = computed(() => {
  if (taskId.value) {
    if (!organizationId.value) throw createError({ statusCode: 404, statusMessage: t('cms.organization_not_found') })
    return `/api/organizations/${encodeURIComponent(organizationId.value)}/tasks/${encodeURIComponent(taskId.value)}?document=true`
  }
  return '/api/dashboard/today?' + stringifyQuery({
    document: 'true', range: route.query.range === 'upcoming' ? 'upcoming' : 'today', locale: locale.value,
    org: String(route.params.org_slug),
    category: route.query.category,
    task_id: route.query.task_id,
  })
})

definePageMeta({ layout: 'dashboard', tab: 'today', key: route => route.params.task_id ? route.path : `today:${route.params.org_slug}` })
</script>
