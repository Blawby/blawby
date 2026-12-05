<template>
  <CatalogScreenPage :id="id" index :endpoint="endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

defineProps<{ id: string }>()
const { endpoint } = useBusinessCalendarSettingsLevel()
</script>
