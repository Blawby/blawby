<template>
  <AccountScreenPage id="account-notifications" index :path="ACCOUNT_NOTIFICATIONS_PATH" />
</template>

<script setup lang="ts">
import AccountScreenPage from '~/components/dashboard/AccountScreenPage.vue'
import { ACCOUNT_NOTIFICATIONS_PATH } from '~/shared/account-screen'

definePageMeta({ layout: 'dashboard' })
useSeoMeta({ title: 'Notifications | Blawby Dashboard', robots: 'noindex, nofollow' })
</script>
