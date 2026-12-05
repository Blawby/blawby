<template>
  <AccountScreenPage id="member-availability" index />
</template>

<script setup lang="ts">
import AccountScreenPage from '~/components/dashboard/AccountScreenPage.vue'

definePageMeta({ layout: 'dashboard', key: route => String(route.params.organization_id) })
</script>
