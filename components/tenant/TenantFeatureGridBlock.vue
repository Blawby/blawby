<template>
  <!-- Pricing Section -->
  <section v-if="isPricing" class="relative isolate bg-elevated py-16" data-parity-section="pricing">
    <TenantBlockBackground :block="block" />
    <div class="tenant-container">
      <template v-if="individualPlans.length">
        <div class="mx-4 mb-12 text-center">
          <h2 class="mb-2 text-3xl font-semibold text-highlighted">{{ $t('cms.pricing_individuals_families') }}</h2>
          <p class="text-base text-muted">{{ $t('cms.pricing_income_sliding_scale') }}</p>
        </div>
        <div class="mx-4 mb-12 grid grid-cols-1 gap-y-10 sm:mx-auto lg:grid-cols-2 lg:gap-x-8 xl:grid-cols-3">
          <TenantPricePlan v-for="plan in individualPlans" :key="`${plan.discount}-${plan.price}`" :plan="plan" />
        </div>
      </template>

      <template v-if="businessPlans.length">
        <div class="mx-4 mb-12 text-center">
          <h2 class="mb-2 text-3xl font-semibold text-highlighted">{{ $t('cms.pricing_small_business_nonprofits') }}</h2>
          <p class="text-base text-muted">{{ $t('cms.pricing_organization_discount') }}</p>
        </div>
        <div class="mx-4 mb-12 grid grid-cols-1 gap-y-10 sm:mx-auto lg:grid-cols-2 lg:gap-x-8 xl:grid-cols-3">
          <TenantPricePlan v-for="plan in businessPlans" :key="`${plan.discount}-${plan.price}`" :plan="plan" business />
        </div>
      </template>

      <TenantPricingCalculator v-if="calculator.enabled !== false && tableRows.length" :rows="tableRows" :note="String(calculator.note || '')" />

      <div v-if="tableRows.length" class="mt-12 grid gap-6 lg:grid-cols-[1fr_2fr]">
        <div>
          <h3 class="text-lg font-semibold text-highlighted">{{ $t('cms.federal_poverty_guidelines') }}</h3>
          <p class="mt-2 text-sm leading-6 text-muted">{{ table.notice }}</p>
        </div>
        <div class="overflow-x-auto rounded-lg shadow ring-1 ring-default">
          <table class="min-w-full divide-y divide-default">
            <thead class="bg-muted">
              <tr>
                <th v-for="column in tableColumns" :key="column" scope="col" class="whitespace-nowrap px-4 py-3 text-left text-sm font-semibold text-highlighted">{{ column }}</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-default bg-elevated">
              <tr v-for="(row, index) in tableRows" :key="index">
                <td v-for="cell in row" :key="String(cell)" class="whitespace-nowrap px-4 py-4 text-sm text-default">{{ cell }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <div v-if="ctaLabel && ctaUrl" class="mt-10 flex justify-center">
        <TenantButton :to="ctaUrl">{{ ctaLabel }}</TenantButton>
      </div>
    </div>
  </section>

  <!-- Published Articles / Blog Grid -->
  <div v-else-if="isArticles && posts.length" class="relative isolate tenant-container my-8" data-parity-section="articles">
    <TenantBlockBackground :block="block" />
    <TenantSectionHeading v-if="heading" :title="heading" centered />
    <div class="mx-auto my-16 grid max-w-2xl gap-6 sm:mt-20 md:grid-cols-2 lg:mx-0 lg:max-w-none lg:grid-cols-3">
      <ArticleCard v-for="post in posts" :key="post.path" :article="post" />
    </div>
    <div v-if="ctaLabel && ctaUrl" class="mt-10 flex justify-center">
      <TenantButton :to="ctaUrl">{{ ctaLabel }}</TenantButton>
    </div>
  </div>

  <!-- Practice Area Features (list with interactive media preview) -->
  <div v-else-if="isPracticeArea" class="relative isolate">
    <TenantBlockBackground :block="block" />
    <TenantPracticeAreaFeatures :features="features" :cta-label="ctaLabel" :cta-url="ctaUrl" />
  </div>

  <!-- Logos: the words and button on one side, the logos on the other, no cards -->
  <section v-else-if="layout === 'strip' && features.length" class="isolate relative py-16" data-parity-section="logos">
    <TenantBlockBackground :block="block" />
    <div class="tenant-container grid items-center gap-12 lg:grid-cols-2">
      <div class="max-w-xl">
        <p v-if="kicker" class="tenant-kicker mb-4">{{ kicker }}</p>
        <h2 v-if="heading" class="tenant-display-md text-highlighted">{{ heading }}</h2>
        <p v-if="description" class="mt-4 text-lg leading-8 text-muted">{{ description }}</p>
        <div v-if="ctaLabel && ctaUrl" class="mt-8">
          <TenantButton :to="ctaUrl">{{ ctaLabel }}</TenantButton>
        </div>
      </div>
      <ul class="grid grid-cols-2 items-center gap-x-8 gap-y-12 sm:grid-cols-3 lg:grid-cols-2" role="list">
        <li v-for="(feature, index) in features" :key="index">
          <img v-if="feature.media[0]?.public_url" :src="feature.media[0].public_url!" :alt="feature.title" width="160" height="48" loading="lazy" class="max-h-12 w-full object-contain object-left">
          <span v-else class="text-lg font-semibold text-highlighted">{{ feature.title }}</span>
        </li>
      </ul>
    </div>
  </section>

  <!-- List: one row per item, its name and details beside what it says -->
  <section v-else-if="layout === 'list' && features.length" class="isolate relative py-16" data-parity-section="list">
    <TenantBlockBackground :block="block" />
    <div class="tenant-container">
      <div v-if="heading || kicker || description" class="mb-10 max-w-2xl">
        <p v-if="kicker" class="tenant-kicker mb-4">{{ kicker }}</p>
        <h2 v-if="heading" class="tenant-display-md text-highlighted">{{ heading }}</h2>
        <p v-if="description" class="mt-4 text-lg leading-8 text-muted">{{ description }}</p>
      </div>
      <ul class="divide-y divide-default border-y border-default" role="list">
        <li v-for="(feature, index) in features" :key="index" class="grid gap-4 py-10 lg:grid-cols-12 lg:gap-8">
          <div class="lg:col-span-3">
            <p v-if="feature.value" class="whitespace-pre-line text-sm text-muted first-line:font-semibold first-line:text-highlighted">{{ feature.value }}</p>
          </div>
          <div class="lg:col-span-3">
            <p v-if="feature.description" class="text-sm text-muted">
              <template v-for="(part, partIndex) in feature.description.split(/(★+)/)" :key="partIndex"><span v-if="part.startsWith('★')" class="rating-star">{{ part }}</span><template v-else>{{ part }}</template></template>
            </p>
            <NuxtLink v-if="feature.url && feature.linkLabel" :to="feature.url" class="mt-2 inline-block text-sm font-medium text-primary hover:underline">{{ feature.linkLabel }}</NuxtLink>
          </div>
          <div class="lg:col-span-6">
            <h3 class="font-semibold text-highlighted">{{ feature.title }}</h3>
            <TenantRichText v-if="feature.body" unstyled class="prose prose-sm mt-3 max-w-none text-sm text-default" :content="feature.body" />
          </div>
        </li>
      </ul>
    </div>
  </section>

  <!-- Open columns: two columns of a small icon, a bold name and its detail, no cards -->
  <section v-else-if="layout === 'columns' && features.length" class="isolate relative py-16" data-parity-section="columns">
    <TenantBlockBackground :block="block" />
    <div class="tenant-container">
      <div v-if="heading || kicker || description" class="mb-12 max-w-2xl">
        <p v-if="kicker" class="tenant-kicker mb-4">{{ kicker }}</p>
        <h2 v-if="heading" class="tenant-display-md text-highlighted">{{ heading }}</h2>
        <p v-if="description" class="mt-4 text-lg leading-8 text-muted">{{ description }}</p>
      </div>
      <dl class="grid gap-x-8 gap-y-6 text-base leading-7 sm:grid-cols-2">
        <div v-for="(feature, index) in features" :key="index" class="relative pl-9">
          <dt class="inline font-semibold text-highlighted">
            <TenantFeatureIcon v-if="feature.icon" :name="feature.icon" class="absolute left-1 top-1 size-5 text-primary" />
            {{ feature.title }}
          </dt>
          {{ ' ' }}<dd class="inline text-muted">{{ feature.description }}</dd>
        </div>
      </dl>
      <div v-if="ctaLabel && ctaUrl" class="mt-12">
        <TenantButton :to="ctaUrl">{{ ctaLabel }}</TenantButton>
      </div>
    </div>
  </section>

  <!-- Cards, or Pictures: a large picture over each card's words -->
  <section
    v-else-if="features.length"
    class="isolate relative py-16"
    data-parity-section="features"
  >
    <TenantBlockBackground :block="block" />
    <div class="tenant-container">
      <div v-if="heading || kicker || description" class="mb-12 flex items-end justify-between gap-6">
        <div class="max-w-2xl">
          <p v-if="kicker" class="tenant-kicker mb-4">{{ kicker }}</p>
          <h2 v-if="heading" class="tenant-display-md text-highlighted">{{ heading }}</h2>
          <p v-if="description" class="mt-4 text-lg leading-8 text-muted">{{ description }}</p>
        </div>
        <!-- A plain site names the section's link beside its title, as a link rather than a button. -->
        <NuxtLink v-if="plain && ctaLabel && ctaUrl" :to="ctaUrl" class="shrink-0 text-sm font-semibold text-primary no-underline hover:underline">{{ ctaLabel }} <span aria-hidden="true">→</span></NuxtLink>
      </div>
      <div class="relative z-20 mt-4 grid gap-8 sm:grid-cols-2" :class="pictures ? 'lg:grid-cols-4' : 'lg:grid-cols-3'">
        <article
          v-for="(feature, index) in features"
          :key="index"
          class="relative h-full"
          :class="[plain ? '' : 'overflow-hidden rounded-2xl border border-default bg-elevated shadow-sm', pictures && feature.media[0]?.public_url ? (plain ? '' : 'pb-6') : (plain ? '' : 'p-8')]"
        >
          <img v-if="pictures && feature.media[0]?.public_url" :src="feature.media[0].public_url!" :alt="feature.title" width="800" height="800" loading="lazy" class="mb-5 aspect-square w-full object-cover" :class="{ 'rounded-lg': plain }">
          <div v-else-if="feature.media[0]?.public_url" class="mb-6 h-14">
            <img :src="feature.media[0].public_url!" :alt="feature.title" width="64" height="64" loading="lazy" class="h-full w-auto max-w-full rounded object-contain">
          </div>
          <TenantFeatureIcon v-else-if="feature.icon" :name="feature.icon" class="mb-6 size-8 text-primary" />
          <h3 class="tenant-display font-bold text-highlighted" :class="pictures && feature.media[0]?.public_url ? (plain ? 'text-sm' : 'px-6 text-base') : 'mt-4 text-xl'">
            <NuxtLink v-if="feature.url" :to="feature.url" class="after:absolute after:inset-0">{{ feature.title }}</NuxtLink>
            <template v-else>{{ feature.title }}</template>
          </h3>
          <TenantRichText v-if="feature.body" unstyled class="prose prose-sm mt-3 max-w-none text-sm text-default" :class="{ 'px-6': !plain && pictures && feature.media[0]?.public_url }" :content="feature.body" />
          <p v-else-if="feature.description" class="mt-1 text-sm leading-relaxed text-muted" :class="{ 'px-6': !plain && pictures && feature.media[0]?.public_url }">{{ feature.description }}</p>
        </article>
      </div>
      <div v-if="ctaLabel && ctaUrl && !(plain && (heading || kicker || description))" class="mt-12 flex justify-center">
        <TenantButton :to="ctaUrl">{{ ctaLabel }}</TenantButton>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { tenantFeatureIcon } from '~/shared/tenant-feature-icons'
import { pricingCalculatorColumns, pricingCalculatorConfig, pricingCalculatorRows, pricingCalculatorTable } from '~/utils/pricing-calculator'
import type { PublicTenantPage } from '~/server/utils/public-tenant-pages'
import type { TenantPageBlock, TenantPageMedia } from '~/utils/tenant-page-blocks'
import { blockText, blockRecords } from '~/utils/tenant-page-block-data'
import { isInternalRoute, siteHref } from '~/shared/site-link'

const props = defineProps<{ block: TenantPageBlock; page: PublicTenantPage }>()
const { locale, localePath } = useI18n()

const heading = computed(() => blockText(props.block.data.title))
const kicker = computed(() => blockText(props.block.data.eyebrow))
const description = computed(() => blockText(props.block.data.description))
const ctaLabel = computed(() => blockText(props.block.data.cta_label))
const { sections } = useOrganizationShellState()
const ctaUrl = computed(() => {
  const url = blockText(props.block.data.cta_url)
  if (isArticles.value && url === '/blog' && !sections.value?.blog) return ''
  return url && isInternalRoute(url) ? localePath(url) : siteHref(url)
})

const layout = computed(() => blockText(props.block.data.layout) || 'cards')
const pictures = computed(() => layout.value === 'pictures')
// The site's card style: outlined cards, or plain pictures and words with the section link beside its title.
const plain = useTenantOrganization().organization.recipe?.card_style === 'plain'
// A layout the owner chose draws as that layout, never as a pricing table or practice-area list.
const chosenLayout = computed(() => layout.value !== 'cards')
const isArticles = computed(() => blockText(props.block.data.source) === 'organization_posts' || props.page.recipe === 'blog')

const features = computed(() => blockRecords(props.block.data.items).map((item, index) => {
  const blockMedia = props.block.media?.filter(asset => asset.slot === `items.${index}.image`) ?? []
  const mediaRecords = blockMedia.length ? blockMedia : blockRecords(item.media)
  return {
    title: blockText(item.title),
    description: blockText(item.description),
    body: blockText(item.body),
    value: blockText(item.value),
    linkLabel: blockText(item.label),
    url: (() => { const url = blockText(item.url); return url && isInternalRoute(url) ? localePath(url) : siteHref(url) })(),
    icon: tenantFeatureIcon(blockText(item.icon)) ? blockText(item.icon) : '',
    media: mediaRecords.map(m => ({
      asset_id: blockText(m.asset_id) || '',
      slot: blockText(m.slot),
      public_url: blockText(m.public_url),
      thumbnail_url: blockText(m.thumbnail_url) || null,
      kind: (blockText(m.kind) || 'image') as TenantPageMedia['kind'],
      alt_text: blockText(m.alt_text) || null,
    })),
  }
}).filter(f => f.title || f.description))

const isPracticeArea = computed(() => !chosenLayout.value && !isPricing.value && !isArticles.value && features.value.length > 0 && features.value.every(f => f.icon))

// Pricing data structures
const plans = computed(() => blockRecords(props.block.data.items)
  .map(item => ({
    discount: blockText(item.title),
    price: blockText(item.value),
    description: blockText(item.description),
    // A plan's notes are its own lines, not its description again.
    features: blockText(item.body).split('\n').map(line => line.replace(/^\s*[-*]\s*/, '').trim()).filter(Boolean),
  }))
  .filter(plan => plan.price))
const calculator = computed(() => pricingCalculatorConfig(props.block.data.calculator))
const isPricing = computed(() => (!chosenLayout.value && plans.value.length > 0) || tableRows.value.length > 0 || props.page.recipe === 'pricing' || props.page.path === '/pricing')
const individualPlans = computed(() => {
  const direct = blockRecords(props.block.data.individual_plans)
  return direct.length ? direct : plans.value.slice(0, 4)
})
const businessPlans = computed(() => {
  const direct = blockRecords(props.block.data.business_plans)
  return direct.length ? direct : plans.value.slice(4)
})
const table = computed(() => pricingCalculatorTable(calculator.value))
const tableColumns = computed(() => pricingCalculatorColumns(locale.value))
const tableRows = computed(() => pricingCalculatorRows(calculator.value))

// Articles data
const posts = computed(() => blockRecords(props.block.data.items).map(item => {
  const firstMedia = blockRecords(item.media)[0]
  return {
    path: blockText(item.url) || blockText(item.path),
    title: blockText(item.title),
    excerpt: blockText(item.description) || blockText(item.summary) || null,
    cover: firstMedia ? {
      public_url: blockText(firstMedia.public_url) || null,
      thumbnail_url: blockText(firstMedia.thumbnail_url) || null,
      alt_text: blockText(firstMedia.alt_text) || null,
      kind: blockText(firstMedia.kind) || null,
    } : null,
  }
}))
</script>
