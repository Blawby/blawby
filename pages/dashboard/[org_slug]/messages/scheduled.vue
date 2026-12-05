<template><DashboardLayoutPage id="scheduled-guest-messages" :reference="reference" /></template>
<script setup lang="ts">
import DashboardLayoutPage from '~/components/dashboard/DashboardLayoutPage.vue'
import { scheduledMessagesLink } from '~/shared/inbox-screen'
definePageMeta({ layout: 'dashboard', key: route => JSON.stringify({ organization: route.params.org_slug, conversation: route.query.conversation_id }) })
const route = useRoute()
const reference = computed(() => {
  const query = new URL(route.fullPath, 'https://blawby.invalid').searchParams
  return scheduledMessagesLink(String(route.params.org_slug), query).document
})
useSeoMeta({ title: 'Sent and upcoming | Blawby', robots: 'noindex, nofollow' })
</script>
