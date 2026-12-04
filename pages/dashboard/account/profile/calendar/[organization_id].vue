<template>
  <DashboardIndexPanel v-if="screen" id="member-availability" :title="screen.title" :auto-open="screen.auto_open">
    <template v-if="screen.back_to" #leading><DashboardNavbarLeading :to="screen.back_to" /></template>
    <UAlert v-if="editor?.error.value" color="error" :description="editor.error.value" />
    <DashboardScreenDocument :document="screen" :active-item="level.child.value" />
  </DashboardIndexPanel>
  <DashboardLeafPanel v-else id="availability-loading" title="Profile & availability" :footer="false"
    :error="error ? getErrorMessage(error, 'Your profile and availability could not be loaded.') : undefined" />
</template>

<script setup lang="ts">
import DashboardScreenDocument from '~/components/dashboard/DashboardScreenDocument.vue'
import { createMemberAvailabilityEditor, memberAvailabilityKey } from '~/composables/useMemberAvailabilityEditor'
import { accountAvailabilityPath } from '~/shared/account-screen'
import { isCatalogScreenDocument } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard', key: route => String(route.params.organization_id) })
const level = useRouteLevel()
const route = useRoute()
const organizationId = String(route.params.organization_id)
const path = accountAvailabilityPath(organizationId)
const calendarReturn = computed(() => typeof route.query.calendar_return === 'string' ? route.query.calendar_return : undefined)
const { data: screen, error, refresh } = await useAsyncData(() => `account-availability:${organizationId}:${calendarReturn.value ?? ''}`, (_nuxt, { signal }) => (
  applicationFetch('/api/account/screen', { query: { path, calendar_return: calendarReturn.value }, validate: isCatalogScreenDocument, signal })
))
const context = screen.value?.availability_context
if (screen.value && (!context || context.organization_id !== organizationId)) {
  throw createError({ statusCode: 502, statusMessage: 'The availability document belongs to a different workspace.' })
}
const editor = context ? createMemberAvailabilityEditor(organizationId, context.member_id, context.can_manage, true, {
  initial: { scheduling: context.scheduling, calendar_sync: context.calendar_sync },
  async changed() {
    await refresh()
    if (error.value) throw error.value
    const section = route.path.slice(path.length + 1).split('/')[0]
    if (section === 'hours' || section === 'profile' || section === 'google-calendar') {
      await refreshNuxtData(`account-document:${path}/${section}${calendarReturn.value ? ':' + calendarReturn.value : ''}`)
    }
  },
}) : null
if (editor) provide(memberAvailabilityKey, editor)
</script>
