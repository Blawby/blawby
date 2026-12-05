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
    <UAlert v-if="error" color="error" variant="soft" :title="getErrorMessage(error, 'The Menu could not be loaded.')" data-testid="dashboard-menu-error" />
    <DashboardScreenDocument v-else-if="screen" :document="screen" :active-item="activeItem" />
  </component>
</template>

<script setup lang="ts">
import DashboardIndexPanel from './DashboardIndexPanel.vue'
import DashboardScreenDocument from '~/components/dashboard/DashboardScreenDocument.vue'

defineProps<{ accountPage?: boolean; organizationPage?: boolean }>()
const { personal, organization } = useDashboardMenu()
const navigation = useOrganizationSettingsNavigation(organization)
const { activeItem, accountMenu, menu, menuStatus, error } = navigation
await navigation.ready
const screen = computed(() => {
  if (personal.value) return accountMenu.value
  const current = menu.value
  if (menuStatus.value === 'success' && current && current.organizationId === organization.value?.id) return current.screen
  return undefined
})
</script>
