<template>
  <article class="blog-article min-w-0" :data-surface="site">
    <header v-if="showHeader" class="blog-article-header mb-10">
      <!-- The category is the site's navigation, so the article does not repeat it. -->
      <h1 class="text-4xl font-bold leading-tight sm:text-5xl">{{ title }}</h1>
      <figure v-if="leadVideo" class="mt-6 space-y-3">
        <ContentVideoEmbed :url="leadVideo.data.url" :title="String(leadVideo.data.title || '')" class="rounded-2xl" />
        <figcaption v-if="leadVideo.data.caption" class="text-center text-sm opacity-70">{{ leadVideo.data.caption }}</figcaption>
      </figure>
      <p v-if="excerpt" class="mt-5 text-xl leading-relaxed opacity-75">{{ excerpt }}</p>
      <!--
        Who wrote it, then one date and the read time, on one line. The date is
        the latest edition's: an update replaces the publication date rather
        than sitting beside it. The site's own name is not repeated on its own site.
      -->
      <div v-if="showMeta && (authorName || publishedAt || $slots.author || $slots.share)" class="mt-7 flex flex-wrap items-center justify-between gap-4 border-y border-current/15 py-4">
        <slot name="author">
          <div class="flex items-center gap-3">
            <template v-if="authorName">
              <img v-if="authorImage" :src="authorImage" alt="" class="size-11 shrink-0 rounded-full object-cover">
              <span v-else aria-hidden="true" class="grid size-11 shrink-0 place-items-center rounded-full bg-current/10 text-sm font-semibold">{{ authorInitials }}</span>
            </template>
            <div>
              <p v-if="authorName" class="font-semibold">{{ authorName }}</p>
              <p class="flex flex-wrap items-center gap-x-2 text-sm opacity-65">
                <time v-if="revisedAt" :datetime="revisedAt">{{ t('site.posts.updated_on', { date: formatDate(revisedAt) }) }}</time>
                <time v-else-if="publishedAt" :datetime="publishedAt">{{ formatDate(publishedAt) }}</time>
                <span v-if="revisedAt || publishedAt" aria-hidden="true">·</span>
                <span>{{ t('site.posts.read_time', { count: readMinutes }) }}</span>
              </p>
            </div>
          </div>
        </slot>
        <slot name="share" />
      </div>
    </header>

    <!--
      The cover is the article's leading image block — rendered below in the
      hero position — so an article that opens with text has no cover, and there
      is no second place a picture could be duplicated from.
    -->

    <slot name="before-content" />

    <div class="space-y-4">
      <template v-for="{ block, index } in shownBlocks" :key="block.id || index">
        <section :data-block-index="index" class="group relative outline-none">
        <!-- eslint-disable vue/no-v-html -->
        <div v-if="block.type === 'markdown'" class="prose prose-lg max-w-none" v-html="renderMarkdown(String(block.data.markdown || ''), index)" />
        <!-- eslint-enable vue/no-v-html -->
        <component :is="`h${Math.max(2, Math.min(6, block.level || 2))}`" v-else-if="block.type === 'heading'" :id="`${headingAnchor(String(block.data.text || ''))}-${index}`" class="scroll-mt-28 text-2xl font-semibold">
          {{ block.data.text }}
        </component>
        <!-- The leading image block is the article's cover: same footprint as the old hero, and the share card derives from it. -->
        <figure v-else-if="block.type === 'image'" class="space-y-3" :data-cover="index === 0 ? '' : undefined">
          <div v-if="blockMedia(block)[0]?.kind === 'video' && blockMedia(block)[0]?.public_url" :class="index === 0 ? 'aspect-video w-full overflow-hidden rounded-2xl' : 'max-h-[70vh]'">
            <MediaPreview :item="{ url: String(blockMedia(block)[0]?.public_url), kind: 'video', poster: blockMedia(block)[0]?.thumbnail_url || undefined, alt: blockMedia(block)[0]?.alt_text || undefined }" :controls="reducedMotion === 'reduce'" :fill="index === 0" :class="index === 0 ? undefined : 'max-h-[70vh]'" />
          </div>
          <img v-else-if="blockMedia(block)[0]?.public_url" :src="String(blockMedia(block)[0]?.public_url)" :alt="String(blockMedia(block)[0]?.alt_text ?? '')" :class="index === 0 ? 'aspect-video w-full rounded-2xl object-cover' : 'mx-auto max-h-[70vh] max-w-full object-contain'">
          <div v-else class="flex min-h-48 items-center justify-center bg-black/5 text-sm opacity-70">{{ index === 0 ? t('cms.authoring_choose_a_cover_photo') : t('cms.authoring_choose_an_image') }}</div>
          <figcaption v-if="block.data.caption" class="text-center text-sm opacity-70">{{ block.data.caption }}</figcaption>
        </figure>
        <figure v-else-if="block.type === 'video'" class="space-y-3">
          <ContentVideoEmbed :url="block.data.url" :title="String(block.data.title || '')" class="rounded-2xl" />
          <figcaption v-if="block.data.caption" class="text-center text-sm opacity-70">{{ block.data.caption }}</figcaption>
        </figure>
        <dl v-else-if="block.type === 'faq' && isRenderable(block) && faqItems(block).length" class="space-y-5">
          <div v-for="(item, itemIndex) in faqItems(block)" :key="itemIndex">
            <dt class="font-semibold">{{ t('cms.authoring_question', { question: item.title ?? '' }) }}</dt>
            <dd class="mt-1 opacity-80">{{ t('cms.authoring_answer', { answer: item.description ?? '' }) }}</dd>
          </div>
        </dl>
        <ol v-else-if="block.type === 'how_to' && isRenderable(block)" class="list-decimal space-y-2 pl-6 text-lg leading-8">
          <li v-for="(step, stepIndex) in (block.data.steps as TenantPageHowToStep[])" :key="stepIndex">
            <p class="font-semibold">{{ step.name }}</p>
            <p v-if="step.text">{{ step.text }}</p>
          </li>
        </ol>
        <figure v-else-if="block.type === 'gallery'" class="space-y-3">
          <div class="grid gap-4 sm:grid-cols-2">
            <figure v-for="(item, itemIndex) in galleryItems(block)" :key="item.asset_id || itemIndex" class="space-y-2">
              <img v-if="item.public_url || item.thumbnail_url" :src="String(item.public_url || item.thumbnail_url)" :alt="String(item.alt_text || '')" class="aspect-video w-full rounded-lg object-cover">
              <figcaption v-if="item.caption" class="text-sm opacity-70">{{ item.caption }}</figcaption>
            </figure>
          </div>
          <figcaption v-if="block.data.caption" class="text-center text-sm opacity-70">{{ block.data.caption }}</figcaption>
        </figure>
        <TenantSubscribeBlock v-else-if="block.type === 'subscribe'" :block="subscribeBlock(block)" />
        <ContentAiAssistanceSection v-else-if="block.type === 'ai_assistance' && aiAssistanceProps(block)" v-bind="aiAssistanceProps(block)!" />
        <aside v-else-if="block.type === 'callout'" class="rounded-xl border border-current/15 bg-current/5 p-5">
          <h3 v-if="block.data.title" class="mb-2 font-semibold">{{ block.data.title }}</h3>
          <!--
            A callout's body is `body`, and it is literal text. This read
            `data.markdown || data.text`, and no stored callout has either key,
            so every callout in the blog rendered as an empty box.
          -->
          <div v-if="block.data.body" class="prose max-w-none whitespace-pre-wrap">{{ block.data.body }}</div>
        </aside>
        <div v-else-if="block.type === 'cta'" class="rounded-xl border border-current/15 p-6 text-center">
          <a v-if="blockMedia(block)[0]?.public_url && safeUrl(block.data.url)" :href="safeUrl(block.data.url)!" class="mb-4 block">
            <img :src="blockMedia(block)[0]!.public_url || ''" :alt="String(blockMedia(block)[0]!.alt_text ?? '')" class="mx-auto max-h-[28rem] w-full object-contain">
          </a>
          <h3 v-if="block.data.title" class="text-xl font-semibold">{{ block.data.title }}</h3>
          <p v-if="block.data.description" class="mt-2 opacity-75">{{ block.data.description }}</p>
          <a v-if="safeUrl(block.data.url)" :href="safeUrl(block.data.url)!" class="mt-4 inline-flex rounded-lg bg-current px-4 py-2 font-semibold text-white no-underline"><span class="mix-blend-difference">{{ block.data.label || t('site.posts.cta_default') }}</span></a>
        </div>
        <!-- Closed until opened, and in the server's HTML either way: crawlers and screen readers get every word. -->
        <details v-else-if="block.type === 'transcript' && isRenderable(block)" class="group/transcript rounded-xl border border-current/15">
          <summary class="flex cursor-pointer list-none items-center justify-between gap-3 p-5 font-semibold [&::-webkit-details-marker]:hidden">
            {{ transcriptLabel(block.data, registryLocale) }}
            <UIcon name="i-lucide-chevron-down" class="size-5 shrink-0 transition-transform group-open/transcript:rotate-180" />
          </summary>
          <!-- eslint-disable-next-line vue/no-v-html -->
          <div class="prose max-w-none border-t border-current/15 px-5 pb-5 pt-4" v-html="renderMarkdown(String(block.data.markdown || ''), index)" />
        </details>
        <hr v-else-if="block.type === 'divider'" class="border-current opacity-20">
        </section>
      </template>
    </div>
    <slot name="footer" />
  </article>
