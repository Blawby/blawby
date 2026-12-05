<template>
  <DashboardIndexPanel id="organization-careers" title="Careers">
    <template #right>
      <UButton icon="i-lucide-plus" color="neutral" variant="soft" square aria-label="Add a job" :to="newJobPath" />
    </template>
    <CareerJobList />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import CareerJobList from '~/components/dashboard/CareerJobList.vue'
import { computed } from 'vue'

definePageMeta({ layout: 'dashboard' })
useSeoMeta({ title: 'Careers | Blawby Dashboard', robots: 'noindex, nofollow' })
const level = useRouteLevel()
const newJobPath = computed(() => `${level.path.value}/new`)
</script>
