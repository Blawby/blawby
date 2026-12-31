<template>
  <!-- Home or page with a background image: full-bleed picture under the site's own words -->
  <section
    v-if="isHome || backgroundSrc"
    data-tenant-critical-hero
    :data-has-background="backgroundSrc ? 'true' : undefined"
    class="relative isolate flex min-h-160 items-center overflow-hidden bg-zinc-900"
    data-parity-section="hero"
  >
    <div data-tenant-critical-hero-media class="absolute inset-0 opacity-50">
      <MediaPreview
        v-if="background?.kind === 'video'"
        :item="{ url: background.public_url!, kind: 'video', poster: background.thumbnail_url || undefined }"
        :show-play-indicator="false"
        aria-hidden="true"
      />
      <img
        v-else-if="backgroundSrc"
        :src="backgroundSrc"
        :srcset="backgroundSrcset ?? undefined"
        sizes="100vw"
        alt=""
        aria-hidden="true"
        width="1920"
        height="1080"
        fetchpriority="high"
        loading="eager"
        decoding="async"
        class="absolute inset-0 size-full object-cover object-center"
      >
      <div
        v-else
        aria-hidden="true"
        class="absolute inset-0 flex items-center justify-center bg-[linear-gradient(135deg,var(--ui-primary)_0%,color-mix(in_srgb,var(--ui-primary)_60%,black)_100%)]"
      >
        <TenantIcon name="sparkles" class="size-24 text-white/25" />
      </div>
    </div>
    <div data-tenant-critical-hero-overlay class="absolute inset-0" style="background: linear-gradient(to top, rgba(0,0,0,0.72) 0%, rgba(0,0,0,0.2) 50%, rgba(0,0,0,0.3) 100%)" />

    <div data-tenant-critical-hero-content class="tenant-container relative z-10 w-full py-36" :class="centered ? 'text-center' : 'text-left'">
      <p v-if="eyebrow" data-field="hero.eyebrow" class="tenant-eyebrow mb-6 text-white/70">
        {{ eyebrow }}
      </p>
      <TenantHeroStars v-if="stars" :class="{ 'justify-center': centered }" />
      <h1 data-field="hero.title" :class="[longTitle ? 'tenant-display-md' : 'tenant-display-lg', { 'mx-auto': centered }]" class="max-w-4xl whitespace-pre-line text-white">
        {{ splitTitle.before }}<span v-if="splitTitle.accent" class="text-[var(--tenant-accent)]">{{ splitTitle.accent }}</span>{{ splitTitle.after }}
      </h1>
      <p v-if="description" class="mt-6 max-w-2xl text-lg text-white" :class="{ 'mx-auto': centered }">
        {{ description }}
      </p>
      <div v-if="actions.length" class="mt-10 flex flex-wrap gap-4" :class="{ 'justify-center': centered }">
        <TenantButton v-if="actions[0]" :to="actions[0].url" size="lg" @click="trackAction(actions[0].url)">
          {{ actions[0].label }}
        </TenantButton>
        <TenantButton v-if="actions[1]" :to="actions[1].url" variant="outline" size="lg" class="border-white/50 text-white hover:bg-white/10" @click="trackAction(actions[1].url)">
          {{ actions[1].label }}
        </TenantButton>
      </div>
    </div>
  </section>

  <!-- Every other page opens on the site's action color; a divider closing the hero section cuts the shield from the band beneath -->
  <template v-else>
    <!-- It takes the brand's own action color in both color modes (dark mode lightens
         that color for text, not for a fill), and its button the accent, which stands out on it. -->
    <section class="relative overflow-hidden bg-[var(--site-action-light)] text-[var(--site-on-action-light)] [--site-button-bg:var(--site-accent-light)] [--site-button-text:var(--site-on-accent-light)]" data-parity-section="page-hero">
      <div class="tenant-container relative pb-16 pt-20 sm:pb-24 sm:pt-28">
        <div class="mx-auto max-w-4xl text-center">
          <p v-if="eyebrow" class="mb-4 text-sm font-semibold uppercase tracking-wide text-[var(--tenant-accent)]">
            {{ eyebrow }}
          </p>
          <TenantHeroStars v-if="stars" class="justify-center" />
          <h1 v-if="title" class="tenant-display-md">
            {{ splitTitle.before }}<span v-if="splitTitle.accent" class="text-[var(--tenant-accent)]">{{ splitTitle.accent }}</span>{{ splitTitle.after }}
          </h1>
          <TenantRichText
            v-for="(part, index) in descriptionParts"
            :key="index"
            :content="part"
            unstyled
            class="mx-auto mt-6 max-w-2xl text-lg leading-8 opacity-90"
          />
          <div v-if="bandActions.length" class="mt-10 flex flex-wrap justify-center gap-4">
            <TenantButton v-for="(action, index) in bandActions" :key="action.url" :to="action.url" size="lg" :variant="index > 0 ? 'outline' : undefined" :class="index > 0 ? '[--tenant-primary:var(--site-on-action-light)] [--site-button-ring:var(--site-on-action-light)]' : undefined" @click="trackAction(action.url)">
              {{ action.label }}
            </TenantButton>
          </div>
        </div>
      </div>
    </section>
    <!-- A legal practice's consultations, listed under its schedule page's hero -->
    <OnlineConsultationBooking v-if="isSchedule && nativeSchedule" />
  </template>
