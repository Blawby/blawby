<template>
  <DashboardLeafPanel
    id="review-visibility"
    :title="$t('cms.status')"
    :lead="$t('cms.a_published_review_appears_on_your_site_a_draft_review_is_hidden')"
    :saving="editor.saving.value"
    :disabled="editor.saveDisabled.value"
    :error="editor.errorMessage.value"
    @cancel="editor.revert"
    @save="editor.save"
  >
    <URadioGroup v-model="editor.form.status" :items="REVIEW_VISIBILITY_ITEMS" variant="card" class="w-full" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { reviewEditorKey } from '~/components/dashboard/ReviewEditorPage.vue'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })

const REVIEW_VISIBILITY_ITEMS = [
  { get label() { return t('cms.published') }, value: 'approved', get description() { return t('cms.shown_on_your_site') } },
  { get label() { return t('cms.draft') }, value: 'rejected', get description() { return t('cms.hidden_from_your_site') } },
]

const editor = inject(reviewEditorKey)!
</script>
