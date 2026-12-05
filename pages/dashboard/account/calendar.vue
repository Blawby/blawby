<template>
  <AccountScreenPage index id="account-calendar" :path="link.to" :endpoint="link.document.endpoint" column="record" />
</template>

<script setup lang="ts">
import AccountScreenPage from '~/components/dashboard/AccountScreenPage.vue'
import { ACCOUNT_CALENDAR_PATH, accountCalendarLink } from '~/shared/account-calendar'
const route = useRoute(), router = useRouter()
const link = computed(() => accountCalendarLink(router.resolve({ path: ACCOUNT_CALENDAR_PATH, query: route.query }).fullPath))
definePageMeta({ layout: 'dashboard', tab: 'calendar' })
</script>
