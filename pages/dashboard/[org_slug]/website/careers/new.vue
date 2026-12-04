<template>
  <DashboardIndexPanel id="career-job-editor" title="Add a job">
    <CareerJobEditor />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import CareerJobEditor from '~/components/dashboard/CareerJobEditor.vue'

definePageMeta({ layout: 'dashboard' })
useSeoMeta({ title: 'Add a job | Blawby Dashboard', robots: 'noindex, nofollow' })
</script>
