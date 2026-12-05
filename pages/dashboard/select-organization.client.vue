<template>
  <!--
    Which organization this session is in. A person who belongs to more than one is
    asked rather than sent somewhere by list order (#905), so nothing here is
    preselected and nothing is entered until Better Auth says the session moved.
  -->
  <div class="mx-auto flex min-h-dvh w-full max-w-lg flex-col justify-center gap-6 px-4 py-12">
    <div v-if="head">
      <h1 class="text-2xl font-semibold text-highlighted">{{ head.title }}</h1>
      <p v-if="head.lead" class="mt-2 text-sm text-muted">{{ head.lead }}</p>
    </div>
    <ExpoScreenEntry screen="catalog" :document-path="documentPath" @titled="head = $event" />
  </div>
</template>

<script setup lang="ts">
import ExpoScreenEntry from '~/components/dashboard/ExpoScreenEntry.vue'
import type { CatalogHead } from '@blawby/dashboard/host'
import { ACCOUNT_CHOOSE_ORGANIZATION_PATH } from '~/shared/account-screen'

// No organization scope yet, so no dashboard chrome and no scoped context. The server's document names the plan and page the sign-in carried.
definePageMeta({ layout: 'standalone' })
const { t } = useI18n()
useSeoMeta({ title: () => t('cms.choose_an_organization_blawby'), robots: 'noindex, nofollow' })

const route = useRoute()
const head = ref<CatalogHead>()
const text = (name: string) => typeof route.query[name] === 'string' ? route.query[name] : null
const documentPath = '/api/account/screen?' + new URLSearchParams({ path: ACCOUNT_CHOOSE_ORGANIZATION_PATH, ...text('plan') ? { plan: text('plan')! } : {}, ...text('redirect') ? { redirect: text('redirect')! } : {} })
</script>
