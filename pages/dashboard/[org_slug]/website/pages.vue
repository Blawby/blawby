<template>
  <DashboardIndexPanel id="organization-pages" :title="$t('cms.pages')">
    <template #right>
      <UButton
        icon="i-lucide-plus"
        color="neutral"
        variant="soft"
        square
        :aria-label="$t('cms.add_a_page')"
        :to="newPagePath"
      />
    </template>
    <TenantPageList />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import TenantPageList from '~/components/dashboard/TenantPageList.vue'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })

useSeoMeta({ title: () => t('cms.pages_blawby_dashboard'), robots: 'noindex, nofollow' })

const level = useRouteLevel()
const newPagePath = computed(() => `${level.path.value}/new`)
</script>
