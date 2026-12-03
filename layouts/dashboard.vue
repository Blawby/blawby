<template>
  <component :is="wrapper">
    <!-- Save enables from UForm's dirty fields. A select marks its field on
         change and again on a debounced input; with the 300ms default a Save
         inside that window was re-dirtied after the submit cleared it. -->
    <UTheme :props="{ form: { validateOnInputDelay: 0 } }">
      <DashboardShell>
        <slot />
      </DashboardShell>
      <!-- Offline, one bar and one state stand in for every screen's own failure, as Bumble's offline mode does. -->
      <template v-if="offline">
        <div class="fixed inset-x-0 top-0 z-[100] bg-neutral-900 py-3 text-center text-sm font-semibold text-white" role="status" data-testid="offline-bar">{{ $t('cms.offline.status') }}</div>
        <div class="fixed inset-x-0 bottom-0 top-11 z-[90] flex flex-col items-center justify-center gap-5 bg-default px-6 text-center" data-testid="offline-state">
          <div class="flex size-28 items-center justify-center rounded-full bg-neutral-500 text-white"><UIcon name="i-lucide-wifi-off" class="size-11" /></div>
          <h1 class="text-2xl font-bold text-highlighted">{{ $t('cms.offline.title') }}</h1>
          <p class="max-w-sm text-muted">{{ $t('cms.offline.description') }}</p>
        </div>
      </template>
    </UTheme>
  </component>
</template>

<script setup lang="ts">
import { ClientOnly } from '#components'
import { dashboardProductId, rendersProductCreation, rendersCatalogEditor, rendersDashboardCalendar, rendersWebsiteDocument } from '~/utils/dashboard-document'
import '~/assets/css/dashboard.css'

const nuxt = useNuxtApp()
const route = useRoute()
const { locale } = useI18n()
// Keep the shell mounted when navigating from a private dashboard document.
const document = useState('dashboard:server-document', () => (import.meta.server || nuxt.isHydrating)
  && typeof route.params.org_slug === 'string'
  && (rendersDashboardCalendar(route.path, route.query)
    || rendersCatalogEditor(route.path.slice(`/dashboard/${route.params.org_slug}`.length))
    || rendersProductCreation(route.path.slice(`/dashboard/${route.params.org_slug}`.length), route.query)
    || Boolean(dashboardProductId(route.path.slice(`/dashboard/${route.params.org_slug}`.length)))
    || rendersWebsiteDocument(route.path.slice(`/dashboard/${route.params.org_slug}`.length), route.query)
    || /^\/dashboard\/[^/]+(?:\/(?:bookings\/[^/]+|locations(?:\/.*)?|products|earnings(?:\/(?:performance|payouts))?|integrations(?:\/google-calendar)?))?\/?$/.test(route.path)))
const wrapper = document.value ? 'div' : ClientOnly
// The browser's own online state; back online, every screen reads again rather than keeping the failure it met offline.
const offline = ref(false)
if (import.meta.client) {
  const update = () => {
    const was = offline.value
    offline.value = !navigator.onLine
    if (was && !offline.value) void refreshNuxtData()
  }
  onMounted(() => {
    update()
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('online', update)
    window.removeEventListener('offline', update)
  })
}

if (import.meta.client && 'serviceWorker' in navigator) {
  usePwaInstall()
  void navigator.serviceWorker.register('/sw.js', { scope: '/dashboard/' }).catch((error) => {
    nuxt.callHook('vue:error', error, null, 'dashboard-service-worker-registration')
  })
}

useHead({
  meta: [
    { name: 'mobile-web-app-capable', content: 'yes' },
    { name: 'apple-mobile-web-app-capable', content: 'yes' },
    { name: 'apple-mobile-web-app-status-bar-style', content: 'default' },
    { name: 'apple-mobile-web-app-title', content: 'Blawby' },
  ],
  link: [
    { rel: 'manifest', href: '/manifest.webmanifest' },
    { rel: 'apple-touch-icon', href: '/platform/blawby-180.png' },
    // The shell reads theme breakpoints during setup.
    ...(import.meta.dev ? [] : [{ rel: 'stylesheet' as const, href: '/_nuxt/surfaces/dashboard.css' }]),
  ],
})
useHead(() => ({ htmlAttrs: { lang: locale.value } }))
</script>
