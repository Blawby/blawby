<template><DashboardDocumentLeaf id="member-profile" index :source="source" /></template>
<script setup lang="ts">
import DashboardDocumentLeaf from '~/components/dashboard/DashboardDocumentLeaf.vue'
import { accountAvailabilityPath } from '~/shared/account-screen'
definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const source = computed(() => accountAvailabilityPath(String(route.params.organization_id)) + '/profile')
</script>
