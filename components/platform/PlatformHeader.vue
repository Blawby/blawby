<template>
  <header class="sticky top-0 z-50 bg-default/85 backdrop-blur-md border-b border-default" :class="{ 'overflow-x-clip': section === 'platform', 'kc-platform-home-header': section === 'platform' && route.path === localePath('/') }">
    <div ref="headerRow" class="mx-auto flex h-16 items-center justify-between gap-6 px-6" :class="containerClass">

      <!-- Wordmark. Docs and blog carry their own contextual word; there is no
           leading dot before it. -->
      <NuxtLink ref="wordmark" :to="localePath(section === 'docs' ? '/docs' : section === 'blog' ? '/blog' : '/')" class="group flex shrink-0 items-center gap-2.5 no-underline">
        <img src="/platform/blawby.svg" alt="" width="34" height="34" class="size-8.5 rounded-lg transition-transform duration-200 group-hover:rotate-12" />
        <span class="kc-wordmark text-[19px] leading-none"> {{ $t('cms.blawby') }}<span v-if="sectionSuffix" class="kc-wordmark__suffix">{{ sectionSuffix }}</span>
        </span>
      </NuxtLink>

      <!-- Desktop nav pill. Collapsed, and as the server draws it before its width is measured, it stays laid out, unseen, so
           a row too long for the header is never drawn clipped and its width says when it fits. -->
      <nav
        v-if="section === 'platform'"
        ref="desktopNav"
        :aria-label="$t('cms.main')"
        class="hidden w-max shrink-0 items-center gap-0.5 rounded-full border border-muted bg-elevated/50 p-1 nav:flex"
        :class="{ 'kc-nav-collapsed': collapsed || !measured }"
      >
        <template v-for="item in navigation.header" :key="item.label">
          <div v-if="isNavigationGroup(item)" class="group relative">
            <button
              type="button"
              class="flex cursor-pointer items-center gap-1.5 rounded-full py-2 pl-4 pr-3.5 text-[15px] font-medium text-muted transition-colors hover:text-default"
              :class="item.children.some(link => isActiveRoute(link.href)) ? 'bg-elevated text-default shadow-xs' : ''"
              aria-haspopup="true"
            >
              <span>{{ item.label }}</span>
              <PlatformIcon name="chevron-down" class="size-3.5 transition-transform duration-200 group-hover:rotate-180 group-focus-within:rotate-180" />
            </button>
            <div class="invisible absolute left-1/2 top-full z-50 -translate-x-1/2 pt-3 opacity-0 transition-all duration-150 group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100">
              <div class="flex min-w-59 flex-col gap-0.5 rounded-[14px] border border-default bg-elevated p-2 shadow-lg">
                <NuxtLink
                  v-for="link in item.children"
                  :key="link.href"
                  v-bind="linkAttributes(link)"
                  class="whitespace-nowrap rounded-lg px-3 py-2.25 text-[15px] font-medium text-muted no-underline transition-colors hover:bg-muted hover:text-default"
                  :class="isActiveRoute(link.href) ? 'bg-muted text-default' : ''"
                >
                  {{ link.label }}
                </NuxtLink>
              </div>
            </div>
          </div>
          <NuxtLink
            v-else
            v-bind="linkAttributes(item)"
            class="rounded-full px-4 py-2 text-[15px] font-medium text-muted no-underline transition-colors hover:text-default"
            :class="isActiveRoute(item.href) ? 'bg-elevated text-default shadow-xs' : ''"
          >
            {{ item.label }}
          </NuxtLink>
        </template>
      </nav>

      <PlatformCommandSearchTrigger
        v-if="section !== 'platform' && !documentOnly"
        :surface="searchSurface"
        :label="searchLabel"
        :aria-label="searchLabel"
        class="hidden max-w-96 nav:flex"
      />

      <!-- Account actions + the one shared hamburger -->
      <div class="flex shrink-0 items-center gap-2.5">
        <PlatformCommandSearchTrigger
          v-if="section !== 'platform' && !documentOnly"
          :surface="searchSurface"
          :aria-label="searchLabel"
          compact
          class="size-11 border-0 nav:hidden"
        />
        <PlatformAccountCta ref="account" account :hide-signed-out-on-mobile="section !== 'platform'" />
        <button
          ref="toggleButton"
          type="button"
          class="grid size-11 shrink-0 place-items-center rounded-lg border border-default text-default transition-colors hover:bg-muted"
          :class="section === 'platform' && !collapsed ? 'nav:hidden' : ''"
          :aria-label="documentOnly ? $t('cms.site') : mobileOpen ? $t('cms.close_menu') : $t('cms.open_menu')"
          :aria-expanded="documentOnly ? undefined : mobileOpen"
          :popovertarget="documentOnly ? 'platform-mobile-nav' : undefined"
          aria-controls="platform-mobile-nav"
          @click="mobileOpen = !mobileOpen"
        >
          <PlatformIcon :name="mobileOpen ? 'x' : 'menu'" class="size-4.75" />
        </button>
      </div>
    </div>

    <!-- Collapsed navigation. One implementation for marketing, docs and blog. -->
    <div
      v-if="documentOnly || mobileOpen"
      id="platform-mobile-nav"
      :popover="documentOnly ? 'auto' : undefined"
      class="max-h-[calc(100vh-4rem)] overflow-y-auto border-t border-default bg-default py-4.5"
      :class="[section === 'platform' && !collapsed ? 'nav:hidden' : '', documentOnly ? 'fixed inset-x-0 top-16 bottom-auto m-0 w-full max-w-none border-x-0 border-b-0' : '']"
    >
      <nav :aria-label="$t('cms.site')" class="mx-auto px-6" :class="containerClass">
        <PlatformCommandSearchTrigger
          v-if="!documentOnly"
          :surface="searchSurface"
          :label="searchLabel"
          :aria-label="searchLabel"
          class="mb-4 rounded-lg"
          @click="close"
        />

        <!-- On a blog or docs page, the collection's articles come first: this menu is the page's one navigation. -->
        <ArticleSidebar v-if="articleNav" :nav="articleNav" class="mb-4 border-b border-default pb-4 nav:hidden" @navigate="close" />

        <div class="flex flex-col gap-0.5">
          <template v-for="item in navigation.header" :key="item.label">
            <details v-if="isNavigationGroup(item)" class="group/dis">
              <summary class="flex cursor-pointer list-none items-center gap-2.5 rounded-lg px-3 py-2.75 text-[15px] font-medium text-muted transition-colors hover:bg-muted hover:text-default [&::-webkit-details-marker]:hidden">
                {{ item.label }}
                <PlatformIcon name="chevron-down" class="ml-auto size-4 transition-transform duration-200 group-open/dis:rotate-180" />
              </summary>
              <div class="my-1 ml-3 flex flex-col gap-0.5 border-l border-default pl-3">
                <NuxtLink
                  v-for="link in item.children"
                  :key="link.href"
                  v-bind="linkAttributes(link)"
                  class="rounded-lg px-3 py-2.25 text-[14px] text-dimmed no-underline transition-colors hover:bg-muted hover:text-default"
                  @click="close"
                >
                  {{ link.label }}
                </NuxtLink>
              </div>
            </details>
            <NuxtLink
              v-else
              v-bind="linkAttributes(item)"
              class="rounded-lg px-3 py-2.75 text-[15px] font-medium text-muted no-underline transition-colors hover:bg-muted hover:text-default"
              :class="isActiveRoute(item.href) ? 'bg-elevated text-default' : ''"
              @click="close"
            >
              {{ item.label }}
            </NuxtLink>
          </template>
        </div>

        <!-- The footer's other links, so the collapsed menu reaches every page the site names. -->
        <div class="mt-4.5 flex flex-col gap-0.5 border-t border-default pt-3.5">
          <p class="mb-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-dimmed">{{ $t('cms.more') }}</p>
          <NuxtLink
            v-for="link in moreLinks"
            :key="link.href"
            v-bind="linkAttributes(link)"
            class="rounded-lg px-3 py-2.75 text-[15px] font-medium text-muted no-underline transition-colors hover:bg-muted hover:text-default"
            :class="isActiveRoute(link.href) ? 'bg-elevated text-default' : ''"
            @click="close"
          >
            {{ link.label }}
          </NuxtLink>
          <!-- At 620px and below the header bar gives up its `Sign in` text
               link, so the collapsed navigation carries the only remaining
               route to it. -->
          <NuxtLink
            v-if="!user"
            to="/login"
            class="rounded-lg px-3 py-2.75 text-[15px] font-medium text-muted no-underline transition-colors hover:bg-muted hover:text-default nav:hidden"
            @click="close"
          > {{ $t('cms.sign_in') }} </NuxtLink>
        </div>
      </nav>
    </div>
  </header>
