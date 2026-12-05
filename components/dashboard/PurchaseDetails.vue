<template>
  <DashboardIndexPanel id="booking-details" :title="title" column="record">
    <template #right>
      <UButton v-if="closeTo" :to="closeTo" icon="i-lucide-x" color="neutral" variant="soft" :aria-label="$t('cms.close_booking_details')" />
    </template>
    <UAlert v-if="error" color="error" variant="soft" :title="$t('cms.booking_details_could_not_be_loaded')" :description="getErrorMessage(error, $t('cms.booking_request_failed'))" />
    <section v-else-if="booking" class="min-w-0 [overflow-wrap:anywhere]" data-testid="reservation-panel">
      <h2 class="text-[22px] font-semibold leading-7 tracking-tight text-highlighted">{{ booking.name }}</h2>
      <p class="text-xs text-muted">{{ `Paid ${formatTimestamp(booking.created_at, locale, 'UTC', { dateStyle: 'medium' })}` }}</p>
      <div v-if="booking.guest_name" class="mt-8 border-t border-default pt-7">
        <h2 class="text-lg font-semibold text-highlighted">{{ $t('cms.buyer') }}</h2>
        <p class="mt-1 text-sm text-muted">{{ booking.guest_name }}</p>
        <NuxtLink v-if="booking.conversation_id" :to="`/dashboard/${encodeURIComponent(orgSlug)}/messages/${encodeURIComponent(booking.conversation_id)}`" :class="rowClass" class="mt-2">
          <UIcon name="i-lucide-message-circle" class="size-4 shrink-0 text-highlighted" /><span class="min-w-0 flex-1">{{ $t('cms.message_value_1', { value_1: $t('cms.buyer') }) }}</span><UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
        </NuxtLink>
        <a v-if="booking.guest_phone" :href="`tel:${booking.guest_phone}`" :class="rowClass">
          <UIcon name="i-lucide-phone" class="size-4 shrink-0 text-highlighted" /><span class="min-w-0 flex-1">{{ $t('cms.call_value_1', { value_1: $t('cms.buyer') }) }}</span><UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
        </a>
      </div>
      <!-- A purchase that is an order shows the order itself: its lines, where it goes and whether it has gone. -->
      <div v-if="booking.membership_id" class="mt-8 border-t border-default pt-7">
        <MembershipPanel :membership-id="booking.membership_id" manage />
      </div>
      <div v-else-if="booking.conversation_id" class="mt-8 border-t border-default pt-7">
        <OrderPanel :conversation-id="booking.conversation_id" payment-page />
      </div>
      <div class="mt-8 border-t border-default pt-7">
        <h2 class="text-lg font-semibold text-highlighted">{{ $t('cms.payment_info') }}</h2>
        <DashboardEmptyState v-if="booking.payments?.length === 0" illustration="/images/empty-states/payments.webp" :title="$t('cms.no_payments_recorded')" />
        <PaymentDetails v-for="entry in booking.payments" :key="entry.payment.id" :payment="entry.payment" :refunds="entry.refunds">
          <template v-if="entry.payment.captured_amount > entry.payment.refunded_amount" #actions>
            <NuxtLink :to="{ path: `${editorPath}/refund`, query: { ...route.query, payment: entry.payment.id } }" :class="rowClass">
              <UIcon name="i-lucide-undo-2" class="size-4 shrink-0 text-highlighted" /><span class="min-w-0 flex-1">{{ $t('cms.send_a_refund') }}</span><UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
            </NuxtLink>
          </template>
        </PaymentDetails>
      </div>
    </section>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import { NuxtLink } from '#components'
import DashboardIndexPanel from '~/lib/components/workspace/dashboard/DashboardIndexPanel.vue'
import MembershipPanel from '~/components/dashboard/MembershipPanel.vue'
import OrderPanel from '~/components/dashboard/OrderPanel.vue'
import PaymentDetails from '~/components/dashboard/PaymentDetails.vue'
import { isBookingDetailsResponse } from '~/composables/useDashboardBooking'
import { paymentStateLabel } from '~/shared/payment-display'
import { formatTimestamp } from '~/utils/timezone'
import { getErrorMessage } from '~/utils/errors'

/** A purchase a business received: its buyer, the membership or order it paid for, and its payments with their refunds. */
const props = defineProps<{ bookingId: string; editorPath: string }>()
const { locale } = useI18n()
const route = useRoute()
const level = useRouteLevel()
const dashboardApi = useDashboardApi()
const orgSlug = String(route.params.org_slug)
const rowClass = 'flex w-full items-center gap-3 py-2.5 text-left text-sm text-highlighted'
const { data, error } = await useAsyncData(`dashboard-booking:${orgSlug}:payment:${props.bookingId}`,
  (_app, { signal }) => dashboardApi(`/api/dashboard/bookings/payment/${encodeURIComponent(props.bookingId)}`, { signal, validate: isBookingDetailsResponse }), { watch: [locale] })
const booking = computed(() => data.value?.booking ?? null)
watchEffect(() => { if (error.value && !data.value) showError(error.value) })
const title = computed(() => booking.value?.payments?.[0] ? paymentStateLabel(booking.value.payments[0].payment, locale.value) : '')
const closeTo = computed(() => level.to.value)
</script>
