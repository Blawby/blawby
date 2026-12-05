<template>
  <CatalogScreenPage index id="account-booking-details" column="record" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { isAccountActivityKind } from '~/shared/account-activity'
const { t } = useI18n()

definePageMeta({ layout: 'dashboard', key: route => `${route.params.kind}:${route.params.id}` })
useSeoMeta({ title: () => t('cms.activity_details_blawby'), robots: 'noindex, nofollow' })

const route = useRoute()
if (!isAccountActivityKind(route.params.kind) || !route.params.id) throw createError({ statusCode: 404, get statusMessage() { return t('cms.activity_not_found') }, fatal: true })
</script>