</template>

<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue'
import { useResizeObserver } from '@vueuse/core'
import { authClient } from '~/lib/auth-client'
import PlatformCommandSearchTrigger from '~/components/platform/search/PlatformCommandSearchTrigger.vue'
import ArticleSidebar from '~/components/blog/ArticleSidebar.vue'
import { isMcpToolReferencePath } from '~/shared/public-locale-routes'
import { articleNavKey } from '~/composables/useArticleNav'
import type { PlatformSearchPaletteSurface } from '~/composables/usePlatformSearchPalette'
import { isNavigationGroup, type NavigationLink } from '~/utils/site-navigation'
const { t } = useI18n()


const props = withDefaults(defineProps<{ section?: 'platform' | 'docs' | 'blog' }>(), {
  section: 'platform',
})

// Blawby's own navigation is the platform organization's, set like any site's.
const navigation = useSiteNavigation()
const { localePath } = useI18n()
const headerLinks = computed(() => navigation.value.header.flatMap(item => isNavigationGroup(item) ? item.children : [item]))
const moreLinks = computed(() => navigation.value.footer_columns.flatMap(column => column.links)
  .filter((link, index, all) => !headerLinks.value.some(header => header.href === link.href) && all.findIndex(other => other.href === link.href) === index))

function linkAttributes(link: NavigationLink) {
  return link.external ? { to: link.href, external: true, target: '_blank', rel: 'noopener' } : { to: localePath(link.href) }
}

