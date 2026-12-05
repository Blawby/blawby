<template><DashboardLayoutPage id="account-organizations" :reference="{ kind: 'layout', endpoint: '/api/account/organization-list' }" /></template>

<script setup lang="ts">
import DashboardLayoutPage from '~/components/dashboard/DashboardLayoutPage.vue'

definePageMeta({ layout: 'dashboard' })
</script>
