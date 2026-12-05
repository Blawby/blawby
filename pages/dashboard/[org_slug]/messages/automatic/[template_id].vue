<template>
  <!-- A manager's form opens over the automatic messages list; only the read-only view is a page of its own. -->
  <DashboardLayoutPage v-if="route.query.view === 'screen'" id="automatic-message-detail" :reference="reader" />
  <div v-else />
</template>
<script setup lang="ts">
import DashboardLayoutPage from '~/components/dashboard/DashboardLayoutPage.vue'
import { automaticMessageReader } from '~/shared/inbox-screen'
const route = useRoute()
const reader = computed(() => automaticMessageReader(String(route.params.org_slug), String(route.params.template_id)).document)
definePageMeta({ layout: 'dashboard', key: route => `automatic-message:${route.params.org_slug}:${route.params.template_id}` })
</script>
