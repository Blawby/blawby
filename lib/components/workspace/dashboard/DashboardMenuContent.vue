<template>
  <component :is="accountPage || organizationPage ? DashboardIndexPanel : 'div'"
    v-bind="accountPage || organizationPage ? { id: accountPage ? 'account-menu' : 'organization-settings', title: screen?.title ?? '', column: 'leaf' } : {}">
    <template v-if="organizationPage" #right>
      <slot name="right" />
      <NuxtLink v-if="screen?.header_action?.to" :to="screen.header_action.to" :aria-label="screen.header_action.label" class="md:hidden">
        <UAvatar :src="screen.header_action.image ?? undefined" :alt="screen.header_action.summary"
          :style="screen.header_action.image_size ? { width: `${screen.header_action.image_size}px`, height: `${screen.header_action.image_size}px` } : undefined" />
      </NuxtLink>
    </template>
    <ExpoScreenEntry :key="endpoint" screen="catalog" :document-path="endpoint" :org-slug="organization?.slug" @titled="screen = $event" />
  </component>
</template>

<script setup lang="ts">
import DashboardIndexPanel from './DashboardIndexPanel.vue'
import ExpoScreenEntry from '~/components/dashboard/ExpoScreenEntry.vue'
import type { CatalogHead } from '@blawby/dashboard/host'
import { ACCOUNT_MENU_PATH } from '~/shared/account-screen'

defineProps<{ accountPage?: boolean; organizationPage?: boolean }>()
const { personal, organization } = useDashboardMenu()
const screen = ref<CatalogHead>()
// The same signed Menu document the slideover lists: the account's, or the organization's.
const endpoint = computed(() => personal.value || !organization.value
  ? '/api/account/screen?' + new URLSearchParams({ path: ACCOUNT_MENU_PATH })
  : '/api/dashboard/menu?' + new URLSearchParams({ view: 'screen', org: organization.value.slug }))
</script>
