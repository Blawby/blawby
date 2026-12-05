<template>
  <DashboardDocumentIndex id="account-calendar-day" :path="link.to" :endpoint="link.document.endpoint" column="leaf" />
</template>

<script setup lang="ts">
import DashboardDocumentIndex from '~/components/dashboard/DashboardDocumentIndex.vue'
import { accountCalendarLink } from '~/shared/account-calendar'
const route = useRoute(), router = useRouter()
const link = computed(() => accountCalendarLink(router.resolve({ path: route.path, query: route.query }).fullPath))
definePageMeta({ layout: 'dashboard' })
</script>