</template>

<script setup lang="ts">
import type { PublicTenantPage } from '~/server/utils/public-tenant-pages'
import type { TenantPageBlock } from '~/utils/tenant-page-blocks'
import { blockText, blockMedia, splitAccent } from '~/utils/tenant-page-block-data'
import { isInternalRoute, siteHref } from '~/shared/site-link'
import { cfImageSrcset } from '~/utils/cf-image'
import OnlineConsultationBooking from '~/components/booking/OnlineConsultationBooking.vue'
import MediaPreview from '~/components/MediaPreview.vue'

const props = defineProps<{ block: TenantPageBlock; page: PublicTenantPage }>()
const route = useRoute()
const { localePath, t } = useI18n()
const { consultation, can_schedule } = useOrganizationShellState()

const isHome = computed(() => props.page.path === '/' || route.path === '/')
const isSchedule = computed(() => props.page.recipe === 'schedule')

const title = computed(() => blockText(props.block?.data?.title) || props.page.title || '')
const subtitle = computed(() => blockText(props.block?.data?.subtitle))
const eyebrow = computed(() => blockText(props.block?.data?.eyebrow))
// A hero's subtitle is the words beneath its title; a page hero without one reads the page summary.
const description = computed(() => blockText(props.block?.data?.description) || subtitle.value || (isHome.value ? '' : props.page.summary ?? ''))
const descriptionParts = computed(() => description.value.split(/\n\s*\n/).map(part => part.trim()).filter(Boolean))
const splitTitle = computed(() => splitAccent(title.value, blockText(props.block?.data?.accent)))
// A home headline past a short line is set a size down, so it and its action fit the first screen.
const longTitle = computed(() => title.value.length > 48)

function destination(url: string): string {
  return url && isInternalRoute(url) ? localePath(url) : siteHref(url)
}
const primary = computed(() => ({ label: blockText(props.block?.data?.cta_label), url: destination(blockText(props.block?.data?.cta_url)) }))
const secondary = computed(() => ({ label: blockText(props.block?.data?.secondary_label), url: destination(blockText(props.block?.data?.secondary_url)) }))
const actions = computed(() => [primary.value, secondary.value].filter(action => action.label && action.url))

// An action that books a consultation records its click: to the schedule page, or out to the practice's own scheduler.
const { trackConsultationClick } = useOrganizationConversionTracking()
function trackAction(url: string) {
  const settings = consultation.value
  if (!settings || (url !== localePath(settings.schedule_path) && url !== settings.external_url)) return
  trackConsultationClick(isSchedule.value ? 'schedule_hero' : 'hero', props.page.path, url, props.page.page_id)
}

const centered = computed(() => props.block?.data.align === 'center')
const mediaList = computed(() => blockMedia(props.block, 'media'))
const background = computed(() => mediaList.value[0] ?? null)
const backgroundSrc = computed(() => background.value?.public_url || null)
const backgroundSrcset = computed(() => backgroundSrc.value ? cfImageSrcset(backgroundSrc.value) : null)

const stars = computed(() => props.block?.data.stars === 'visible')

// A page shows both its buttons. The schedule page lists the consultations natively,
// sends visitors to the practice's external scheduler, or — with nothing bookable — to contact.
const nativeSchedule = computed(() => Boolean(can_schedule.value && consultation.value?.mode === 'native'))
const bandActions = computed(() => {
  if (!isSchedule.value || !consultation.value) return actions.value
  if (nativeSchedule.value) return []
  if (can_schedule.value && consultation.value.mode === 'external_url' && consultation.value.external_url) {
    return [{ label: primary.value.label || consultation.value.cta_label || t('site_pages.schedule'), url: consultation.value.external_url }]
  }
  return [{ label: t('site_pages.contact'), url: localePath('/contact') }]
})
</script>
