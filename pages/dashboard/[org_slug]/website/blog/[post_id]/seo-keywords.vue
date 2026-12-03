<template>
  <DashboardLeafPanel
    id="organization-blog-post-seo-keywords"
    :title="$t('cms.seo_keywords')"
    :saving="editor.saving.value"
    :disabled="editor.saveDisabled.value"
    :error="editor.actionError.value || editor.loadError.value"
    @cancel="editor.revert"
    @save="editor.save"
  >
    <UInput v-if="editor.post.value" v-model="editor.form.seo_keywords" :aria-label="$t('cms.seo_keywords')" variant="none" :maxlength="500" autofocus :disabled="editor.saving.value" class="w-full" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { blogEditorKey } from '~/lib/components/workspace/blog/BlogPostEditor.vue'

definePageMeta({ layout: 'dashboard' })

const editor = inject(blogEditorKey)!
</script>
