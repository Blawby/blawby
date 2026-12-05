<template>
  <DashboardIndexPanel id="booking-agreement-prepare-panel" :title="$t('cms.agreement')" fill>
    <template #leading><DashboardNavbarLeading :to="back" /></template>
    <ClientOnly>
      <ExpoDashboardHost screen="agreement_prepare" :document-path="documentPath" class="min-h-0 flex-1" />
      <template #fallback><DashboardContentLoading :label="$t('cms.agreement')" /></template>
    </ClientOnly>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import ExpoDashboardHost from '~/components/dashboard/ExpoDashboardHost.client.vue'
import DashboardIndexPanel from '~/lib/components/workspace/dashboard/DashboardIndexPanel.vue'
import { agreementScreenEndpoint } from '~/shared/booking-agreement-screen'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const back = computed(() => route.path.replace(/\/prepare$/, ''))
// `?intent=store` opens straight on adding a copy that was already signed.
const documentPath = computed(() => agreementScreenEndpoint(String(route.params.org_slug), String(route.params.record_id), 'prepare', route.query.intent))
</script>
