<template>
  <!-- The settings provider holds what the leaves still on Vue read; the list is the screen. -->
  <OrganizationSettingsPage surface="brand">
    <CatalogScreenPage id="organization-brand" index :endpoint="screen.endpoint" :org-slug="screen.slug" @saved="screen.saved()" />
  </OrganizationSettingsPage>
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

// A row on Website: Website is both its pane and its Back.
definePageMeta({ layout: 'dashboard' })
const screen = useWebsiteScreen('brand')
</script>
