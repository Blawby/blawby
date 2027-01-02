<template>
  <DefineFeatures>
    <dl class="mt-8 space-y-6">
      <div v-for="feature in features" :key="feature.name">
        <dt class="tenant-display text-xl font-bold text-highlighted">{{ feature.name }}</dt>
        <dd class="mt-2 text-sm leading-6 text-muted">{{ feature.desc }}</dd>
      </div>
    </dl>
  </DefineFeatures>

  <!-- A video, with any pictures under it, beside a list of points -->
  <section v-if="!wideImage && (block.data.video_url || features.length)" class="relative isolate overflow-hidden bg-elevated py-20" data-parity-section="approach">
    <div class="tenant-container">
      <div class="grid grid-cols-1 items-center gap-x-12 gap-y-12 lg:grid-cols-2">
        <div>
          <div class="border-b border-default pb-8">
            <h2 class="tenant-display text-3xl font-bold text-highlighted sm:text-4xl">{{ title }}</h2>
            <p v-if="accent" class="mt-2"><strong class="relative whitespace-nowrap tenant-display text-3xl font-bold text-primary sm:text-4xl">{{ accent }}</strong></p>
          </div>
          <FeatureList v-if="features.length" />
          <div v-else-if="body" class="mt-6 text-base leading-relaxed text-muted">
            <p>{{ body }}</p>
          </div>
          <div v-if="actions.length" class="mt-8 flex flex-wrap gap-4">
            <TenantButton v-for="(action, index) in actions" :key="action.url" :to="action.url" :variant="index ? 'outline' : undefined">{{ action.label }}</TenantButton>
          </div>
        </div>
        <div>
          <div v-if="block.data.video_url" class="overflow-hidden rounded-xl bg-muted shadow-lg">
            <ContentVideoEmbed :url="block.data.video_url" :title="videoTitle || title" />
          </div>
          <div v-else-if="image" class="overflow-hidden rounded-xl bg-muted shadow-lg">
            <img :src="image" :alt="imageAlt" loading="lazy" class="aspect-4/3 w-full object-cover">
          </div>
          <div v-if="images.length" class="mt-4 grid grid-cols-2 gap-4">
            <div v-for="img in images" :key="img.url" class="aspect-square overflow-hidden rounded-lg bg-muted">
              <img :src="img.url" :alt="img.alt || ''" width="600" height="400" loading="lazy" class="size-full object-cover">
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>

  <!-- Image alongside story text -->
  <section v-else-if="title || body || details || features.length || $slots['media-after']" :class="wideImage ? 'py-16 sm:py-24' : 'py-20'" data-parity-section="brand-story">
    <div class="tenant-container">
      <div :class="columns(!!$slots['media-after'])">
        <div v-if="image" class="overflow-hidden bg-muted" :class="wideImage ? 'rounded-lg lg:col-span-4' : 'rounded-2xl shadow-md'">
          <MediaPreview
            v-if="asset?.kind === 'video'"
            :item="{ url: image, kind: 'video', poster: asset.thumbnail_url ?? undefined, alt: imageAlt }"
            :fill="!wideImage"
            :class="{ 'aspect-4/3': !wideImage }"
            :show-play-indicator="false"
            controls
          />
          <img
            v-else
            :src="image"
            :alt="imageAlt"
            :width="wideImage ? asset?.width ?? undefined : undefined"
            :height="wideImage ? asset?.height ?? undefined : undefined"
            :loading="wideImage && opensPage ? 'eager' : 'lazy'"
            class="w-full"
            :class="wideImage ? 'h-auto' : 'aspect-4/3 object-cover'"
          >
        </div>
        <div :class="wideImage && (image || $slots['media-after']) && ['lg:col-span-3', $slots['media-after'] && 'lg:col-start-5 lg:row-span-2 lg:row-start-1']">
          <p v-if="kicker" class="tenant-kicker mb-4">{{ kicker }}</p>
          <div v-if="stars" class="mb-4" role="img" :aria-label="t('site.reviews.stars_aria', { rating: 5 })">
            <TenantHeroStars class="mb-0" />
          </div>
          <component :is="opensPage ? 'h1' : 'h2'" v-if="title" class="text-highlighted" :class="[wideImage ? 'text-2xl font-bold tracking-tight [font-family:var(--font-heading)] sm:text-3xl' : 'tenant-display-md', !image && 'max-w-3xl']">
            {{ title }}
          </component>
          <TenantRichText v-if="body" :content="body" unstyled class="mt-6 whitespace-pre-line text-base leading-relaxed text-muted" :class="image ? '' : 'max-w-2xl'" />
          <div v-if="actions.length" :class="wideImage ? 'mt-10 grid gap-x-6 gap-y-4 sm:grid-cols-2' : 'mt-8 flex flex-wrap gap-4'">
            <TenantButton
              v-for="(action, index) in actions"
              :key="action.url"
              :to="action.url"
              :variant="index === 0 ? 'solid' : wideImage ? 'soft' : 'outline'"
              :size="wideImage ? 'lg' : undefined"
            >{{ action.label }}</TenantButton>
          </div>
          <TenantPageMarkdown v-if="details" :content="details" class="prose prose-sm mt-10 max-w-none border-t border-default pt-10 text-muted prose-headings:text-sm prose-headings:text-highlighted" />
          <FeatureList v-if="features.length" />
        </div>
        <div v-if="wideImage && $slots['media-after']" class="min-w-0 lg:col-span-4 lg:col-start-1 lg:row-start-2 lg:mt-4">
          <slot name="media-after" />
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import type { PublicTenantPage } from '~/server/utils/public-tenant-pages'
import type { TenantPageBlock } from '~/utils/tenant-page-blocks'
import { createReusableTemplate } from '@vueuse/core'
import { blockText, blockTextOrNull, blockRecords, blockMedia } from '~/utils/tenant-page-block-data'
import { isInternalRoute, siteHref } from '~/shared/site-link'
import ContentVideoEmbed from '~/components/content/ContentVideoEmbed.vue'
import MediaPreview from '~/components/MediaPreview.vue'

