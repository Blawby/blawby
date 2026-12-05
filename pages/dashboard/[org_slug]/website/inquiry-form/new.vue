<template>
  <CatalogScreenPage id="form-question-new" :endpoint="screen.endpoint" :org-slug="screen.slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { useFormQuestionsScreen } from '~/composables/useFormQuestionsScreen'

definePageMeta({ layout: 'dashboard' })
useSeoMeta({ robots: 'noindex, nofollow' })
const screen = useFormQuestionsScreen('question', { question_id: 'new' })
</script>
