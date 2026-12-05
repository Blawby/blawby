<template><DashboardDocumentIndex id="account-activity" :path="ACCOUNT_ACTIVITY_PATH" /></template>

<script setup lang="ts">
import DashboardDocumentIndex from '~/components/dashboard/DashboardDocumentIndex.vue'
import { ACCOUNT_ACTIVITY_PATH } from '~/shared/account-activity'

definePageMeta({ layout: 'dashboard', tab: 'menu', back: 'menu' })
useSeoMeta({ title: 'Past activity | Blawby', robots: 'noindex, nofollow' })
</script>
