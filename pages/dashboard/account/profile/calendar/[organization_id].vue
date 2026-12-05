<template>
  <CatalogScreenPage id="member-availability" index />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard', key: route => String(route.params.organization_id) })
</script>
