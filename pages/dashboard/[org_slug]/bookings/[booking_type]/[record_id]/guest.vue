<template>
  <BookingScreen id="booking-guest" leaf="guest" />
</template>

<script setup lang="ts">
import BookingScreen from '~/components/dashboard/BookingScreen.vue'

definePageMeta({ layout: 'dashboard' })
</script>
