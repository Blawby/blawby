<template>
  <!-- The settings provider holds what the leaves still on Vue read; the list is the screen. -->
  <OrganizationSettingsPage surface="preferences">
    <CatalogScreenPage id="organization-preferences" index :endpoint="screen.endpoint" :org-slug="screen.slug" @saved="screen.saved()" />
  </OrganizationSettingsPage>
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

// A level below Website: Website is both its pane and its Back.
definePageMeta({ layout: 'dashboard' })
const screen = useWebsiteScreen('preferences')
</script>
