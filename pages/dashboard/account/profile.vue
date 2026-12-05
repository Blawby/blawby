<template>
  <AccountScreenPage id="account-profile" index :path="ACCOUNT_SETTINGS_DESTINATION.to" />
</template>

<script setup lang="ts">
import AccountScreenPage from '~/components/dashboard/AccountScreenPage.vue'
import { ACCOUNT_SETTINGS_DESTINATION } from '~/shared/account-screen'

// Account settings is a row on Menu, which is where Back goes.
definePageMeta({ layout: 'dashboard', tab: 'menu', back: 'menu' })
useSeoMeta({ title: 'Account settings | Blawby Dashboard', robots: 'noindex, nofollow' })
</script>
