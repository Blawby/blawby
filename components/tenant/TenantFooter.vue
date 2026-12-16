<template>
  <footer class="border-t border-default bg-elevated text-default" :class="{ 'tenant-band-dark': darkChrome }" aria-labelledby="tenant-footer-heading">
    <h2 id="tenant-footer-heading" class="sr-only">{{ t('site.footer.label') }}</h2>
    <div class="tenant-container pb-8 pt-12 sm:pt-16 lg:pt-20">
      <div class="grid gap-10 border-b border-default pb-10 sm:pb-14 lg:gap-16" :class="{ 'lg:grid-cols-[1fr_1.4fr]': error || (showAddresses && venueLocations.length) }">
        <div class="space-y-6">
          <NuxtLink :to="localePath('/')" class="inline-flex no-underline" :aria-label="`${brandName} home`">
            <SiteLogo :alt="brandName" size="md" loading="lazy">
              <span class="tenant-display text-2xl text-highlighted">{{ brandName }}</span>
            </SiteLogo>
          </NuxtLink>
          <TenantRichText v-if="description" :content="description" class="tenant-footer-copy max-w-md text-sm leading-6 text-muted" />
          <ul v-if="documents.length" class="flex flex-wrap gap-x-4 gap-y-2 text-sm" role="list">
            <li v-for="document in documents" :key="document.asset_id">
              <a :href="document.public_url!" class="text-muted transition hover:text-highlighted" target="_blank" rel="noopener">
                {{ document.alt_text || document.file_name || t('site.footer.document') }}
              </a>
            </li>
          </ul>
        </div>

        <div
          v-if="error"
          class="rounded-xl border border-default bg-default p-6 text-sm text-muted"
          role="status"
          aria-live="polite"
        >
          {{ t('site.footer.locations_error') }}
        </div>
        <div v-else-if="showAddresses && venueLocations.length" class="grid gap-8 sm:grid-cols-2" :class="{ 'xl:grid-cols-3': venueLocations.length > 2 }">
          <div v-for="loc in formattedLocations" :key="loc.id">
            <div class="tenant-display text-xl font-normal leading-none text-highlighted">{{ loc.title }}</div>
            <div class="mt-2 text-sm leading-relaxed text-muted">{{ formatLocAddress(loc) }}</div>
            <div v-if="loc.phone" class="mt-1 text-sm text-muted">{{ formatPhone(loc.phone) }}</div>
            <div v-if="loc.hoursToday" class="mt-2 text-xs text-highlighted/40">{{ loc.hoursToday }}</div>
            <NuxtLink
              :to="localePath(locationLink(loc))"
              class="mt-3 inline-block border-b border-current pb-0.5 text-xs uppercase tracking-widest text-highlighted transition hover:opacity-70"
            >
              {{ t('site.footer.visit_page') }}
            </NuxtLink>
          </div>
        </div>
      </div>

      <div class="grid grid-cols-2 gap-x-6 gap-y-10 border-b border-default py-10 sm:py-12 md:grid-cols-4">
        <div v-for="column in columns" :key="column.title">
          <h3 class="tenant-eyebrow mb-5 text-dimmed">{{ column.title }}</h3>
          <ul class="space-y-3 text-sm" role="list">
            <li v-for="link in column.links" :key="link.href">
              <NuxtLink
                v-if="link.external"
                :to="link.href"
                external
                target="_blank"
                rel="noopener"
                data-public-nav-outbound
                class="text-muted no-underline transition hover:text-highlighted"
              >{{ link.label }} <span aria-hidden="true">↗</span></NuxtLink>
              <NuxtLink v-else :to="localePath(link.href)" class="text-muted no-underline transition hover:text-highlighted">{{ link.label }}</NuxtLink>
            </li>
          </ul>
        </div>
      </div>

      <SiteFooterBar :name="compliance?.entity_name || brandName" color-mode class="pt-6 text-muted" />
    </div>
  </footer>
</template>

<script setup lang="ts">
import { siteHref } from '~/shared/site-link'
import { formatPhone } from '~/utils/phone'
import type { PublicPageLink, PublicCompliance } from '~/types/public-site'
import { publicLocationPath } from '~/utils/product-presentation'
import type { FooterColumn, SiteNavigation } from '~/utils/site-navigation'
import { getActiveSpecialClosure } from '~/utils/formatters'
import { getTodayHoursLabel, type OpeningHours, type SpecialHours } from '~/shared/reservation-hours'
import { formatPostalAddress, type PostalAddress } from '~/utils/postal-address'
import { hasPublicLocationPages, isLegalPractice } from '~/utils/site-routing'

const props = withDefaults(defineProps<{
  organization: ApiRecord | null
  locations?: ApiRecord[]
  error?: unknown
  compliance?: PublicCompliance | null
  pageLinks?: PublicPageLink[]
  navigation: SiteNavigation
}>(), {
  locations: () => [],
  compliance: null,
  pageLinks: () => [],
})

const { locale, localePath, t } = useI18n()
// The site may wear its palette's dark colors on its header and footer.
const darkChrome = useTenantOrganization().organization.recipe?.chrome_tone === 'dark'

const brandName = computed(() => (props.organization?.name as string)?.trim() || props.compliance?.entity_name || '')
const description = computed(() => props.compliance?.footer_disclaimer || (props.organization?.brand_description as string) || (props.organization?.tagline as string) || '')
const documents = computed(() => props.compliance?.media.filter(item => item.slot === 'document' && siteHref(item.public_url ?? '')) ?? [])

const legalPractice = computed(() => isLegalPractice(props.organization?.vertical as string | undefined))
const isLodging = computed(() => props.organization?.vertical === 'lodging')
// A legal practice shows its office addresses only when it chose to; stay locations are private homes; other venues show them.
const showAddresses = computed(() => !isLodging.value && (!legalPractice.value || props.compliance?.address_visibility === 'visible'))

// The site's columns, then its legal pages, which every site's footer carries whatever the owner chose.
const legalLinks = computed(() => {
  const byPath = new Map(props.pageLinks.map(item => [item.path, item]))
  return ['/third-party-notices', '/policies/privacy', '/policies/terms', '/policies/acceptable-use']
    .flatMap(path => byPath.get(path) ? [{ label: byPath.get(path)!.title, href: path, external: false }] : [])
})
const columns = computed<FooterColumn[]>(() => [
  ...props.navigation.footer_columns,
  ...(legalLinks.value.length ? [{ title: t('site.footer.legal'), links: legalLinks.value }] : []),
])

const venueLocations = computed(() => hasPublicLocationPages(props.organization?.vertical as string | undefined) ? props.locations : [])

const formattedLocations = computed(() =>
  venueLocations.value.map((loc: ApiRecord) => {
    const closure = getActiveSpecialClosure((loc.special_hours as SpecialHours) ?? null, loc.timezone as string | undefined)
    return {
      ...loc,
      hoursToday: closure
        ? t('site.footer.temporarily_closed')
        : getTodayHoursLabel((loc.opening_hours as OpeningHours) ?? null, t('site.location.closed'), loc.timezone as string | undefined, new Date(), (loc.special_hours as SpecialHours) ?? null, locale.value),
    }
  })
)

function formatLocAddress(loc: ApiRecord): string {
  return formatPostalAddress((loc.address as PostalAddress) ?? null)
}

// A legal practice's offices are on its contact page; a venue's on their own pages.
function locationLink(loc: ApiRecord): string {
  return legalPractice.value ? '/contact' : publicLocationPath(loc as { slug: string })
}
</script>
