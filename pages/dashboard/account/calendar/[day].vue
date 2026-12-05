<template>
  <CatalogScreenPage index id="account-calendar-day" :path="link.to" :endpoint="link.document.endpoint" column="leaf" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { accountCalendarLink } from '~/shared/account-calendar'
const route = useRoute(), router = useRouter()
const link = computed(() => accountCalendarLink(router.resolve({ path: route.path, query: route.query }).fullPath))
definePageMeta({ layout: 'dashboard' })
</script>
