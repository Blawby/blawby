<template>
  <DashboardLeafPanel
    id="organization-qa-visibility"
    :title="$t('cms.status')"
    :lead="$t('cms.a_published_question_appears_on_your_site_a_draft_question_is_hidden')"
    :saving="editor.saving.value"
    :disabled="editor.saveDisabled.value"
    :save-label="editor.saveLabel.value"
    :error="editor.errorMessage.value"
    @cancel="editor.revert"
    @save="editor.save"
  >
    <SettingRow v-model="editor.form.published" :label="$t('cms.published')" :description="$t('cms.a_published_question_appears_on_the_page_it_is_filed_under')" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import SettingRow from '~/components/dashboard/SettingRow.vue'
import { qaEditorKey } from '~/components/dashboard/QaEditorPage.vue'

definePageMeta({ layout: 'dashboard' })

const editor = inject(qaEditorKey)!
</script>
