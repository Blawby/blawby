<template>
  <div v-if="!mountTarget" ref="surface" class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" />
  <ReservationItinerary v-if="itinerary" v-model:open="itineraryOpen" :itinerary="itinerary" :confirmation-code="itinerary.confirmationCode" />
</template>

<script setup lang="ts">
import 'maplibre-gl/dist/maplibre-gl.css' // the home setup pin map is MapLibre GL JS
import { createDashboardRoot } from '@blawby/dashboard/web'
import { isNavigationFailure, NavigationFailureType } from 'vue-router'
import { apiPath, type DashboardHost, type DashboardProps, type DeviceSnapshot } from '@blawby/dashboard/host'
import ReservationItinerary, { type ReservationItineraryDetails } from '~/components/dashboard/ReservationItinerary.vue'
import { authClient } from '~/lib/auth-client'
import { buildPostLoginUrl } from '~/shared/auth/return-target'
import { MEMBER_BUSY_SCOPES } from '~/shared/member-scheduling'
import { businessChanged } from '~/composables/useDashboardInvalidations'
import { useSuggestedReplies } from '~/lib/components/workspace/messages/guest-messaging-client'

const props = defineProps<{ screen: DashboardProps['screen']; documentPath: string; initialDocument?: unknown; mountTarget?: HTMLElement; selectCalendarMode?: DashboardHost['selectCalendarMode']; refreshKey?: number }>()
const emit = defineEmits<{ loaded: Parameters<NonNullable<DashboardHost['loaded']>>; closed: []; changed: []; titled: Parameters<NonNullable<DashboardHost['titled']>> }>()
const dashboardOrganization = useDashboardOrganization()
const suggestedReplies = useSuggestedReplies(dashboardOrganization.organizationId)
const subscription = useOrganizationSubscription()
const surface = useTemplateRef('surface')
const itinerary = ref<(ReservationItineraryDetails & { confirmationCode: string }) | null>(null)
const itineraryOpen = computed({ get: () => itinerary.value !== null, set: open => { if (!open) itinerary.value = null } })
const app = useNuxtApp()
const route = useRoute()
const router = useRouter()
const { locale } = useI18n()
const session = authClient.useSession()
const push = usePushSubscription(() => session.value.data?.session)
const invalidations = useDashboardInvalidations()
const appearance = usePlatformTheme()
const { trackOrganizationCreated } = useAnalytics()
const { value: colorMode } = appearance
const { logOut, reauthenticate, scopeModel } = useDashboardMenu()
const pwa = usePwaInstall()
const calendar = useIntegrationConnection('google', MEMBER_BUSY_SCOPES)

