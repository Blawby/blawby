<template>
  <CatalogScreenPage id="form-questions-copy" :endpoint="screen.endpoint" :org-slug="screen.slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { useFormQuestionsScreen } from '~/composables/useFormQuestionsScreen'

definePageMeta({ layout: 'dashboard' })
useSeoMeta({ robots: 'noindex, nofollow' })
const screen = useFormQuestionsScreen('questions-copy')
</script>
