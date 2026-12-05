<template>
  <CatalogScreenPage id="organization-sharing-image" :endpoint="screen.endpoint" :org-slug="screen.slug" @saved="screen.saved()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const screen = useWebsiteScreen('brand/sharing-image')
</script>
