<template>
  <DashboardIndexPanel :id="id" :title="$t('cms.agreement')" fill>
    <template #leading><DashboardNavbarLeading :to="back" /></template>
    <ClientOnly>
      <ExpoDashboardHost :screen="screen" :document-path="documentPath" class="min-h-0 flex-1" />
      <template #fallback><DashboardContentLoading :label="$t('cms.agreement')" /></template>
    </ClientOnly>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import ExpoDashboardHost from '~/components/dashboard/ExpoDashboardHost.client.vue'

// An agreement to prepare or sign: the server's document in a full-height panel whose Back is the record it belongs to.
defineProps<{ id: string; screen: 'agreement_prepare' | 'agreement_sign'; documentPath: string; back: string }>()
</script>
