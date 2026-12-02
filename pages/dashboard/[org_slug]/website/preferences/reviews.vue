<template>
  <DashboardLeafPanel id="organization-website-reviews" :title="$t('cms.review_settings')" :footer="false">
    <EditorNavigationList :groups="[{ id: 'reviews', items }]" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import EditorNavigationList from '~/components/dashboard/EditorNavigationList.vue'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const items = computed(() => [
  { id: 'mode', get label() { return t('cms.guest_reviews') }, get summary() { return t('cms.guest_reviews_submitted_for_publication_require_approval_reviews_imported_from_google_maps') } },
  { id: 'reviews', get label() { return t('cms.manage_reviews') }, to: `/dashboard/${encodeURIComponent(String(route.params.org_slug))}/website/reviews` },
])
</script>
