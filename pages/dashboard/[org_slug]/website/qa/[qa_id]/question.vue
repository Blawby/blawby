<template>
  <DashboardLeafPanel
    id="organization-qa-question"
    :title="$t('cms.question')"
    :saving="editor.saving.value"
    :disabled="editor.saveDisabled.value"
    :save-label="editor.saveLabel.value"
    :error="editor.errorMessage.value"
    @cancel="editor.revert"
    @save="editor.save"
  >
    <UTextarea v-model="editor.form.question" :aria-label="$t('cms.question')" :rows="4" autofocus class="w-full" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { qaEditorKey } from '~/components/dashboard/QaEditorPage.vue'

definePageMeta({ layout: 'dashboard' })

const editor = inject(qaEditorKey)!
</script>
