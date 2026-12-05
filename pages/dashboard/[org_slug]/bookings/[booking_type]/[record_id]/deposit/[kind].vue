<template>
  <BookingScreen id="booking-deposit-entry" :leaf="`deposit-entry-${route.params.kind}`" />
</template>

<script setup lang="ts">
import BookingScreen from '~/components/dashboard/BookingScreen.vue'

definePageMeta({ layout: 'dashboard', validate: route => ['received', 'returned', 'withheld'].includes(String(route.params.kind)) })
const route = useRoute()
</script>
