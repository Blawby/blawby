<template>
  <DashboardLeafPanel
    id="organization-announcement-button"
    :title="$t('cms.button')"
    :saving="editor.saving.value"
    :disabled="editor.saveDisabled.value"
    :error="editor.editorError.value ?? editor.validationMessage.value ?? ''"
    @cancel="editor.revert"
    @save="editor.save"
  >
    <div class="space-y-6">
      <UFormField :label="$t('cms.button_label')" :hint="$t('cms.optional')">
        <UInput v-model="editor.form.announcementCtaLabel" :placeholder="$t('cms.learn_more')" autofocus class="w-full" />
      </UFormField>
      <UFormField :label="$t('cms.button_url')" :hint="$t('cms.optional')">
        <UInput v-model="editor.form.announcementCtaUrl" type="url" :placeholder="$t('cms.https_e98a62')" class="w-full" />
      </UFormField>
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { organizationSettingsEditorKey } from '~/lib/components/workspace/settings/OrganizationSettingsPage.vue'

definePageMeta({ layout: 'dashboard' })

const editor = inject(organizationSettingsEditorKey)!
</script>
