<template>
  <!-- Money going the other way, in plain words, each row opening the record it belongs to. -->
  <!-- A level of Earnings: the approval sheet opens as its leaf. -->
  <DashboardIndexPanel id="earnings-refunds" :title="$t('cms.refunds_and_disputes')">
    <UAlert v-if="error" color="error" :description="error.message" />
    <template v-else-if="refunds && disputes">
      <section>
        <h2 class="text-base font-semibold text-highlighted">{{ $t('cms.refunds') }}</h2>
        <DashboardEmptyState v-if="!refunds.rows.length && status === 'success'" illustration="/images/empty-states/payments.webp" :title="$t('cms.no_refunds_yet')" />
        <EditorNavigationList v-else class="mt-2" :groups="[{ id: 'refunds', items: refunds.rows.map(row => item(row, 'refund')) }]" />
      </section>
      <section class="mt-8 border-t border-default pt-6">
        <h2 class="text-base font-semibold text-highlighted">{{ $t('cms.disputes') }}</h2>
        <DashboardEmptyState v-if="!disputes.rows.length && status === 'success'" illustration="/images/empty-states/payments.webp" :title="$t('cms.no_disputes')" />
        <EditorNavigationList v-else class="mt-2" :groups="[{ id: 'disputes', items: disputes.rows.map(row => item(row, 'dispute')) }]" />
      </section>
    </template>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import EditorNavigationList from '~/components/dashboard/EditorNavigationList.vue'
import { paymentMoney } from '~/shared/payment-display'
import { isCurrencyCode } from '~/shared/currencies'
const { locale: moneyLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })

type Row = { id: string; payment_id: string; amount: number; currency: string; status: string; reason?: string | null }
type Rows = { rows: Row[]; next_cursor: string | null }
const route = useRoute()
const api = useDashboardApi()
const isRows = (value: unknown): value is Rows => isRecord(value) && Array.isArray(value.rows) && value.rows.every(row => isRecord(row) && typeof row.id === 'string' && typeof row.payment_id === 'string' && Number.isSafeInteger(row.amount) && isCurrencyCode(row.currency) && typeof row.status === 'string')
const load = (view: 'refunds' | 'disputes') => api<Rows>('/api/dashboard/payments', { query: { view }, validate: isRows })
const { data, error, status } = await useAsyncData(() => `earnings-refunds:${route.params.org_slug}`, async () => {
  const [refunds, disputes] = await Promise.all([load('refunds'), load('disputes')])
  return { refunds, disputes }
})
const refunds = computed(() => data.value?.refunds)
const disputes = computed(() => data.value?.disputes)
const REFUND: Record<string, string> = { succeeded: 'Refunded', pending: 'On its way', queued: 'Requested', creating: 'Requested', requires_action: 'Needs attention', failed: 'Failed', canceled: 'Cancelled' }
const DISPUTE: Record<string, string> = { needs_response: 'Needs a response', under_review: 'Under review', won: 'Won', lost: 'Lost', warning_needs_response: 'Needs a response', warning_under_review: 'Under review', warning_closed: 'Closed', charge_refunded: 'Refunded' }
function item(row: Row, kind: 'refund' | 'dispute') {
  const words = kind === 'refund' ? REFUND : DISPUTE
  return { id: row.id, label: paymentMoney(row.amount, row.currency, moneyLocale.value), summary: words[row.status] ?? row.status.replace(/_/g, ' '), to: `/dashboard/${route.params.org_slug}/earnings/transactions/${encodeURIComponent(row.payment_id)}` }
}
</script>
