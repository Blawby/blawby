<template>
  <TenantPhoneBar v-if="phone" :phone="phone" />
  <header
    ref="headerRef"
    data-tenant-critical-header
    class="sticky top-0 z-50 border-b border-default bg-elevated/90 backdrop-blur-md"
    :class="{ 'tenant-band-dark': darkChrome }"
  >
    <div
      data-tenant-critical-header-inner
      class="tenant-container flex min-h-16 items-center justify-between gap-4 py-2 lg:grid lg:grid-cols-[minmax(max-content,1fr)_minmax(0,auto)_minmax(max-content,1fr)]"
    >
      <NuxtLink :to="localePath('/')" class="block min-w-0 no-underline leading-none" :aria-label="`${brandName} home`">
        <SiteLogo :alt="brandName" size="lg" loading="eager">
          <span class="tenant-display block truncate text-lg text-highlighted sm:text-xl">{{ brandName }}</span>
        </SiteLogo>
      </NuxtLink>

      <nav data-tenant-critical-nav class="hidden min-w-0 items-center justify-center-safe gap-1 whitespace-nowrap font-semibold tenant-nav-casing lg:flex" :class="{ 'overflow-x-auto': !hasGroups }" :aria-label="navAriaLabel">
        <template v-for="item in navigation.header" :key="item.label">
          <div v-if="isNavigationGroup(item)" class="group relative">
            <button type="button" class="flex items-center gap-1 rounded-full px-3 py-2 text-sm font-semibold tenant-nav-casing text-muted transition hover:bg-muted hover:text-default focus-visible:bg-muted" aria-haspopup="true">
              {{ item.label }}
              <UIcon name="i-lucide-chevron-down" class="size-3.5 transition-transform group-hover:rotate-180 group-focus-within:rotate-180" aria-hidden="true" />
            </button>
            <!-- Always in the HTML, so every link is crawlable; shown on hover or keyboard focus. -->
            <div class="invisible absolute left-1/2 top-full z-50 -translate-x-1/2 pt-2 opacity-0 transition group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100">
              <div class="flex min-w-56 flex-col gap-0.5 rounded-2xl border border-default bg-elevated p-2 normal-case shadow-xl">
                <NuxtLink v-for="link in item.children" :key="link.href" v-bind="linkAttributes(link)" class="rounded-xl px-3 py-2 text-sm font-medium text-muted no-underline transition hover:bg-muted hover:text-default">
                  {{ link.label }}
                </NuxtLink>
              </div>
            </div>
          </div>
          <NuxtLink
            v-else
            v-bind="linkAttributes(item)"
            class="max-w-48 truncate rounded-full px-3 py-2 text-sm text-muted no-underline transition hover:bg-muted hover:text-default"
            :title="item.label"
          >
            {{ item.label }}
          </NuxtLink>
        </template>
      </nav>

      <div class="flex items-center justify-end gap-2">
        <TenantButton
          v-if="action"
          :to="action.external ? action.href : localePath(action.href)"
          :data-public-consultation="action.consultation ? action.href : undefined"
          :data-public-nav-action="action.consultation ? undefined : ''"
          size="sm"
        >
          {{ action.label }}
        </TenantButton>
        <NuxtLink
          v-if="cart.count.value"
          :to="localePath('/cart')"
          :aria-label="`${t('shop.cart')} (${cart.count.value})`"
          class="relative inline-flex size-10 shrink-0 items-center justify-center rounded-full text-default no-underline hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
        >
          <UIcon name="i-lucide-shopping-cart" class="size-5" aria-hidden="true" />
          <span aria-hidden="true" class="absolute right-0 top-0 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--site-action)] px-1 text-[10px] font-semibold leading-none tabular-nums text-[var(--site-on-action)]">{{ cart.count.value }}</span>
        </NuxtLink>

        <details ref="mobileNavDetails" class="group relative lg:hidden">
          <summary
            class="inline-flex size-8 list-none items-center justify-center rounded-full text-muted transition hover:bg-muted hover:text-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary [&::-webkit-details-marker]:hidden"
            :aria-label="t('site.header.toggle_navigation')"
          >
            <svg class="size-4 overflow-visible stroke-current" viewBox="0 0 14 14" fill="none" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <path class="origin-center transition group-open:scale-90 group-open:opacity-0" d="M0 1H14M0 7H14M0 13H14" />
              <path class="origin-center scale-90 opacity-0 transition group-open:scale-100 group-open:opacity-100" d="M2 2L12 12M12 2L2 12" />
            </svg>
          </summary>
          <div class="absolute right-0 top-full mt-3 max-h-[calc(100vh-5rem)] w-[min(20rem,calc(100vw-2rem))] overflow-y-auto rounded-2xl border border-default bg-elevated p-4 text-base normal-case text-default shadow-xl ring-1 ring-default">
            <PlatformCommandSearchTrigger
              v-if="articleNav?.search"
              :surface="articleNav.search.surface"
              :variant="articleNav.search.variant"
              :label="articleSearchLabel"
              :aria-label="articleSearchLabel"
              class="mb-3 text-sm"
              @click="closeMobileNav"
            />
            <ArticleSidebar v-if="articleNav" :nav="articleNav" class="mb-3 border-b border-default pb-3" @navigate="closeMobileNav" />
            <nav class="grid gap-1" :aria-label="t('site.header.mobile_nav_aria')">
              <template v-for="item in navigation.header" :key="item.label">
                <details v-if="isNavigationGroup(item)" class="group/sub">
                  <summary class="flex list-none items-center justify-between rounded-full px-4 py-2.5 text-sm font-semibold text-default hover:bg-muted [&::-webkit-details-marker]:hidden">
                    {{ item.label }}
                    <UIcon name="i-lucide-chevron-down" class="size-4 transition-transform group-open/sub:rotate-180" aria-hidden="true" />
                  </summary>
                  <div class="grid gap-1 pb-1 pl-4">
                    <NuxtLink v-for="link in item.children" :key="link.href" v-bind="linkAttributes(link)" class="rounded-full px-4 py-2 text-sm text-muted hover:bg-muted hover:text-default" @click="closeMobileNav">
                      {{ link.label }}
                    </NuxtLink>
                  </div>
                </details>
                <NuxtLink v-else v-bind="linkAttributes(item)" class="rounded-full px-4 py-2.5 text-sm font-semibold text-default hover:bg-muted" @click="closeMobileNav">
                  {{ item.label }}
                </NuxtLink>
              </template>
            </nav>
          </div>
        </details>
      </div>
    </div>
  </header>
