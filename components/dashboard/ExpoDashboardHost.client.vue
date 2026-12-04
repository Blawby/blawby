<template><div ref="surface" class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" /></template>

<script setup lang="ts">
import { createDashboardRoot } from '@blawby/dashboard/web'
import { isNavigationFailure, NavigationFailureType } from 'vue-router'
import { apiPath, type DashboardHost, type DashboardProps, type DeviceSnapshot } from '@blawby/dashboard/host'
import { authClient } from '~/lib/auth-client'
import { businessChanged } from '~/composables/useDashboardInvalidations'

const props = defineProps<{ screen: DashboardProps['screen']; documentPath: string; initialDocument?: unknown }>()
const surface = useTemplateRef('surface')
const app = useNuxtApp()
const route = useRoute()
const router = useRouter()
const { locale } = useI18n()
const session = authClient.useSession()
const push = usePushSubscription(() => session.value.data?.session)
const invalidations = useDashboardInvalidations()
const { value: colorMode } = usePlatformTheme()

function snapshot(): DeviceSnapshot {
  return { status: push.status.value, dismissed: push.decided.value, registered: push.removable.value,
    ...(push.state.value.error && { error: push.state.value.error }) }
}
const host: DashboardHost = {
  apiBaseUrl: window.location.origin,
  get language() { return locale.value },
  request(path, method = 'GET', body, signal) {
    return app.runWithContext(() => applicationFetch(apiPath(path, window.location.origin), {
      method, body, signal, headers: { 'Accept-Language': locale.value },
      validate: (value): value is Record<string, unknown> => isRecord(value),
    }))
  },
  async openRoute(action) {
    if (action.presentation === 'external') {
      const url = new URL(action.to, window.location.origin)
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid destination')
      window.open(url.href, '_blank', 'noopener,noreferrer')
    } else {
      if (!action.to.startsWith('/dashboard/')) throw new Error('Invalid dashboard destination')
      const result = await router[action.replace ? 'replace' : 'push'](action.to)
      if (result && !isNavigationFailure(result, NavigationFailureType.duplicated)) throw result
    }
  },
  async device(command, retry) {
    if (command === 'enableNotifications') await push.enable()
    else if (command === 'dismissNotifications') push.dismiss()
    else if (command === 'disableNotifications') await push.disable()
    else if (command === 'notificationState' && retry) await push.resume()
    else if (command === 'openSettings') throw new Error('Open notification permissions in browser settings.')
    return snapshot()
  },
  subscribeDevice(fn) { return watch(snapshot, fn) },
  subscribeRefresh(fn) {
    const stop = watch(invalidations.event, event => { if (event && event.type !== 'access.changed' && businessChanged(event)) fn() })
    const stopReconnect = watch(invalidations.reconnectEpoch, epoch => { if (epoch > 0) fn() })
    const resume = () => { if (document.visibilityState === 'visible') fn() }
    window.addEventListener('focus', resume)
    document.addEventListener('visibilitychange', resume)
    return () => { stop(); stopReconnect(); window.removeEventListener('focus', resume); document.removeEventListener('visibilitychange', resume) }
  },
}
onMounted(() => {
  let initialDocument = props.initialDocument
  const initialPath = props.documentPath
  const initialLocale = locale.value
  const initialScreen = props.screen
  const accessRevision = ref(0)
  function revoke() {
    initialDocument = undefined
    accessRevision.value++
  }
  watch(invalidations.event, event => { if (event?.type === 'access.changed') revoke() }, { flush: 'sync' })
  watch(invalidations.accessEnded, revoke, { flush: 'sync' })
  const activeSession = computed(() => session.value.isPending ? undefined : session.value.data?.session.id)
  const stop = watch([() => props.screen, () => props.documentPath, locale, activeSession, accessRevision], ([screen, documentPath, language, sessionId], _, cleanup) => {
    if (!surface.value || !sessionId) return
    const root = createDashboardRoot(surface.value)
    const first = initialScreen === screen && initialPath === documentPath && initialLocale === language && isRecord(initialDocument)
      && initialDocument.session_id === sessionId ? initialDocument : undefined
    initialDocument = undefined
    const stopRender = watchEffect(() => root.render({
      screen, documentPath, initialDocument: first, host,
      route: route.fullPath, colorScheme: colorMode.value === 'dark' ? 'dark' : 'light',
    }))
    cleanup(() => { stopRender(); root.unmount() })
  }, { immediate: true })
  onBeforeUnmount(stop)
})
</script>
