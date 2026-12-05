<template>
  <CatalogScreenPage id="form-question" :endpoint="screen.endpoint" :org-slug="screen.slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { useFormQuestionsScreen } from '~/composables/useFormQuestionsScreen'

definePageMeta({ layout: 'dashboard' })
useSeoMeta({ robots: 'noindex, nofollow' })
const screen = useFormQuestionsScreen('question', { question_id: String(useRoute().params.question_id) })
</script>
