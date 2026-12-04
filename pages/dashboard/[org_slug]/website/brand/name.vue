<template>
  <DashboardLeafPanel
    id="organization-name"
    :title="$t('cms.brand_name')"
    :saving="editor.saving.value"
    :disabled="editor.saveDisabled.value"
    :error="editor.editorError.value ?? ''"
    @cancel="editor.revert"
    @save="editor.save"
  >
    <p class="mb-2 text-sm font-semibold text-muted">{{ $t('cms.value_1_50_available', { value_1: editor.nameCharactersRemaining.value }) }}</p>
    <UInput v-model="editor.form.name" maxlength="50" autofocus class="w-full" />
    <UAlert v-if="editor.validationMessage.value" class="mt-6" color="error" variant="soft" :description="editor.validationMessage.value" />
    <div v-if="editor.socialCardRefresh.value" class="mt-6 space-y-3" aria-live="polite">
      <UAlert
        v-if="editor.socialCardRefresh.value.status === 'failed'"
        color="error"
        variant="soft"
        :title="$t('cms.the_name_was_saved_social_cards_still_need_updating')"
        :description="editor.socialCardRefresh.value.error ?? undefined"
      />
      <p v-else class="text-sm text-muted">
        {{ editor.socialCardRefresh.value.status === 'complete' ? $t('cms.social_cards_are_up_to_date') : $t('cms.social_cards_are_updating') }}
      </p>
      <UButton
        v-if="editor.socialCardRefresh.value.status !== 'complete'"
        type="button"
        variant="outline"
        :loading="editor.refreshingSocialCards.value"
        :disabled="editor.saving.value"
        @click="editor.finishSocialCardRefresh"
      >
        {{ editor.socialCardRefresh.value.status === 'failed' ? $t('cms.retry_social_cards') : $t('cms.finish_updating_social_cards') }}
      </UButton>
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { organizationSettingsEditorKey } from '~/lib/components/workspace/settings/OrganizationSettingsPage.vue'

definePageMeta({ layout: 'dashboard' })

const editor = inject(organizationSettingsEditorKey)!
</script>
