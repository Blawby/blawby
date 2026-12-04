<template>
  <!--
    Who still has to pay (#2079): one row per booking, oldest debt first — who,
    what it is for, since when, and how much. A row opens the booking's
    conversation, where the host asks; nothing here sends a reminder.
  -->
  <DashboardLeafPanel id="organization-unpaid" :title="$t('cms.payments_to_collect')" :lead="$t('cms.rent_past_its_due_day_stays_that_began_unpaid_and_deposits_or')" :footer="false">
    <DashboardEmptyState v-if="unpaidError" :failure="unpaidError" :title="$t('cms.unpaid_bookings_could_not_be_loaded')" :description="getErrorMessage(unpaidError, $t('cms.unpaid_bookings_request_failed'))" />
    <DashboardContentLoading v-else-if="unpaidPending" :label="$t('cms.loading')" />
    <DashboardEmptyState v-else-if="!unpaid?.length" illustration="/images/empty-states/payments.webp" icon="i-lucide-circle-check" :title="$t('cms.no_overdue_payments')" :description="$t('cms.a_booking_appears_here_once_a_payment_it_owes_is_overdue')" />
    <div v-else class="space-y-6" data-testid="unpaid-bookings">
      <NuxtLink v-for="row in unpaid" :key="row.booking_id" :to="bookingConversationOrRecordPath(slug, row.booking_id, row.conversation_id)" class="flex items-center gap-4" :data-testid="`unpaid-${row.booking_id}`">
        <span class="flex size-12 shrink-0 items-center justify-center rounded-full bg-elevated">
          <UIcon name="i-lucide-credit-card" class="size-5 text-error" />
        </span>
        <span class="min-w-0 flex-1">
          <span class="block truncate text-base font-medium text-highlighted">{{ row.guest_name ?? $t('cms.no_name_recorded') }}</span>
          <span class="block truncate text-sm text-muted">{{ [row.product_name, row.unit === 'slot' ? row.location_title ?? 'Online' : null].filter(Boolean).join(' · ') }}</span>
          <span class="block truncate text-sm text-muted">{{ $t('cms.value_1_since_value_2', { value_1: row.items.map(item => item.label).join(', '), value_2: formatCalendarDate(row.owed_since, interfaceLocale, { month: 'short', day: 'numeric' }) }) }}</span>
        </span>
        <span class="shrink-0 text-right text-base font-medium tabular-nums text-error">{{ paymentMoney(row.owed_minor, row.currency, interfaceLocale) }}</span>
        <UIcon name="i-lucide-chevron-right" class="size-5 shrink-0 text-muted" />
      </NuxtLink>
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { useUnpaid } from '~/composables/usePaymentsSettings'
import { bookingConversationOrRecordPath } from '~/shared/messages-contract'
import { paymentMoney } from '~/shared/payment-display'
import { formatCalendarDate } from '~/utils/timezone'
const { t, locale: interfaceLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })
useSeoMeta({ title: () => t('cms.unpaid_blawby'), robots: 'noindex, nofollow' })

const route = useRoute()
const slug = computed(() => String(route.params.org_slug))
const { unpaid, unpaidError, unpaidPending } = useUnpaid()
</script>