</template>

<script setup lang="ts">
import ContentAiAssistanceSection from '~/components/content/ContentAiAssistanceSection.vue'
import TenantSubscribeBlock from '~/components/tenant/TenantSubscribeBlock.vue'
import ContentVideoEmbed from '~/components/content/ContentVideoEmbed.vue'
import MediaPreview, { provideMediaPreviews } from '~/components/MediaPreview.vue'
import { usePreferredReducedMotion } from '@vueuse/core'
import { headingAnchor, renderMarkdownToHtml, sanitizeHtmlForSsr } from '~/utils/markdown'
import { sanitizeUrl } from '~/utils/sanitize'
import { loadDomPurify } from '~/utils/dom-purify-loader'
import { formatTimestamp } from '~/utils/timezone'
import { transcriptLabel, tenantPageBlockRegistry, normalizeTenantPageBlocks, type TenantPageHowToStep } from '~/utils/tenant-page-blocks'

interface BlogEditorBlock {
  id?: string
  type: string
  position?: number
  level?: number | null
  parent_block_id?: string | null
  data: Record<string, unknown>
  media?: Array<{ asset_id: string; slot: string; sort_order?: number; public_url?: string | null; thumbnail_url?: string | null; kind?: string | null; alt_text?: string | null; caption?: string | null }>
  updated_at?: string
}

