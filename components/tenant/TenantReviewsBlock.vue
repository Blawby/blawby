<template>
  <section
    v-if="allReviews.length || embedded"
    :class="embedded ? 'pb-4' : 'tenant-container py-20'"
    data-parity-section="reviews"
  >
    <div>
      <div :class="embedded ? 'mb-4' : 'mb-12 max-w-2xl'">
        <p v-if="kicker" class="tenant-kicker mb-4">{{ kicker }}</p>
        <h2 :class="embedded ? 'text-lg font-semibold text-highlighted group-data-[enhanced=true]/block-tabs:sr-only' : 'tenant-display-md text-highlighted'">
          {{ splitTitle.before }}<span v-if="splitTitle.accent" class="text-[var(--tenant-accent-strong)]">{{ splitTitle.accent }}</span>{{ splitTitle.after }}
        </h2>
        <p v-if="description" :class="embedded ? 'text-sm text-muted' : 'mt-4 text-lg text-muted'">{{ description }}</p>
      </div>

      <!-- Location filter chips if multiple locations -->
      <div v-if="locations.length > 1 && allReviews.length" class="mb-8 flex flex-wrap gap-2">
        <NuxtLink
          v-for="location in locations"
          :key="location.id"
          :to="localePath(`/locations/${location.slug}/reviews`)"
          class="rounded-full border border-default bg-elevated px-4 py-2 text-xs font-medium uppercase tracking-widest text-muted no-underline transition hover:border-muted hover:text-default"
        >
          {{ location.title }}
        </NuxtLink>
      </div>

      <div v-if="allReviews.length" :class="embedded ? 'grid gap-4' : 'grid gap-6 sm:grid-cols-2 lg:grid-cols-3'">
        <TenantReviewCard
          v-for="review in allReviews"
          :key="review.id"
          :review="review"
          :location-title="locations.length > 1 ? (review.location_title || null) : null"
        />
      </div>
      <p v-else class="text-sm text-muted">{{ $t('site.reviews.empty_title') }}</p>
    </div>
  </section>
</template>

<script setup lang="ts">
import type { PublicTenantPage } from '~/server/utils/public-tenant-pages'
import type { TenantPageBlock } from '~/utils/tenant-page-blocks'
import { blockText, blockRecords, splitAccent } from '~/utils/tenant-page-block-data'
import { getVerticalCopy } from '~/utils/vertical-copy'

const props = defineProps<{ block: TenantPageBlock; page: PublicTenantPage; embedded?: boolean }>()
const { localePath, locale } = useI18n()
const { organization } = useTenantOrganization()
const { locations } = useOrganizationShellState()

const heading = computed(() => blockText(props.block.data.title))
const kicker = computed(() => blockText(props.block.data.kicker))
const description = computed(() => blockText(props.block.data.description))
// A block without its own heading reads its vertical's: what guests, or a practice's clients, say.
const homeCopy = computed(() => getVerticalCopy(organization.vertical, locale.value))
const splitTitle = computed(() => splitAccent(heading.value || homeCopy.value.whatGuestsSayLabel, blockText(props.block.data.accent)))

// The block shows the reviews written into it.
const allReviews = computed(() => blockRecords(props.block.data.items).map(item => {
  const mediaRecords = blockRecords(item.media)
  const rawRating = item.rating !== undefined && item.rating !== null && item.rating !== '' ? Number(item.rating) : null
  const rating = rawRating !== null && !Number.isNaN(rawRating) && rawRating > 0 ? rawRating : null
  const explicitAuthor = blockText(item.author_name)
  const authorName = explicitAuthor || blockText(item.title)
  const explicitTitle = blockText(item.review_title) || (explicitAuthor ? blockText(item.title) : null)
  return {
    id: blockText(item.id) || authorName,
    author_name: authorName,
    content: blockText(item.content) || blockText(item.description) || blockText(item.body),
    rating,
    title: explicitTitle || null,
    location_title: blockText(item.location_title) || null,
    media: mediaRecords.map(m => ({
      slot: blockText(m.slot),
      public_url: blockText(m.public_url) || null,
    })),
  }
}).filter(r => r.author_name || r.content))
</script>
