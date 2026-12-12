<template>
  <DashboardLeafPanel
    id="organization-website-reviews"
    :title="$t('cms.review_settings')"
    :saving="editor.saving.value"
    :disabled="editor.saveDisabled.value"
    :error="editor.editorError.value ?? ''"
    @cancel="editor.revert"
    @save="editor.save"
  >
    <SettingRow v-model="editor.form.automatic_review_requests" :label="$t('cms.automatic_review_requests')" />
    <EditorNavigationList :groups="[{ id: 'reviews', items }]" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import EditorNavigationList from '~/components/dashboard/EditorNavigationList.vue'
import SettingRow from '~/components/dashboard/SettingRow.vue'
import { organizationSettingsEditorKey } from '~/lib/components/workspace/settings/OrganizationSettingsPage.vue'
const editor = inject(organizationSettingsEditorKey)!
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const items = computed(() => [
  { id: 'mode', get label() { return t('cms.guest_reviews') }, get summary() { return t('cms.guest_reviews_submitted_for_publication_require_approval_reviews_imported_from_google_maps') } },
  { id: 'reviews', get label() { return t('cms.manage_reviews') }, to: `/dashboard/${encodeURIComponent(String(route.params.org_slug))}/website/reviews` },
])
</script>