const { t, locale: registryLocale, localePath } = useI18n()
const blockRegistry = computed(() => tenantPageBlockRegistry(registryLocale.value))

function subscribeBlock(block: BlogEditorBlock) {
  if (!block.id) throw new Error('A public newsletter signup requires its persisted block ID')
  return normalizeTenantPageBlocks([block])[0]!
}

const props = withDefaults(defineProps<{
  title: string
  blocks: BlogEditorBlock[]
  excerpt?: string | null
  publishedAt?: string | null
  updatedAt?: string | null
  authorName?: string | null
  authorImage?: string | null
  organizationName?: string | null
  site?: 'tenant' | 'platform'
  showHeader?: boolean
  showMeta?: boolean
}>(), {
  excerpt: null, publishedAt: null, updatedAt: null, authorName: null, authorImage: null, organizationName: null,
  site: 'tenant', showHeader: true, showMeta: true,
})
const authorInitials = computed(() => String(props.authorName || props.organizationName || 'A').split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase())
provideMediaPreviews(ref(false))
const reducedMotion = usePreferredReducedMotion()
const hasCover = computed(() => props.blocks[0]?.type === 'image')
/**
 * A published article with a video leads with it, under the title: Google
 * indexes a video only on a watch page, one where the video is the main thing
 * in the first screen. It takes the cover's place; the cover stays the share
 * card.
 */