const route = useRoute()
const documentOnly = computed(() => isMcpToolReferencePath(route.path))
// The same client-only session read as PlatformAccountCta, gated the same way
// so the server and the hydrating client agree on the signed-out link.
const session = authClient.useSession()
const mounted = ref(false)
onMounted(() => { mounted.value = true })
const user = computed(() => mounted.value ? session.value.data?.user ?? null : null)
const mobileOpen = ref(false)
const articleNav = inject(articleNavKey, null)
const toggleButton = ref<HTMLButtonElement | null>(null)
const { acquire: acquireScrollLock, release: releaseScrollLock } = useScrollLock()

// The header's links are the site's stored navigation in the visitor's language, so
// their width is known only once drawn: when they do not fit beside the wordmark and
// the account actions, the menu carries them.
const headerRow = ref<HTMLElement | null>(null)
const wordmark = ref<ComponentPublicInstance | null>(null)
const desktopNav = ref<HTMLElement | null>(null)
const account = ref<ComponentPublicInstance | null>(null)
const collapsed = ref(false)
const measured = ref(false)
function fitNavigation() {
  const row = headerRow.value
  const nav = desktopNav.value
  // An open menu stays open while its scroll lock widens the page.
  if (!row || !nav || mobileOpen.value) return
  const width = nav.getBoundingClientRect().width
  const style = getComputedStyle(row)
  const free = row.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 2 * parseFloat(style.columnGap)
    - (wordmark.value!.$el as HTMLElement).getBoundingClientRect().width - (account.value!.$el as HTMLElement).getBoundingClientRect().width
  // Below the nav breakpoint the stylesheet already shows the menu.
  collapsed.value = width > 0 && width > free
  measured.value = true
}
useResizeObserver([headerRow, desktopNav, wordmark, account], fitNavigation)

const sectionSuffix = computed(() => (props.section === 'platform' ? null : props.section))
// Docs and blog keep their own wider information architecture; the marketing
// shell uses the approved 1216px wrap.
const containerClass = computed(() => (props.section === 'platform' ? 'max-w-304' : 'max-w-450'))

const searchSurface = computed<PlatformSearchPaletteSurface>(() => (
  props.section === 'platform' ? 'public' : props.section
))
const searchLabel = computed(() => {
  if (props.section === 'docs') return t('cms.search_docs_blog_help')
  if (props.section === 'blog') return t('cms.search_blog_docs_help')
  return t('cms.search_blawby')
})

function isActiveRoute(to: string) {
  const path = localePath(to)
  return route.path === path || route.path.startsWith(`${path}/`)
}

function close() {
  mobileOpen.value = false
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !mobileOpen.value) return
  close()
  toggleButton.value?.focus()
}

watch(mobileOpen, (open) => {
  if (open) acquireScrollLock()
  else {
    releaseScrollLock()
    fitNavigation()
  }
})

// A route change from anywhere (a child disclosure, the search modal, the
// browser's back button) leaves the menu closed and the page scrollable.
watch(() => route.fullPath, close)

onMounted(() => document.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown)
  releaseScrollLock()
})
</script>

<style scoped>
.kc-nav-collapsed {
  position: absolute;
  inset-inline-start: 0;
  visibility: hidden;
}
@media (max-width: 359px) {
  .kc-platform-home-header > div { gap: 4px; }
  .kc-platform-home-header > div > div { gap: 4px; }
  .kc-platform-home-header .kc-wordmark { font-size: 16px; }
}
</style>