function snapshot(): DeviceSnapshot {
  return { status: push.status.value, dismissed: push.decided.value, registered: push.removable.value,
    ...(push.state.value.error && { error: push.state.value.error }) }
}
const host: DashboardHost = {
  apiBaseUrl: window.location.origin,
  embeddingOrigin: window.location.origin,
  get selectCalendarMode() { return props.selectCalendarMode },
  loaded: document => emit('loaded', document),
  closed: () => emit('closed'),
  organizationCreated: trackOrganizationCreated,
  printItinerary: details => {
    itinerary.value = { title: details.title, organizationName: details.organization_name, address: details.address, photoUrl: details.photo_url, hostName: details.host_name, partySize: details.party_size,
      confirmationCode: details.confirmation_code, paid: details.paid, houseManual: details.house_manual, houseRules: details.house_rules,
      schedule: details.schedule.unit === 'nights'
        ? { unit: 'nights', checkInDate: details.schedule.check_in_date, checkOutDate: details.schedule.check_out_date, checkInTime: details.schedule.check_in_time, checkOutTime: details.schedule.check_out_time }
        : { unit: 'slot', startsAt: details.schedule.starts_at, endsAt: details.schedule.ends_at, timezone: details.schedule.timezone } }
  },
  changed: () => emit('changed'),
  titled: screen => emit('titled', screen),
  account: {
    signOut: () => app.runWithContext(() => logOut()),
    deleteAccount: password => app.runWithContext(async () => {
      await authClient.deleteUser(password ? { password } : {}, { throw: true })
      await navigateTo('/', { replace: true, external: true })
    }),
    linkProvider: async (provider, returnPath) => { await authClient.linkSocial({ provider, callbackURL: returnPath, errorCallbackURL: returnPath }, { throw: true }) },
    connectIntegration: async (provider, scopes, params, returnPath) => {
      await authClient.linkSocial({ provider, scopes: [...scopes], callbackURL: returnPath, errorCallbackURL: returnPath, additionalParams: params }, { throw: true })
    },
    // With a business named, Better Auth makes it the impersonated session's active organization, which it refuses unless the person belongs to it; refused, the impersonation is stopped rather than left open on some other business.
    impersonate: async (userId, organizationId) => {
      await authClient.admin.impersonateUser({ userId }, { throw: true })
      if (organizationId) {
        const active = await authClient.organization.setActive({ organizationId })
        if (active.error || !active.data) {
          await authClient.admin.stopImpersonating({}, { throw: true })
          throw new Error(active.error?.message ?? 'This person cannot open that organization.')
        }
        await session.value.refetch()
        await app.runWithContext(() => navigateTo(`/dashboard/${active.data.slug}`))
        return
      }
      await session.value.refetch()
      await app.runWithContext(() => navigateTo('/dashboard'))
    },
    revokeSession: async token => { await authClient.revokeSession({ token }, { throw: true }) },
    reauthenticate: returnPath => app.runWithContext(() => reauthenticate(returnPath)),
    navigate: to => app.runWithContext(async () => { await navigateTo(to, { external: /^https?:/.test(to) }) }),
    image: () => session.value.data?.user?.image ?? null,
    connectCalendar: async linkedAccountId => {
      await calendar.connect({ access_type: 'offline', prompt: 'consent select_account' }, linkedAccountId)
      if (calendar.error.value) throw new Error(calendar.error.value)
    },
    switchWorkspace: (organizationId, to) => app.runWithContext(async () => {
      const peer = scopeModel.value?.peers.find(peer => (peer.id ?? null) === organizationId)
      if (!peer) throw new Error('Could not find this workspace.')
      if (peer.onSelect) await peer.onSelect()
      else await navigateTo(to)
    }),
    enterOrganization: (organizationId, target) => app.runWithContext(async () => {
      await authClient.organization.setActive({ organizationId }, { throw: true })
      await session.value.refetch()
      await navigateTo(buildPostLoginUrl(target), { external: true })
    }),
    refreshSession: async () => {
      await session.value.refetch()
      if (session.value.error) throw new Error(session.value.error.message || 'Your session could not be refreshed.')
    },
    deleteWorkspace: organizationId => app.runWithContext(async () => {
      await authClient.organization.delete({ organizationId }, { throw: true })
      await refreshNuxtData('dashboard:account-workspaces')
    }),
  },
  billing: {
      startCheckout: (plan, service) => {
        const id = dashboardOrganization.organization.value?.id
        if (!id) throw new Error('Organization context is unavailable')
        return subscription.startOrganizationCheckout(id, plan, service)
      },
      restoreSubscription: async () => {
        const id = dashboardOrganization.organization.value?.id
        if (!id) throw new Error('Organization context is unavailable')
        await authClient.subscription.restore({ referenceId: id, customerType: 'organization' }, { throw: true })
      },
      openBillingPortal: () => subscription.openBillingPortal(),
  },
  clipboard: { write: text => navigator.clipboard.writeText(text) },
  install: { available: () => pwa.canInstall.value, prompt: async () => { await pwa.promptInstall() }, subscribe: fn => watch(pwa.canInstall, fn) },
  pickTextFile: (accept, maxBytes) => new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.addEventListener('cancel', () => resolve(undefined))
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      if (!file) { resolve(undefined); return }
      if (file.size > maxBytes) { resolve({ name: file.name, size: file.size, text: '' }); return }
      file.text().then(text => resolve({ name: file.name, size: file.size, text }), reject)
    })
    input.click()
  }),
  upload: (path, field, maxBytes, accept = 'image', fields = {}) => new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept === 'pdf' ? 'application/pdf' : 'image/*'
    input.addEventListener('cancel', () => resolve(undefined))
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      if (!file) { resolve(undefined); return }
      if (file.size > maxBytes) { reject(new Error(`${accept === 'pdf' ? 'PDFs' : 'Images'} must be ${maxBytes / 1024 / 1024}MB or smaller.`)); return }
      const body = new FormData()
      body.append(field, file)
      for (const [key, value] of Object.entries(fields)) body.append(key, value)
      app.runWithContext(() => applicationFetch(apiPath(path, window.location.origin), { method: 'POST', body, validate: isRecord })).then(resolve, reject)
    })
    input.click()
  }),
  photos: {
    pick: maxBytes => new Promise((resolve, reject) => {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = 'image/*'
      input.setAttribute('capture', 'environment')
      input.addEventListener('cancel', () => resolve(undefined))
      input.addEventListener('change', () => {
        const chosen = input.files?.[0]
        if (!chosen) { resolve(undefined); return }
        // A phone photo, made small enough to send: at most 1600px on its long side, as JPEG.
        createImageBitmap(chosen).then(async bitmap => {
          const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
          const canvas = document.createElement('canvas')
          canvas.width = Math.round(bitmap.width * scale)
          canvas.height = Math.round(bitmap.height * scale)
          canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
          const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/jpeg', 0.85))
          if (!blob) throw new Error(`${chosen.name} could not be read as a photo.`)
          if (blob.size > maxBytes) throw new Error(`Photos must be ${maxBytes / 1024 / 1024}MB or smaller.`)
          const file = new File([blob], chosen.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' })
          // A data URL lives and dies with the draft; an object URL would hold the file until the page closes.
          const preview = await new Promise<string>((done, fail) => { const reader = new FileReader(); reader.onload = () => done(String(reader.result)); reader.onerror = () => fail(reader.error); reader.readAsDataURL(file) })
          resolve({ name: file.name, preview, file })
        }).catch(reject)
      })
      input.click()
    }),
    post: (path, fields, files) => {
      const body = new FormData()
      for (const [key, value] of Object.entries(fields)) body.append(key, value)
      for (const [field, photo] of files) body.append(field, photo.file as File)
      return app.runWithContext(() => applicationFetch(apiPath(path, window.location.origin), { method: 'POST', body, validate: isRecord }))
    },
  },
  pdf: {
    pick: maxBytes => new Promise((resolve, reject) => {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = 'application/pdf'
      input.addEventListener('cancel', () => resolve(undefined))
      input.addEventListener('change', () => {
        const file = input.files?.[0]
        if (!file) { resolve(undefined); return }
        if (file.size > maxBytes) { reject(new Error(`PDFs must be ${maxBytes / 1024 / 1024}MB or smaller.`)); return }
        file.arrayBuffer().then(buffer => resolve({ name: file.name, bytes: new Uint8Array(buffer) }), reject)
      })
      input.click()
    }),
    post: (path, file, fields) => {
      const body = new FormData()
      body.append('file', new File([file.bytes.slice()], file.name, { type: 'application/pdf' }))
      for (const [key, value] of Object.entries(fields)) body.append(key, value)
      return app.runWithContext(() => applicationFetch(apiPath(path, window.location.origin), { method: 'POST', body, validate: isRecord }))
    },
  },
  async download(filename, source) {
    const text = 'text' in source ? source.text : await app.runWithContext(() => applicationFetch(apiPath(source.path, window.location.origin), { validate: (value): value is string => typeof value === 'string' }))
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    link.click()
    URL.revokeObjectURL(url)
  },
  appearance: { read: () => appearance.preference.value, write: value => appearance.setPreference(value) },
  suggestedReplies: { read: () => suggestedReplies.value, write: value => { suggestedReplies.value = value } },
  request(path, method = 'GET', body, signal) {
    return app.runWithContext(() => applicationFetch(apiPath(path, window.location.origin), {
      method, body, signal, headers: { 'x-blawby-timezone': Intl.DateTimeFormat().resolvedOptions().timeZone },
      validate: (value): value is Record<string, unknown> => isRecord(value),
    }))
  },
  async openRoute(action) {
    if (action.presentation === 'external') {
      const url = new URL(action.to, window.location.origin)
      if (!['http:', 'https:', 'tel:'].includes(url.protocol)) throw new Error('Invalid destination')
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
    else if (command === 'notificationState' && (retry || !push.state.value.ready)) await push.resume()
    else if (command === 'openSettings') throw new Error('Open notification permissions in browser settings.')
    return snapshot()
  },
  subscribeDevice(fn) { return watch(snapshot, fn) },
  subscribeConversation(conversationId, fn) {
    // Messages of any conversation reach the socket; this one's, a change of access and a reconnect read the thread again.
    const stop = watch(invalidations.event, event => {
      if (!event) return
      if (event.type === 'access.changed' || ((event.type === 'MESSAGE_CREATE' || event.type === 'MESSAGE_UPDATE') && !event.scheduled && event.conversation_id === conversationId)) fn()
    })
    const stopReconnect = watch(invalidations.reconnectEpoch, epoch => { if (epoch > 0) fn() })
    return () => { stop(); stopReconnect() }
  },
  subscribeRefresh(fn) {
    const stop = watch(invalidations.event, event => { if (event && event.type !== 'access.changed' && businessChanged(event)) fn() })
    const stopReconnect = watch(invalidations.reconnectEpoch, epoch => { if (epoch > 0) fn() })
    const stopSignal = watch(() => props.refreshKey, fn)
    // Coming back re-reads what the screen showed before it left; the focus a page gets as it loads is not a return.
    let away = document.visibilityState === 'hidden'
    const leave = () => { away = true }
    const resume = () => { if (away && document.visibilityState === 'visible') { away = false; fn() } }
    const visibility = () => { if (document.visibilityState === 'hidden') leave(); else resume() }
    window.addEventListener('blur', leave)
    window.addEventListener('focus', resume)
    document.addEventListener('visibilitychange', visibility)
    return () => { stop(); stopReconnect(); stopSignal(); window.removeEventListener('blur', leave); window.removeEventListener('focus', resume); document.removeEventListener('visibilitychange', visibility) }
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
    if (props.mountTarget?.inert) props.mountTarget.replaceChildren()
    accessRevision.value++
  }
  watch(invalidations.event, event => { if (event?.type === 'access.changed') revoke() }, { flush: 'sync' })
  watch(invalidations.accessEnded, revoke, { flush: 'sync' })
  const activeSession = computed(() => session.value.isPending ? undefined : session.value.data?.session.id ?? null)
  const stop = watch([() => props.screen, locale, activeSession, accessRevision], ([screen, language, sessionId], _, cleanup) => {
    const element = props.mountTarget ?? surface.value
    if (!element) return
    if (sessionId === undefined) return
    if (sessionId === null) {
      initialDocument = undefined
      element.replaceChildren()
      return
    }
    const first = initialScreen === screen && initialPath === props.documentPath && initialLocale === language
      && props.initialDocument === initialDocument && isRecord(initialDocument)
      && (screen === 'catalog' || initialDocument.session_id === sessionId) ? initialDocument : undefined
    initialDocument = undefined
    const readProps = (): DashboardProps => ({
      screen, documentPath: props.documentPath, initialDocument: first, host,
      route: route.fullPath, colorScheme: colorMode.value === 'dark' ? 'dark' : 'light',
    })
    const hydrate = Boolean(first && props.mountTarget?.hasChildNodes())
    if (!hydrate) element.replaceChildren()
    const root = createDashboardRoot(element, hydrate ? { ...readProps(), colorScheme: 'light' } : undefined, () => { element.inert = false })
    if (!hydrate) element.inert = false
    const stopRender = watchEffect(() => root.render(readProps()))
    cleanup(() => { stopRender(); root.unmount() })
  }, { immediate: true })
  onBeforeUnmount(stop)
})
</script>