</template>

<script setup lang="ts">
import { defineAsyncComponent, shallowRef } from 'vue'
import { articleNavKey } from '~/composables/useArticleNav'
import { isNavigationGroup, type NavigationLink, type SiteNavigation } from '~/utils/site-navigation'

const ArticleSidebar = defineAsyncComponent(() => import('~/components/blog/ArticleSidebar.vue'))
const PlatformCommandSearchTrigger = defineAsyncComponent(() => import('~/components/platform/search/PlatformCommandSearchTrigger.vue'))

const props = withDefaults(defineProps<{
  organization: ApiRecord | null
  locations?: ApiRecord[]
  navigation: SiteNavigation
}>(), {
  locations: () => [],
})

const { localePath, t } = useI18n()
const navAriaLabel = computed(() => t('site.header.nav_aria'))
// The buyer's cart on this business's site, shown once it holds something. The site's organization, not the shell's display copy (which carries no id).
const site = useTenantOrganization().organization
const cart = useCart(site.id)
// The site may wear its palette's dark colors on its header and footer.
const darkChrome = site.recipe?.chrome_tone === 'dark'

const brandName = computed(() => (props.organization?.name as string)?.trim() || '')
const phone = computed(() => {
  const org = props.organization
  const orgConfig = org && typeof org.config === 'object' && org.config !== null ? (org.config as Record<string, unknown>) : null
  const candidates = [org?.phone, orgConfig?.phone, props.locations?.[0]?.phone]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim()
    }
  }
  return null
})

// Header height CSS variable sync
const headerRef = shallowRef<Element | null>(null)
let headerResizeObserver: ResizeObserver | null = null

function syncHeaderHeight() {
  if (!headerRef.value) return
  const h = `${headerRef.value.getBoundingClientRect().height}px`
  document.documentElement.style.setProperty('--tenant-header-height', h)
}

onMounted(() => {
  syncHeaderHeight()
  headerResizeObserver = new ResizeObserver(syncHeaderHeight)
  if (headerRef.value) headerResizeObserver.observe(headerRef.value)
  window.addEventListener('resize', syncHeaderHeight)
})

onUnmounted(() => {
  headerResizeObserver?.disconnect()
  window.removeEventListener('resize', syncHeaderHeight)
})

// A link on this site follows the visitor's language; an outside one opens beside it.
function linkAttributes(link: NavigationLink) {
  return link.external
    ? { to: link.href, external: true, target: '_blank', rel: 'noopener', 'data-public-nav-outbound': '' }
    : { to: localePath(link.href) }
}

const hasGroups = computed(() => props.navigation.header.some(isNavigationGroup))
const action = computed(() => props.navigation.header_action)

const articleNav = inject(articleNavKey, null)
const articleSearchLabel = computed(() => articleNav ? t('site.search.dialog_title', { surface: articleNav.value.indexLabel }) : '')
const mobileNavDetails = ref<HTMLDetailsElement | null>(null)
function closeMobileNav() {
  if (mobileNavDetails.value) mobileNavDetails.value.open = false
}
</script>
