<template>
  <DashboardEmptyState
    illustration="/images/empty-states/locked.webp"
    :title="`${name} is included with ${planName}`"
    :description="dashboard.canUpdateBilling.value ? undefined : 'Ask a workspace owner to upgrade from Plan and billing.'"
  >
    <template v-if="dashboard.canUpdateBilling.value" #actions>
      <UButton :to="destination">Upgrade to {{ planName }}</UButton>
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
