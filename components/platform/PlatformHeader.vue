<template>
  <header class="sticky top-0 z-50 bg-default/85 backdrop-blur-md border-b border-default" :class="{ 'overflow-x-clip': section === 'platform', 'kc-platform-home-header': section === 'platform' && route.path === localePath('/') }">
    <div class="mx-auto flex h-16 items-center justify-between gap-6 px-6" :class="containerClass">

      <!-- Wordmark. Docs and blog carry their own contextual word; there is no
           leading dot before it. -->
      <NuxtLink :to="localePath(section === 'docs' ? '/docs' : section === 'blog' ? '/blog' : '/')" class="group flex shrink-0 items-center gap-2.5 no-underline">
        <img src="/platform/blawby.svg" alt="" width="34" height="34" class="size-8.5 rounded-lg transition-transform duration-200 group-hover:rotate-12" />
        <span class="kc-wordmark text-[19px] leading-none"> {{ $t('cms.blawby') }}<span v-if="sectionSuffix" class="kc-wordmark__suffix">{{ sectionSuffix }}</span>
        </span>
      </NuxtLink>

      <PlatformCommandSearchTrigger
        v-if="section !== 'platform' && !documentOnly"
        :surface="searchSurface"
        :label="searchLabel"
        :aria-label="searchLabel"
        class="hidden max-w-96 nav:flex"
      />

      <div class="flex shrink-0 items-center gap-2.5" :class="{ 'nav:min-w-0 nav:flex-1 nav:gap-6': section === 'platform' }">
        <!-- Keep the account controls outside the clipping track so their dropdown can open. -->
        <div class="flex shrink-0 items-center gap-2.5">
          <PlatformCommandSearchTrigger
            v-if="section !== 'platform' && !documentOnly"
            :surface="searchSurface"
            :aria-label="searchLabel"
            compact
            class="size-11 border-0 nav:hidden"
          />
          <PlatformAccountCta account :hide-signed-out-on-mobile="section !== 'platform'" />
        </div>
        <div ref="navTrack" :class="{ 'kc-nav-priority': section === 'platform' }">
          <div class="kc-nav-line">
            <nav
              v-if="section === 'platform'"
              ref="desktopNav"
              :aria-label="$t('cms.main')"
              class="hidden w-max items-center whitespace-nowrap gap-0.5 rounded-full border border-muted bg-elevated/50 p-1 nav:flex"
            >
              <template v-for="item in navigation.header" :key="item.label">
                <div v-if="isNavigationGroup(item)" class="group flex flex-col items-center">
                  <button
                    type="button"
                    class="flex cursor-pointer items-center gap-1.5 rounded-full py-2 pl-4 pr-3.5 text-[15px] font-medium text-muted transition-colors hover:text-default"
                    :class="item.children.some(link => isActiveRoute(link.href)) ? 'bg-elevated text-default shadow-xs' : ''"
                    aria-haspopup="true"
                  >
                    <span>{{ item.label }}</span>
                    <PlatformIcon name="chevron-down" class="size-3.5 transition-transform duration-200 group-hover:rotate-180 group-focus-within:rotate-180" />
                  </button>
                  <!-- The header owns the dropdown’s containing block, outside the clipped links. -->
                  <div class="invisible fixed top-10 z-50 pt-4 opacity-0 transition-all duration-150 group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100">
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
            <button
              ref="toggleButton"
              type="button"
              :disabled="!documentOnly && !mounted"
              class="grid size-11 shrink-0 place-items-center rounded-lg border border-default text-default transition-colors hover:bg-muted"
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
      </div>
    </div>

    <!-- Collapsed navigation. One implementation for marketing, docs and blog. -->
    <div
      v-if="documentOnly || mobileOpen"
      id="platform-mobile-nav"
      :popover="documentOnly ? 'auto' : undefined"
      class="max-h-[calc(100vh-4rem)] overflow-y-auto border-t border-default bg-default py-4.5"
      :class="documentOnly ? 'fixed inset-x-0 top-16 bottom-auto m-0 w-full max-w-none border-x-0 border-b-0' : ''"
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
import { useMounted, useResizeObserver } from '@vueuse/core'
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
const { data: accountData } = usePlatformAccount()
const user = computed(() => accountData.value?.user ?? null)
const mobileOpen = ref(false)
const mounted = useMounted()
const articleNav = inject(articleNavKey, null)
const toggleButton = ref<HTMLButtonElement | null>(null)
const { acquire: acquireScrollLock, release: releaseScrollLock } = useScrollLock()

const navTrack = ref<HTMLElement | null>(null)
const desktopNav = ref<HTMLElement | null>(null)

// CSS clips the spare line. Mirror that in the tab order and accessibility tree.
function syncNavigationAccessibility() {
  const track = navTrack.value
  const nav = desktopNav.value
  const toggle = toggleButton.value
  if (!track || !toggle) return
  const { top, bottom } = track.getBoundingClientRect()
  if (nav) nav.inert = nav.getBoundingClientRect().top >= bottom
  toggle.inert = !!nav && toggle.getBoundingClientRect().bottom <= top
}

useResizeObserver([navTrack, desktopNav], syncNavigationAccessibility)
watch([mobileOpen, desktopNav], syncNavigationAccessibility, { flush: 'post' })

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
  else releaseScrollLock()
})

// A route change from anywhere (a child disclosure, the search modal, the
// browser's back button) leaves the menu closed and the page scrollable.
watch(() => route.fullPath, close)

onMounted(() => {
  syncNavigationAccessibility()
  document.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown)
  releaseScrollLock()
})
</script>

<style scoped>
@reference "../../assets/css/base.css";

@variant nav {
  /* The zero-width first item leaves an empty line when the unbreakable nav
     wraps. The button sits one line above its nav, so only one is in the track. */
  .kc-nav-priority {
    position: relative;
    order: -1;
    flex: 1 1 0;
    min-width: 0;
    display: flex;
    flex-wrap: wrap;
    align-content: start;
    justify-content: center;
    height: 4rem;
    overflow: clip;
  }
  /* Without scripts, keyboard users need the actual links even if the row wrapped. */
  .kc-nav-priority:has(.kc-nav-line > button:disabled):focus-within {
    overflow: visible;
    & nav {
      position: absolute;
      inset: 0.5rem 0 auto;
      margin-inline: auto;
      max-width: 100%;
      flex-wrap: wrap;
      justify-content: center;
      background: var(--ui-bg);
    }
    & .kc-nav-line > button { visibility: hidden; }
  }
  .kc-nav-priority::before {
    content: '';
    flex: 0 0 0;
    height: 4rem;
  }
  /* Keep an open menu reachable while its scroll lock or a resize changes the width. */
  .kc-nav-priority:has(button[aria-expanded="true"])::before { flex-basis: 100%; }
  .kc-nav-priority .kc-nav-line {
    display: flex;
    flex: none;
    align-items: center;
    height: 4rem;
  }
  .kc-nav-priority .kc-nav-line > button {
    position: absolute;
    inset-inline-end: 0;
    translate: 0 -4rem;
  }
}
@media (max-width: 359px) {
  .kc-platform-home-header > div { gap: 4px; }
  .kc-platform-home-header > div > div { gap: 4px; }
  .kc-platform-home-header .kc-wordmark { font-size: 16px; }
}
</style>
