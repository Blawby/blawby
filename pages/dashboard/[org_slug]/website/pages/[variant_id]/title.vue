<template>
  <DashboardLeafPanel
    id="organization-page-title"
    :title="$t('cms.title')"
    :saving="editor.saving.value"
    :disabled="editor.saveDisabled.value"
    :save-label="editor.saveLabel.value"
    :error="editor.loadError.value ?? editor.errorMessage.value"
    @cancel="editor.revert"
    @save="editor.save"
  >
    <template v-if="!editor.loadError.value">
      <div class="space-y-5">
        <div>
          <p class="mb-2 text-sm font-semibold text-muted">{{ $t('cms.value_1_200_available', { value_1: charactersRemaining }) }}</p>
          <UInput v-model="editor.draft.value.title" :aria-label="$t('cms.title')" maxlength="200" autofocus class="w-full" />
        </div>
        <UFormField
          v-if="editor.draft.value.page_type !== 'system' && !isHomePage && editor.draft.value.id === editor.draft.value.page_id"
          label="URL path"
          description="Changing the path automatically creates a 301 redirect from the old URL."
        >
          <UInput v-model="editor.draft.value.path" placeholder="/about-us" class="w-full font-mono text-sm" />
        </UFormField>
      </div>
    </template>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { tenantPageEditorKey } from '~/components/dashboard/TenantPageEditorPage.vue'

definePageMeta({ layout: 'dashboard' })

const editor = inject(tenantPageEditorKey)!
const isHomePage = editor.draft.value?.path === '/'
const charactersRemaining = computed(() => 200 - (editor.draft.value?.title?.length ?? 0))
</script>
