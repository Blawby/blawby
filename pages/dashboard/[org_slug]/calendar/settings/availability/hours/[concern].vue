<template><CatalogScreenPage id="calendar-location-hours" :endpoint="endpoint" /></template>
<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard', key: route => [route.path, route.query.settings_location_id ?? route.query.location_id ?? ''].join(':') })
const { endpoint } = useBusinessCalendarSettingsLevel()
</script>
