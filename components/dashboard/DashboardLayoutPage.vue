<template>
  <DashboardIndexPanel :id="id" :title="title" fill owns-header>
    <ExpoScreenEntry screen="layout" :document-path="reference.endpoint" @loaded="title = $event.screen.title" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import ExpoScreenEntry from './ExpoScreenEntry.vue'
import type { DashboardDocumentReference } from '~/shared/dashboard-presentation'

defineProps<{ id: string; reference: DashboardDocumentReference }>()
const title = ref('')
</script>
