<template>
  <DashboardIndexPanel id="career-job-editor" title="Edit job">
    <CareerJobEditor :job-id="jobId" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import CareerJobEditor from '~/components/dashboard/CareerJobEditor.vue'

definePageMeta({ layout: 'dashboard' })
useSeoMeta({ title: 'Edit job | Blawby Dashboard', robots: 'noindex, nofollow' })
const jobId = computed(() => String(useRoute().params.job_id ?? ''))
</script>
