<template>
  <DashboardIndexPanel id="organization-reviews" :title="$t('cms.reviews')">
    <TestimonialList />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import TestimonialList from '~/components/dashboard/TestimonialList.vue'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })

useSeoMeta({ title: () => t('cms.reviews_blawby'), robots: 'noindex, nofollow' })
</script>
