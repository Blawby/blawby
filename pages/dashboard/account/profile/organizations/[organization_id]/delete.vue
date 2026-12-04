<template>
  <DashboardLeafPanel
    id="organization-delete"
    :title="$t('cms.delete_organization')"
    :footer="false"
  >
    <p class="text-base text-muted"> {{ $t('cms.permanently_deletes_this_organization_its_site_locations_content_and_media_and_removes') }} </p>
    <UAlert v-if="permissionError || deletionError" class="mt-4" color="error" variant="soft" icon="i-lucide-triangle-alert" :description="permissionError || deletionError" />
    <UFormField class="mt-6" :label="$t('cms.type_delete_to_confirm')">
      <UInput v-model="confirmText" :placeholder="$t('cms.delete_65daeb')" :disabled="deleting || !canDelete" class="w-full" />
    </UFormField>
    <UButton class="mt-6" color="error" variant="solid" size="lg" :disabled="confirmText !== 'DELETE' || !canDelete" :loading="deleting" @click="deleteOrganization">{{ $t('cms.delete_permanently') }}</UButton>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { authClient } from '~/lib/auth-client'
import { useOrganizationDeletePermission } from '~/composables/useOrganizationDeletePermission'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })

const route = useRoute()
const level = useRouteLevel()
const organizationId = computed(() => String(route.params.organization_id))
const { deletable, permissionError } = await useOrganizationDeletePermission(computed(() => [organizationId.value]))
const canDelete = computed(() => deletable.value.has(organizationId.value))
const confirmText = ref('')
const deleting = ref(false)
const deletionError = ref('')

// Better Auth decides who may delete; a member it refuses has no such page.
watchEffect(() => {
  if (level.mode.value === 'yield' || permissionError.value) return
  if (!canDelete.value) showError(createError({ statusCode: 403, get statusMessage() { return t('cms.only_an_owner_can_delete_this_organization') } }))
})

// Better Auth owns the deletion, its owner permission and the Stripe gate;
// Blawby contributes only its registered external-resource cleanup hook.
// The organization deleted is the one this URL names, never the active one.
async function deleteOrganization() {
  if (confirmText.value !== 'DELETE' || !canDelete.value) return
  deleting.value = true
  deletionError.value = ''
  try {
    const { error } = await authClient.organization.delete({ organizationId: organizationId.value })
    if (error) throw new Error(error.message || t('cms.deletion_failed_please_try_again'))
    // Better Auth's client refreshes its organization list and the session (whose
    // active organization the delete may have cleared) on its own.
    await navigateTo('/dashboard/account/profile/organizations', { replace: true })
  } catch (error) {
    deletionError.value = error instanceof Error ? error.message : t('cms.deletion_failed_please_try_again')
  } finally {
    deleting.value = false
  }
}

useSeoMeta({ title: () => t('cms.delete_organization_blawby'), robots: 'noindex, nofollow' })
</script>
