<template>
  <!--
    Airbnb's Payouts: how the money the organization takes in reaches it. Its
    plan and what it pays Blawby are Plan and billing, a Menu row of its
    own. Reached from the Earnings cog; each row is a leaf beside this column,
    and the first opens on arrival where there is a pane.
  -->
  <DashboardIndexPanel id="organization-payments" :title="$t('cms.payments')" :auto-open="firstRow">
    <div class="pb-10">
      <UAlert v-if="connectError" class="mb-6" color="error" variant="soft" icon="i-lucide-triangle-alert" :title="$t('cms.payment_settings_could_not_be_loaded')" :description="getErrorMessage(connectError, $t('cms.stripe_connect_status_could_not_be_loaded'))" />
      <UAlert v-if="unpaidError" class="mb-6" color="error" :description="getErrorMessage(unpaidError, $t('cms.payments_to_collect_could_not_be_loaded'))" />
      <DashboardContentLoading v-if="connectPending || unpaidPending" :label="$t('cms.loading_payments')" />
      <!-- Who owes is the business's own records, so it stays reachable when Stripe is not. -->
      <EditorNavigationList :groups="groups" :active-item="level.child.value" />
      <UButton class="mt-8" :label="$t('cms.view_pricing_and_fees')" to="/pricing" external color="neutral" variant="link" />
    </div>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">


import EditorNavigationList, { type EditorNavigationGroup, type EditorNavigationItem } from '~/components/dashboard/EditorNavigationList.vue'
import { connectStatusPresentation, useConnectAccount, useUnpaid } from '~/composables/usePaymentsSettings'
const { locale: presentationLocale } = useI18n()
const { t } = useI18n()


definePageMeta({ layout: 'dashboard', tab: 'menu', back: 'dashboard-org_slug-earnings' })
useSeoMeta({ title: () => t('cms.payments_blawby'), robots: 'noindex, nofollow' })

const level = useRouteLevel()
const { account, payout, connectError, connectPending } = useConnectAccount()
const to = (leaf: string) => `${level.path.value}/${leaf}`

const { unpaid, unpaidError, unpaidPending } = useUnpaid()
const rows = computed<EditorNavigationItem[]>(() => {
  const savedPayout = payout.value
  const savedAccount = account.value
  const savedUnpaid = unpaid.value
  return [
  ...(connectPending.value || connectError.value ? [] : [{ id: 'payout-method', get label() { return savedAccount ? t('cms.how_you_get_paid') : t('cms.accept_online_payments') }, to: to('payout-method'), ...(savedPayout
    ? { get summary() { return `${savedPayout.bank_name ?? t('cms.bank_account')}, ••••${savedPayout.last4} (${savedPayout.currency})` }, status: 'success' as const }
    : { summary: connectStatusPresentation(savedAccount?.status, presentationLocale.value).description, status: savedAccount ? 'neutral' as const : undefined }) }]),
  ...(savedAccount?.status === 'ready' ? [{ id: 'surcharge', get label() { return t('cms.card_surcharge') }, to: to('surcharge'), get summary() { return savedAccount.surcharge_basis_points === null ? t('cms.off_pass_credit_card_fees_on_to_the_buyer') : t('cms.on_at_value_1', { value_1: savedAccount.surcharge_basis_points / 100 }) } }] : []),
  // Who still has to pay: rent past its day, a stay begun and not paid, a deposit or retainer not received.
  ...(savedUnpaid?.length ? [{ id: 'unpaid', get label() { return t('cms.payments_to_collect') }, to: to('unpaid'), get summary() { return t('cms.value_1_value_2_an_overdue_payment', { value_1: savedUnpaid.length, value_2: savedUnpaid.length === 1 ? t('cms.booking_has') : t('cms.bookings_have') }) } }] : []),
  ]
})
const groups = computed<EditorNavigationGroup[]>(() => [{ id: 'payouts', items: rows.value }])
const firstRow = computed(() => connectPending.value ? null : rows.value[0]?.to ?? null)
</script>
