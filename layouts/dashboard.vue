<template>
  <UApp portal="#dashboard-overlays" :locale="uiLocale">
    <div class="platform-theme" data-surface="dashboard">
      <!-- Above the shell, with its theme: where a dialog of this page renders. -->
      <div id="dashboard-overlays" class="relative z-50" />
      <slot />
      <!-- Offline, one bar and one state stand in for every screen's own failure, as Bumble's offline mode does. -->
      <template v-if="offline">
        <div class="fixed inset-x-0 top-0 z-[100] bg-neutral-900 py-3 text-center text-sm font-semibold text-white" role="status" data-testid="offline-bar">{{ $t('cms.offline.status') }}</div>
        <div class="fixed inset-x-0 bottom-0 top-11 z-[90] flex flex-col items-center justify-center gap-5 bg-default px-6 text-center" data-testid="offline-state">
          <div class="flex size-28 items-center justify-center rounded-full bg-neutral-500 text-white"><UIcon name="i-lucide-wifi-off" class="size-11" /></div>
          <h1 class="text-2xl font-bold text-highlighted">{{ $t('cms.offline.title') }}</h1>
          <p class="max-w-sm text-muted">{{ $t('cms.offline.description') }}</p>
        </div>
      </template>
    </div>
  </UApp>
</template>

<script setup lang="ts">
import '~/assets/css/dashboard.css'
import { DASHBOARD_STYLESHEET } from '~/shared/dashboard-first-paint'

const { locale, uiLocale } = useI18n()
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
    ...(import.meta.dev ? [] : [{ rel: 'stylesheet' as const, href: DASHBOARD_STYLESHEET }]),
  ],
})
useHead(() => ({ htmlAttrs: { lang: locale.value } }))
</script>
