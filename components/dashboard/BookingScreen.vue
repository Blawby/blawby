<template>
  <CatalogScreenPage :id="id" :index="index" :endpoint="endpoint" :column="leaf === 'detail' ? 'record' : undefined" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { bookingScreenEndpoint, purchaseScreenEndpoint } from '~/shared/catalog-screen'

/** One screen of a reservation — its detail, a form or a list — read as a catalog document. */
const route = useRoute()
const orgSlug = String(route.params.org_slug)
const bookingId = String(route.params.record_id)
const props = defineProps<{ id: string; leaf: string; index?: boolean }>()
// A small form returns to the page that opened it: the booking's own page, or the conversation's reservation panel.
const returning = ['dates', 'guest', 'private-note', 'payment', 'refund', 'change', 'cancel']
// A payment's page is a purchase; every other record is a reservation.
const endpoint = route.params.booking_type === 'payment'
  ? purchaseScreenEndpoint(orgSlug, bookingId, props.leaf, typeof route.query.payment === 'string' ? { payment: route.query.payment } : {})
  : bookingScreenEndpoint(orgSlug, bookingId, props.leaf, props.leaf === 'detail' ? { ...route.query, back: route.path } : !returning.includes(props.leaf) ? route.query : { ...route.query, back: route.path.replace(/\/[^/]+$/, '') })
</script>