const leadIndex = computed(() => !props.showHeader ? -1 : props.blocks.findIndex(block => block.type === 'video'))
const leadVideo = computed(() => props.blocks[leadIndex.value] ?? null)
const shownBlocks = computed(() => props.blocks.map((block, index) => ({ block, index }))
  .filter(({ index }) => leadIndex.value < 0 || (index !== leadIndex.value && !(index === 0 && hasCover.value))))
function formatDate(value: string) { return formatTimestamp(value, registryLocale.value, 'UTC', { dateStyle: 'medium' }) }
// At two hundred words a minute, from the words a reader reads: a transcript repeats the video, so it is not counted.
const readMinutes = computed(() => {
  const words = props.blocks
    .map(block => block.type === 'heading' ? block.data.text : block.type === 'markdown' ? block.data.markdown : null)
    .filter(value => typeof value === 'string')
    .join(' ').trim().split(/\s+/).filter(Boolean).length
  return Math.max(1, Math.ceil(words / 200))
})
// A save moments after publishing is the same edition; only a later one is an update.
const revisedAt = computed(() => {
  if (!props.updatedAt || !props.publishedAt) return null
  const updated = new Date(props.updatedAt).getTime()
  const published = new Date(props.publishedAt).getTime()
  if (Number.isNaN(updated) || Number.isNaN(published)) return null
  return Math.abs(updated - published) > 60_000 ? props.updatedAt : null
})
const DOMPurify = import.meta.client ? await loadDomPurify() : { sanitize: sanitizeHtmlForSsr }
function renderMarkdown(value: string, index: number) { return DOMPurify.sanitize(renderMarkdownToHtml(value, index, localePath)) }
// Q&A records are attached to the block by the server for the article's path; the editor never holds them.
function faqItems(block: BlogEditorBlock) { return Array.isArray(block.data.items) ? block.data.items as Array<{ title?: string; description?: string }> : [] }
function isRenderable(block: BlogEditorBlock) { return block.data.status !== 'inactive' && block.data.render_enabled !== false }
function blockMedia(block: BlogEditorBlock) { return Array.isArray(block.media) ? block.media.filter(item => item.slot === 'media') : [] }
function galleryItems(block: BlogEditorBlock) { return Array.isArray(block.media) ? block.media.filter(item => item.slot === 'gallery') : [] }
function safeUrl(value: unknown) { return sanitizeUrl(typeof value === 'string' ? value : null) }
function aiAssistanceProps(block: BlogEditorBlock) {
  if (block.data.render_enabled === false || block.data.status === 'inactive') return null
  const prompts = Array.isArray(block.data.prompts) ? block.data.prompts : []
  const normalized = prompts.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const prompt = item as Record<string, unknown>
    if (typeof prompt.prompt !== 'string' || !prompt.prompt.trim()) return []
    return [{ title: typeof prompt.title === 'string' ? prompt.title : null, prompt: prompt.prompt, description: typeof prompt.description === 'string' ? prompt.description : null, copyLabel: typeof prompt.copy_label === 'string' ? prompt.copy_label : t('cms.authoring_copy_prompt') }]
  })
  return normalized.length ? { label: typeof block.data.label === 'string' ? block.data.label : blockRegistry.value.ai_assistance.label, intro: typeof block.data.intro === 'string' ? block.data.intro : null, collapsed: block.data.collapsed !== false, maxVisibleLines: typeof block.data.max_visible_lines === 'number' ? block.data.max_visible_lines : undefined, prompts: normalized } : null
}
</script>

<style scoped>
.blog-article[data-surface="tenant"] { color: var(--ui-text); }
.blog-article[data-surface="tenant"] .blog-article-header h1 { color: var(--tenant-primary, currentColor); }
</style>
