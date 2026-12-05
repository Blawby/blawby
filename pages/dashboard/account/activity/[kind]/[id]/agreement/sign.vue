<template>
  <DashboardIndexPanel id="account-agreement-sign-panel" :title="$t('cms.agreement')" fill>
    <template #leading><DashboardNavbarLeading :to="back" /></template>
    <ClientOnly>
      <ExpoDashboardHost screen="agreement_sign" :document-path="documentPath" class="min-h-0 flex-1" />
      <template #fallback><DashboardContentLoading :label="$t('cms.agreement')" /></template>
    </ClientOnly>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import ExpoDashboardHost from '~/components/dashboard/ExpoDashboardHost.client.vue'
import DashboardIndexPanel from '~/lib/components/workspace/dashboard/DashboardIndexPanel.vue'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const back = computed(() => route.path.replace(/\/agreement\/sign$/, ''))
const documentPath = computed(() => '/api/account/screen?' + new URLSearchParams({ path: route.path }))
</script>
