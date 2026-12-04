<template>
  <DashboardLeafPanel
    id="organization-blog-post-publishing"
    :title="$t('cms.visibility')"
    :saving="editor.saving.value"
    :disabled="editor.saveDisabled.value"
    :save-label="editor.post.value?.status === 'published' ? $t('cms.save') : $t('cms.publish')"
    :error="editor.actionError.value || editor.loadError.value"
    @cancel="editor.revert"
    @save="editor.save"
  >
    <!--
      Save carries the lifecycle change too: what the fields say when you press
      Save is what the post becomes. One commit mechanism, like every leaf.
    -->
    <div v-if="editor.post.value" class="space-y-5" :inert="editor.saving.value">
      <p v-if="editor.post.value?.status !== 'published'" class="text-sm text-muted">{{ $t('cms.saving_here_publishes_the_article_now_nothing_is_published_later_on_its') }}</p>
      <UFormField label="URL slug" description="Changing the slug of a published article automatically creates a 301 redirect from the old URL.">
        <UInput v-model="editor.form.slug" :disabled="editor.saving.value" class="w-full font-mono text-sm" />
      </UFormField>
      <UFormField :label="$t('cms.visibility')" :description="editor.form.visibility === 'unlisted' ? $t('cms.anyone_with_the_link_can_read_it_it_stays_out_of_the') : $t('cms.appears_in_the_blog_search_feeds_and_the_sitemap')">
        <USelect v-model="editor.form.visibility" :items="[{ label: $t('cms.listed'), value: 'listed' }, { label: $t('cms.unlisted'), value: 'unlisted' }]" :disabled="editor.saving.value" class="w-full" />
      </UFormField>
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { blogEditorKey } from '~/lib/components/workspace/blog/BlogPostEditor.vue'

definePageMeta({ layout: 'dashboard' })

const editor = inject(blogEditorKey)!
</script>
