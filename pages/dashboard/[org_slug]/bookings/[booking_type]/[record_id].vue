<template>
  <PurchaseDetails v-if="purchase" :booking-id="bookingId" :editor-path="level.path.value" />
  <BookingScreen v-else index id="booking-details" leaf="detail" />
</template>

<script setup lang="ts">
import BookingScreen from '~/components/dashboard/BookingScreen.vue'
import PurchaseDetails from '~/components/dashboard/PurchaseDetails.vue'
import { showNotFound } from '~/utils/errors'
const { t } = useI18n()

definePageMeta({ layout: 'dashboard', key: route => `${route.params.org_slug}:${route.params.booking_type ?? ''}:${route.params.record_id}` })
useSeoMeta({ title: () => t('cms.booking_details_blawby'), robots: 'noindex, nofollow' })

const route = useRoute()
const level = useRouteLevel()
const rawType = route.params.booking_type
const purchase = rawType === 'payment'
const bookingId = String(route.params.record_id || '')
if (!bookingId || (rawType && !purchase)) showNotFound()
</script>
