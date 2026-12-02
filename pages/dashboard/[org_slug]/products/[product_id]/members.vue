<template>
  <!--
    Who has joined this membership: one row per member, with Stripe's state of
    their membership and its price, each opening the membership on the record
    of its latest payment, where it can be cancelled.
  -->
  <DashboardIndexPanel id="product-members" :title="$t('cms.members')">
    <DashboardEmptyState v-if="error" :failure="error" :title="$t('cms.members_could_not_be_loaded')" :description="getErrorMessage(error, $t('cms.members_could_not_be_loaded'))" />
    <DashboardEmptyState v-else-if="data && !data.memberships.length" illustration="/images/empty-states/memberships.webp" :title="$t('cms.no_members_yet')" :description="$t('cms.members_appear_here_once_stripe_takes_their_first_payment')" />
    <EditorNavigationList v-else :groups="groups" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import EditorNavigationList, { type EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import { membershipStateLabels, type Membership } from '~/shared/memberships'
import { formatCalendarDate } from '~/utils/timezone'
import { getErrorMessage } from '~/utils/errors'
import { isRecord } from '~/utils/api-clients'
const { t } = useI18n()

const { locale: registryLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })

const route = useRoute()
const dashboardApi = useDashboardApi()
const productId = computed(() => String(route.params.product_id))
const { data, error } = await useAsyncData(() => `product-members:${productId.value}`, () => dashboardApi('/api/dashboard/memberships', {
  query: { product_id: productId.value },
  validate: (value): value is { memberships: Membership[] } => isRecord(value) && Array.isArray(value.memberships),
}))
const day = (at: string) => formatCalendarDate(at.slice(0, 10), registryLocale.value, { month: 'short', day: 'numeric', year: 'numeric' })
const groups = computed<EditorNavigationGroup[]>(() => [{
  id: 'members',
  items: (data.value?.memberships ?? []).map(membership => ({
    id: membership.id,
    get label() { return membership.member_name ?? membership.member_email ?? t('cms.member') },
    icon: 'i-lucide-user',
    summary: [membershipStateLabels(registryLocale.value)[membership.state], membership.terms,
      membership.current_period_end ? `${membership.state === 'cancelling' ? 'Access until' : 'Next payment'} ${day(membership.current_period_end)}` : null].filter(Boolean).join(' · '),
    to: `/dashboard/${encodeURIComponent(String(route.params.org_slug))}/bookings/payment/${encodeURIComponent(membership.payments[0]!.id)}`,
  })),
}])
</script>
