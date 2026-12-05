<template>
  <CatalogScreenPage id="platform-accounts" index :endpoint="endpoint" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { platformAccountsEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard', tab: 'menu', back: 'menu' })
const route = useRoute()
const slug = String(route.params.org_slug)
const text = (name: string) => typeof route.query[name] === 'string' ? route.query[name] : null
const endpoint = computed(() => platformAccountsEndpoint(slug, Number(text('offset') ?? 0), text('user'), text('organization')))
</script>