const props = defineProps<{ block: TenantPageBlock; page: PublicTenantPage }>()
defineSlots<{ 'media-after'?: () => unknown }>()
const { localePath, t } = useI18n()
const [DefineFeatures, FeatureList] = createReusableTemplate()

const title = computed(() => blockText(props.block.data.title))
const accent = computed(() => blockTextOrNull(props.block.data.accent))
const kicker = computed(() => blockText(props.block.data.eyebrow) || blockText(props.block.data.kicker) || '')
const body = computed(() => blockText(props.block.data.body) || blockText(props.block.data.description))
const wideImage = computed(() => props.block.data.layout === 'wide_image')
const details = computed(() => wideImage.value ? blockText(props.block.data.details) : '')
const stars = computed(() => wideImage.value && props.block.data.stars === 'visible')
const videoTitle = computed(() => blockTextOrNull(props.block.data.video_title))
const actions = computed(() => [[props.block.data.label, props.block.data.url], [props.block.data.secondary_label, props.block.data.secondary_url]]
  .map(([label, url]) => ({ label: blockText(label), url: blockText(url) }))
  .filter(action => action.label && action.url)
  .map(action => ({ ...action, url: isInternalRoute(action.url) ? localePath(action.url) : siteHref(action.url) })))
// The page's first block carries its headline.
const opensPage = computed(() => props.page.blocks.find(block => !block.parent_block_id)?.id === props.block.id)

const asset = computed(() => blockMedia(props.block, 'media')[0] ?? null)
const image = computed(() => asset.value?.public_url ?? '')
const imageAlt = computed(() => asset.value?.alt_text ?? title.value)
function columns(hasTabs: boolean) {
  if (wideImage.value && (image.value || hasTabs)) {
    return ['grid items-start gap-14 sm:gap-16 lg:grid-cols-7 lg:gap-x-8 xl:gap-x-16',
      hasTabs ? 'lg:gap-y-0' : 'lg:gap-y-8 xl:gap-y-16']
  }
  return image.value ? 'grid gap-16 lg:grid-cols-2 lg:items-center' : undefined
}

const features = computed(() => blockRecords(props.block.data.items)
  .map(item => ({ name: blockText(item.title), desc: blockText(item.description) }))
  .filter(feature => feature.name))

const images = computed(() => blockMedia(props.block, 'gallery')
  .map(item => ({ url: item.public_url ?? '', alt: item.alt_text ?? null }))
  .filter(img => img.url))
</script>
