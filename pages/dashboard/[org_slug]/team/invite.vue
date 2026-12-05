<template>
  <ClientOnly><ExpoDashboardHost screen="form" :document-path="'/api/dashboard/members/invitations?org=' + encodeURIComponent(String(route.params.org_slug))" /></ClientOnly>
</template>

<script setup lang="ts">
import ExpoDashboardHost from '~/components/dashboard/ExpoDashboardHost.client.vue'
import { organizationMembersKey } from '~/utils/organization-members'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
// The roster beside this page was read before the invitation; read it again once the form closes.
const app = useNuxtApp()
onBeforeUnmount(() => { void app.runWithContext(() => refreshNuxtData(organizationMembersKey(String(route.params.org_slug)))) })
</script>
