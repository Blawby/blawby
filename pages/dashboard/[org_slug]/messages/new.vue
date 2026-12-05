<template>
  <CatalogScreenPage id="new-team-conversation" :endpoint="teamConversationEndpoint(String(route.params.org_slug))" :org-slug="String(route.params.org_slug)" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { teamConversationEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard', tab: 'messages' })
const route = useRoute()
</script>
