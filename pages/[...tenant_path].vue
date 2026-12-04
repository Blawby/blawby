<template>
  <NuxtLayout :name="site.layout">
    <TenantCareersPage v-if="site.slug !== 'platform' && (routing.sourcePath === '/careers' || routing.sourcePath.startsWith('/careers/'))" :path="routing.sourcePath" :locale="routing.localeSegment" />
    <TenantPublicPage v-else :path="routing.sourcePath" :locale="routing.localeSegment" />
  </NuxtLayout>
</template>

<script setup lang="ts">
import { platformLocale } from '~/shared/platform-locales'
import { resolveTenantLocalePath, splitLocalePrefix } from '~/utils/tenant-locale-path'

definePageMeta({ layout: false, middleware: ['authored-page'] })

const route = useRoute()
const { site } = useTenantOrganization().organization
const routing = computed(() => {
  const candidate = splitLocalePrefix(route.path).localeSegment
  return resolveTenantLocalePath(route.path, candidate && platformLocale(candidate) ? [candidate] : [])
})
</script>
