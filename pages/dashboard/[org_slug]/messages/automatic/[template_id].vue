<template>
  <DashboardLayoutPage v-if="route.query.view === 'screen'" id="automatic-message-detail" :reference="reader" />
  <AutomaticMessageEditorPage v-else />
</template>
<script setup lang="ts">
import DashboardLayoutPage from '~/components/dashboard/DashboardLayoutPage.vue'
import { automaticMessageReader } from '~/shared/inbox-screen'
import AutomaticMessageEditorPage from '~/components/dashboard/AutomaticMessageEditorPage.vue'
const route = useRoute()
const reader = computed(() => automaticMessageReader(String(route.params.org_slug), String(route.params.template_id)).document)
definePageMeta({ layout: 'dashboard', key: route => `automatic-message:${route.params.org_slug}:${route.params.template_id}` })
</script>
