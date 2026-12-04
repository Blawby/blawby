<template>
  <DashboardEmptyState
    illustration="/images/empty-states/locked.webp"
    :title="$t('cms_metadata.integrations.included_with_plan', { name, plan: planName })"
    :description="dashboard.canUpdateBilling.value ? undefined : $t('cms_metadata.integrations.ask_owner_to_upgrade')"
  >
    <template v-if="dashboard.canUpdateBilling.value" #actions>
      <UButton :to="destination">{{ $t('cms_metadata.integrations.upgrade_to_plan', { plan: planName }) }}</UButton>
    </template>
  </DashboardEmptyState>
</template>

<script setup lang="ts">
import type { NewSalePlanId } from '~/shared/billing-model'
import { offerPlanName, planUpgradeDestination } from '~/shared/offers'

const props = defineProps<{ name: string; plan: NewSalePlanId }>()
const dashboard = useDashboardOrganization()
const route = useRoute()
const planName = computed(() => offerPlanName(props.plan))
const destination = computed(() => planUpgradeDestination(
  `/dashboard/${encodeURIComponent(String(route.params.org_slug))}`,
  props.plan,
))
</script>
