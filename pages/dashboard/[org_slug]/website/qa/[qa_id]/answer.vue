<template>
  <DashboardLeafPanel
    id="organization-qa-answer"
    :title="$t('cms.answer')"
    :saving="editor.saving.value"
    :disabled="editor.saveDisabled.value"
    :save-label="editor.saveLabel.value"
    :error="editor.errorMessage.value"
    @cancel="editor.revert"
    @save="editor.save"
  >
    <UTextarea v-model="editor.form.answer" :aria-label="$t('cms.answer')" variant="none" :rows="1" autoresize autofocus class="w-full" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { qaEditorKey } from '~/components/dashboard/QaEditorPage.vue'

definePageMeta({ layout: 'dashboard' })

const editor = inject(qaEditorKey)!
</script>
