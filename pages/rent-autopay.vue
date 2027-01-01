<template>
  <UCard>
    <p v-if="error" class="text-error">{{ t('cms.rent_page_unavailable') }}</p>
    <template v-else-if="request">
      <h1 class="text-xl font-semibold">{{ details?.move_in ? t('cms.move_in_costs') : details ? t('cms.rent_page_from_value_1', { value_1: details.organization_name }) : t('cms.rent_page_link_replaced') }}</h1>
      <template v-if="details">
        <p v-if="details.move_in" class="mt-1 text-muted">{{ details.organization_name }}</p>
        <p class="mt-1 text-muted">{{ details.home_name }}</p>
        <dl v-if="details.lines.length" class="mt-5 divide-y divide-default border-y border-default">
          <div v-for="(line, index) in details.lines" :key="index" class="flex justify-between gap-4 py-3">
            <dt>{{ line.label }}<span v-if="line.note" class="block text-sm text-muted">{{ line.note }}</span></dt>
            <dd class="tabular-nums">{{ line.amount_minor === null ? '' : money(line.amount_minor) }}</dd>
          </div>
          <div class="flex justify-between gap-4 py-3 font-semibold">
            <dt>{{ t('cms.total') }}</dt>
            <dd class="tabular-nums">{{ money(details.total_minor) }}</dd>
          </div>
        </dl>
        <dl v-if="details.move_in" class="mt-5 flex justify-between gap-4">
          <dt>{{ t('cms.due_date') }}</dt>
          <dd>{{ day(details.due_on) }}</dd>
        </dl>
        <p class="mt-4">{{ stands }}</p>
        <p v-if="details.rent && details.status !== 'expired'" class="mt-2 text-sm text-muted">{{ t('cms.rent_page_then_next', { amount: money(details.rent.amount_minor), date: day(details.rent.starts_on) }) }}</p>
        <UButton v-if="details.status === 'processing'" class="mt-5" variant="outline" :loading="status === 'pending'" @click="refresh()">{{ t('cms.refresh_status') }}</UButton>
        <UButton v-if="details.pay_url" class="mt-5" size="lg" block :to="details.pay_url" external>{{ details.status === 'failed' ? t('cms.rent_page_pay', { amount: money(details.total_minor) }) : t('cms.save_your_payment_method') }}</UButton>
      </template>
    </template>
  </UCard>
</template>

<script setup lang="ts">
import { isCurrencyCode } from '~/shared/currencies'
import { formatMinorAmount } from '~/shared/prices'
import { formatCalendarDate } from '~/utils/timezone'
import type { RentRequestPage } from '~/server/domain/payments/installments'

definePageMeta({ layout: 'access', auth: false })
const { t, locale } = useI18n()
const route = useRoute()
// The link is the tenant's private credential, so it is read in their browser, as a review link is.
const { data: request, error, refresh, status } = await useFetch<RentRequestPage | { status: 'replaced' }, Error, string>(() => `/api/public/rent-requests/${encodeURIComponent(String(route.query.booking_id ?? ''))}`, { query: computed(() => ({ session_id: route.query.session_id })), server: false })
const details = computed(() => request.value && request.value.status !== 'replaced' ? request.value : null)
const day = (date: string) => formatCalendarDate(date, locale.value, { month: 'long', day: 'numeric', year: 'numeric' })
const money = (minor: number) => {
  const { currency } = details.value!
  if (!isCurrencyCode(currency)) throw new Error(`Unsupported currency ${currency}`)
  return formatMinorAmount(minor, currency, locale.value)
}
const stands = computed(() => {
  const { status, due_on, lines } = details.value!
  if (status === 'open') return lines.length ? t('cms.rent_page_charged_on', { date: day(due_on) }) : t('cms.rent_page_nothing_now')
  if (status === 'scheduled') return t('cms.rent_page_scheduled', { date: day(due_on) })
  return t({ processing: 'cms.rent_page_processing', failed: 'cms.rent_page_failed', paid: 'cms.rent_page_paid', saved: 'cms.rent_page_saved', expired: 'cms.rent_page_expired' }[status])
})
useSeoMeta({ title: () => `${t('cms.payment_request')} | Blawby`, robots: 'noindex, nofollow' })
</script>
