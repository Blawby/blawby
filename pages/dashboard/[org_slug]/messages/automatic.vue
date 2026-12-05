<template><DashboardLayoutPage id="automatic-messages" :reference="reference" :refresh-key="refreshKey" /></template>
<script setup lang="ts">
import DashboardLayoutPage from '~/components/dashboard/DashboardLayoutPage.vue'
import { automaticMessagesLink, automaticMessagesReference } from '~/shared/inbox-screen'
definePageMeta({ layout: 'dashboard' })
const route = useRoute()
// The form beside this list bumps it when it closes, so the list reads what was saved.
const refreshKey = useState('automatic-messages-refresh', () => 0)
const reference = computed(() => {
  const base = automaticMessagesLink(String(route.params.org_slug)).to
  const query = new URL(route.fullPath, 'https://blawby.invalid').searchParams
  const path = base + (query.size ? '?' + query : '')
  return automaticMessagesReference(path)
})
useSeoMeta({ title: 'Automatic messages | Blawby', robots: 'noindex, nofollow' })
</script>
