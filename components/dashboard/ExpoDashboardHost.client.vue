<template>
  <ReservationItinerary v-if="itinerary" v-model:open="itineraryOpen" :itinerary="itinerary" :confirmation-code="itinerary.confirmationCode" />
</template>

<script setup lang="ts">
import 'maplibre-gl/dist/maplibre-gl.css' // the home setup pin map is MapLibre GL JS
import { createDashboardRoot, type ShellProps } from '@blawby/dashboard/web'
import { isNavigationFailure, NavigationFailureType } from 'vue-router'
import { apiPath, type DashboardHost, type DeviceSnapshot } from '@blawby/dashboard/host'
import ReservationItinerary, { type ReservationItineraryDetails } from '~/components/dashboard/ReservationItinerary.vue'
import { authClient } from '~/lib/auth-client'
import { buildLoginUrl, buildPostLoginUrl } from '~/shared/auth/return-target'
import { MEMBER_BUSY_SCOPES } from '~/shared/member-scheduling'
import { inboxScreenLink } from '~/shared/inbox-screen'
import type { DashboardLevel } from '~/shared/dashboard-route'
import { businessChanged, useDashboardInvalidationConnection } from '~/composables/useDashboardInvalidations'
import { reconcileAnalyticsConsent } from '~/composables/useAnalyticsConsentReconciliation'
import { isDashboardWorkspaceLink, type DashboardWorkspaceLink } from '~/composables/useDashboardOrganization'
import { useSuggestedReplies } from '~/lib/components/workspace/messages/guest-messaging-client'
import { useInboxUnread, usePersonalInboxUnread } from '~/lib/components/workspace/messages/inbox-unread'
import { dashboardOrganizationSlug } from '~/utils/dashboard-path'
import { getErrorIllustration, getErrorMessage } from '~/utils/errors'
import { workspaceDescriptionSchema, type WorkspaceDescription } from '~/utils/workspace-description'

/**
 * The web host of the Expo dashboard: the browser's session, router and device, handed to the shell that draws every dashboard URL. What the shell
 * shows comes from the server's workspace description and the documents its panes read; this holds only what belongs to the browser and to Better Auth.
 */
const props = defineProps<{
  mountTarget: HTMLElement
  /** The dashboard URL on screen and its chain of panes (`resolveDashboardLevels`). */
  url: string
  levels: readonly DashboardLevel[]
  /** The shell the server rendered into the target, for the browser to take over. */
  first?: Omit<ShellProps, 'host' | 'failure'> & { failure?: Omit<NonNullable<ShellProps['failure']>, 'retry'> }
}>()
const app = useNuxtApp()
const route = useRoute()
const router = useRouter()
const { t, locale } = useI18n()
const session = authClient.useSession()
const user = computed(() => session.value.data?.user)
const userId = computed(() => user.value?.id)
const dashboard = useDashboardOrganization()
const suggestedReplies = useSuggestedReplies(dashboard.organizationId)
const subscription = useOrganizationSubscription()
const push = usePushSubscription(() => session.value.data?.session)
const appearance = usePlatformTheme()
const analytics = useAnalytics()
const pwa = usePwaInstall()
const calendar = useIntegrationConnection('google', MEMBER_BUSY_SCOPES)
const itinerary = ref<(ReservationItineraryDetails & { confirmationCode: string }) | null>(null)
const itineraryOpen = computed({ get: () => itinerary.value !== null, set: open => { if (!open) itinerary.value = null } })

// The account's workspaces with their marks: the read the Organizations list and the apps use. A business's context carries them; an account screen reads them.
const accountScope = computed(() => dashboard.scope.value === null)
const isAccountWorkspaces = (value: unknown): value is { organizations: DashboardWorkspaceLink[]; personal_workspace: WorkspaceDescription } => isRecord(value)
  && Array.isArray(value.organizations) && value.organizations.every(isDashboardWorkspaceLink) && workspaceDescriptionSchema.safeParse(value.personal_workspace).success
const accountWorkspaces = useAsyncData('dashboard:account-workspaces', async (_app, { signal }) => {
  const reader = userId.value
  if (!reader || !accountScope.value) return null
  const result = await applicationFetch('/api/account/organizations', { signal, validate: isAccountWorkspaces })
  return { user_id: reader, personal_workspace: result.personal_workspace, workspaces: result.organizations.map(({ id, name, slug, image_url, workspace }) => ({ id, name, slug, image_url, workspace })) }
}, { immediate: false, server: false })
watch([accountScope, userId], ([account, reader]) => {
  accountWorkspaces.clear()
  if (account && reader) void accountWorkspaces.execute()
}, { immediate: true })
const accountLinks = computed(() => accountWorkspaces.data.value?.user_id === userId.value ? accountWorkspaces.data.value?.workspaces : undefined)
const organizations = computed<readonly DashboardWorkspaceLink[]>(() => dashboard.state.value?.workspaces ?? accountLinks.value ?? [])
const personalWorkspace = computed(() => dashboard.state.value?.personal_workspace
  ?? (accountWorkspaces.data.value?.user_id === userId.value ? accountWorkspaces.data.value?.personal_workspace : undefined)
  ?? (props.first?.personal ? props.first.workspace : undefined))

// The shell is the business's whenever there is one: the route's, otherwise Better Auth's active organization. Account settings is one page at one
// URL, and a lawyer who opens it from their firm is still in their firm. Personal is reached only by switching to it, which sets the active
// organization to none; opening a page never changes it.
const activeOrganizationId = computed(() => (session.value.data?.session as { activeOrganizationId?: string | null } | undefined)?.activeOrganizationId ?? null)
const scopeOrganization = computed(() => {
  const routed = dashboard.organization.value
  if (routed) return { id: routed.id, slug: routed.slug, name: routed.name, workspace: routed.workspace }
  return organizations.value.find(candidate => candidate.id === activeOrganizationId.value) ?? null
})
const personal = computed(() => !scopeOrganization.value)
const scopeKnown = computed(() => !session.value.isPending && (!accountScope.value || !userId.value || Boolean(accountLinks.value)))
const workspace = computed(() => personal.value ? personalWorkspace.value : scopeOrganization.value?.workspace)

// What the shell could not load replaces it only when there is nothing to show. Better Auth keeps the session it already had when a background
// refetch fails, so that failure is reported over the shell instead.
const shellError = computed(() => dashboard.error.value ?? (session.value.data ? null : session.value.error)
  ?? (accountScope.value && !accountLinks.value ? accountWorkspaces.error.value : null) ?? null)
const refetchError = computed(() => shellError.value ? null : session.value.error ?? (accountScope.value ? accountWorkspaces.error.value : null))
const retry = () => void Promise.all([dashboard.refresh(), session.value.refetch(), accountScope.value ? accountWorkspaces.refresh() : undefined])

const stoppingImpersonation = ref(false)
const realtimeSlug = computed(() => stoppingImpersonation.value ? null : dashboardOrganizationSlug(route.path))
const realtimePersonal = computed(() => !stoppingImpersonation.value && !realtimeSlug.value && /^\/dashboard\/account\/(messages|activity)(\/|$)/.test(route.path))
const invalidations = useDashboardInvalidationConnection(realtimeSlug, realtimePersonal, userId, computed(() => session.value.isPending))
// The conversations with something unread, on Messages. A count that could not be read is marked as such, never shown stale.
const { unread, unavailable } = useConversationUnread(invalidations, scopeOrganization)
const inboxBadge = useInboxUnread(dashboard.organizationId)
const personalInboxBadge = usePersonalInboxUnread()
// A change one screen saved is read again by every other on the page.
const revision = ref(0)

// An inbox reads again when a conversation of its mailbox changes; the conversation the reader has just left closes for its list.
watch(invalidations.event, async event => {
  const inbox = /^\/dashboard\/[^/]+\/messages(?:\/([^/]+))?/.exec(route.path)
  if (!event || !inbox) return
  const slug = dashboardOrganizationSlug(route.path)
  if (slug && event.organization_id !== dashboard.organizationId.value) return
  if ('scheduled' in event && event.scheduled) return
  if ((event.type === 'CONVERSATION_LEAVE' || event.type === 'MESSAGE_ACK') && event.user_id !== userId.value) return
  if (event.type !== 'access.changed' && event.type !== 'CONVERSATION_LEAVE' && !('conversation_id' in event)) return
  if (event.type === 'CONVERSATION_LEAVE' && inbox[1] !== undefined && decodeURIComponent(inbox[1]) === event.conversation_id) {
    await app.runWithContext(() => navigateTo({ path: inboxScreenLink(slug).to, query: route.query }, { replace: true }))
  }
  revision.value++
})
watch(invalidations.accessEnded, () => { (dashboardOrganizationSlug(route.path) ? inboxBadge : personalInboxBadge).value = null }, { flush: 'sync' })

// Explicit selection tells Better Auth first, then navigates. One activation at a time: two quick presses raced, and whichever `setActive` resolved
// last decided the session while the other was already navigating.
const switchError = ref<string | null>(null)
let switching = false

function snapshot(): DeviceSnapshot {
  return { status: push.status.value, dismissed: push.decided.value, registered: push.removable.value,
    ...(push.state.value.error && { error: push.state.value.error }) }
}
async function endSession(destination: string) {
  await authClient.signOut({}, { throw: true })
  // A full load: nothing of the signed-out account's screens, sockets or cached session stays in the page.
  await navigateTo(destination, { external: true })
}
async function go(to: string, replace: boolean) {
  if (!to.startsWith('/dashboard/')) throw new Error('Invalid dashboard destination')
  const result = await router[replace ? 'replace' : 'push'](to)
  if (result && !isNavigationFailure(result, NavigationFailureType.duplicated)) throw result
}
const host: DashboardHost = {
  apiBaseUrl: window.location.origin,
  embeddingOrigin: window.location.origin,
  // The calendar's modes are the same calendar at another query; the homes list is the catalog's.
  selectCalendarMode: async (mode, date) => {
    if (mode === 'all_homes') return
    const slug = dashboardOrganizationSlug(route.path)
    if (!slug) throw new Error('The calendar belongs to a business')
    if (mode === 'homes') {
      await router.push({ path: `/dashboard/${encodeURIComponent(slug)}/products`, query: { kind: 'stay', location_id: route.query.location_id } })
      return
    }
    const view = mode === 'bookings' ? 'list' : mode === 'availability' ? 'month' : 'places'
    await router.push({ query: { location_id: route.query.location_id, view, ...(view === 'places' ? { from: date } : { month: date.slice(0, 7) }) } })
  },
  // An inbox says whether its mailbox holds something unread.
  loaded: document => {
    if (typeof document.has_unread === 'boolean') (dashboardOrganizationSlug(route.path) ? inboxBadge : personalInboxBadge).value = document.has_unread
  },
  changed: () => { revision.value++ },
  organizationCreated: analytics.trackOrganizationCreated,
  printItinerary: details => {
    itinerary.value = { title: details.title, organizationName: details.organization_name, address: details.address, photoUrl: details.photo_url, hostName: details.host_name, partySize: details.party_size,
      confirmationCode: details.confirmation_code, paid: details.paid, houseManual: details.house_manual, houseRules: details.house_rules,
      schedule: details.schedule.unit === 'nights'
        ? { unit: 'nights', checkInDate: details.schedule.check_in_date, checkOutDate: details.schedule.check_out_date, checkInTime: details.schedule.check_in_time, checkOutTime: details.schedule.check_out_time }
        : { unit: 'slot', startsAt: details.schedule.starts_at, endsAt: details.schedule.ends_at, timezone: details.schedule.timezone } }
  },
  account: {
    // The next sign-in opens that person's own start, not the screen the last one left.
    signOut: () => app.runWithContext(() => endSession('/login')),
    deleteAccount: password => app.runWithContext(async () => {
      await authClient.deleteUser(password ? { password } : {}, { throw: true })
      await navigateTo('/', { replace: true, external: true })
    }),
    linkProvider: async (provider, returnPath) => { await authClient.linkSocial({ provider, callbackURL: returnPath, errorCallbackURL: returnPath }, { throw: true }) },
    connectIntegration: async (provider, scopes, params, returnPath) => {
      await authClient.linkSocial({ provider, scopes: [...scopes], callbackURL: returnPath, errorCallbackURL: returnPath, additionalParams: params }, { throw: true })
    },
    // With a business named, Better Auth makes it the impersonated session's active organization, which it refuses unless the person belongs to it; refused, the impersonation is stopped rather than left open on some other business.
    impersonate: async (targetId, organizationId) => {
      await authClient.admin.impersonateUser({ userId: targetId }, { throw: true })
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
    stopImpersonating: () => app.runWithContext(async () => {
      stoppingImpersonation.value = true
      try {
        const result = await authClient.admin.stopImpersonating()
        if (result.error) throw new Error(result.error.message || t('cms.failed_to_stop_impersonation'))
        await session.value.refetch()
        await navigateTo('/dashboard')
      } finally {
        stoppingImpersonation.value = false
      }
    }),
    revokeSession: async token => { await authClient.revokeSession({ token }, { throw: true }) },
    reauthenticate: returnPath => app.runWithContext(() => endSession(buildLoginUrl({ redirect: returnPath }))),
    navigate: to => app.runWithContext(async () => { await navigateTo(to, { external: /^https?:/.test(to) }) }),
    image: () => user.value?.image ?? null,
    connectCalendar: async linkedAccountId => {
      await calendar.connect({ access_type: 'offline', prompt: 'consent select_account' }, linkedAccountId)
      if (calendar.error.value) throw new Error(calendar.error.value)
    },
    // Which workspace is a plain link is the session's question, not the route's: a route can be open in a business the session is not active in,
    // and that one must tell Better Auth before it navigates. A refusal stays put: the session is still in the old workspace.
    switchWorkspace: (organizationId, to) => app.runWithContext(async () => {
      if (organizationId === null ? !personalWorkspace.value : !organizations.value.some(organization => organization.id === organizationId)) throw new Error('Could not find this workspace.')
      if (organizationId !== null && organizationId === activeOrganizationId.value) return void await navigateTo(to)
      if (switching) return
      switching = true
      switchError.value = null
      try {
        const { error } = await authClient.organization.setActive({ organizationId })
        if (error) {
          switchError.value = error.message || t('cms.could_not_switch_view')
          return
        }
        await session.value.refetch()
        await navigateTo(to)
      } finally {
        switching = false
      }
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
        const id = dashboard.organization.value?.id
        if (!id) throw new Error('Organization context is unavailable')
        return subscription.startOrganizationCheckout(id, plan, service)
      },
      restoreSubscription: async () => {
        const id = dashboard.organization.value?.id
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
      const target = new URL(action.to, window.location.origin)
      if (!['http:', 'https:', 'tel:'].includes(target.protocol)) throw new Error('Invalid destination')
      window.open(target.href, '_blank', 'noopener,noreferrer')
    } else await go(action.to, action.replace === true)
  },
  // Leaving a sheet or pane pops history when that is where the reader came from, and replaces on a direct arrival, so history does not grow.
  async dismiss(to) {
    const back: unknown = window.history.state?.back
    if (typeof back === 'string' && router.resolve(back).fullPath === router.resolve(to).fullPath) router.back()
    else await go(to, true)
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
    const stopSignal = watch(revision, fn)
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

const impersonating = computed(() => (session.value.data?.session as { impersonatedBy?: string } | undefined)?.impersonatedBy ? user.value?.email : undefined)
// The documents the server read belong to the URL and the session it read them for.
let firstDocuments = props.first?.initialDocuments
const firstUrl = props.first?.url
watch(() => props.url, () => { firstDocuments = undefined })
function shell(): ShellProps {
  const failure = shellError.value
  const notice = refetchError.value
  const requestId = failure instanceof ApiClientError ? failure.requestId : null
  return {
    host, url: props.url, levels: props.levels, workspace: workspace.value, personal: personal.value, scopeKnown: scopeKnown.value,
    account: user.value ? { name: user.value.name || user.value.email, image: user.value.image ?? null } : props.first?.account,
    unread: unavailable.value ? 'unavailable' : unread.value, impersonating: impersonating.value,
    colorScheme: appearance.value.value === 'dark' ? 'dark' : 'light', initialDocuments: props.url === firstUrl ? firstDocuments : undefined,
    ...notice && { notice: { title: getErrorMessage(notice, t('cms.your_account_could_not_be_refreshed')), retry } },
    ...failure && { failure: {
      title: t('cms.dashboard_context_could_not_be_loaded'), message: getErrorMessage(failure, t('cms.dashboard_context_request_failed')),
      ...requestId && { detail: t('cms.request_id_value_1', { value_1: requestId }) }, image: getErrorIllustration(failure), retry_label: t('cms.try_again'), retry,
    } },
    ...switchError.value && { alert: { message: switchError.value, dismiss: () => { switchError.value = null } } },
  }
}

watch(userId, id => analytics.setUserId(id ?? null), { immediate: true })
onMounted(() => {
  const target = props.mountTarget
  // Billing resumes signed in: honor the analytics choice made while signed out.
  void reconcileAnalyticsConsent().catch(error => app.callHook('vue:error', error, null, 'analytics-consent-reconciliation'))
  // Like the app on launch: a browser already receiving push registers with this session.
  watch(() => session.value.data?.session.id, () => push.resume(), { immediate: true })

  appearance.restore()
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)')
  const systemTheme = () => appearance.sync()
  prefersDark.addEventListener('change', systemTheme)
  watch(appearance.preference, appearance.sync)
  // Back online, every screen reads again rather than keeping the failure it met offline.
  const online = () => { revision.value++ }
  window.addEventListener('online', online)

  // Which screen of a business was opened, and at which of its tabs.
  let lastSection = ''
  watch(() => [props.levels.at(-1), route.query.tab] as const, ([level, tab]) => {
    const id = dashboard.organizationId.value
    if (!id || !level || level.org === null) return
    const section = `${level.id}${typeof tab === 'string' && tab ? `:${tab}` : ''}`
    if (section === lastSection) return
    if (!lastSection) analytics.trackDashboardVisited(/^\/dashboard\/[^/]+\/locations\/[^/]+/.test(route.path) ? 'location' : 'organization', id)
    lastSection = section
    analytics.trackDashboardVisited(section, id)
  }, { immediate: true })

  // Access that ended takes what the server rendered with it.
  const accessRevision = ref(0)
  function revoke() {
    firstDocuments = undefined
    if (target.inert) target.replaceChildren()
    accessRevision.value++
  }
  watch(invalidations.event, event => { if (event?.type === 'access.changed') revoke() }, { flush: 'sync' })
  watch(invalidations.accessEnded, revoke, { flush: 'sync' })
  const initialLocale = locale.value
  const activeSession = computed(() => session.value.isPending ? undefined : session.value.data?.session.id ?? null)
  const stop = watch([locale, activeSession, accessRevision], ([language, sessionId], _, cleanup) => {
    // The shell is drawn for a session: until the browser knows it, the server's markup stays as it is.
    if (sessionId === undefined) return
    if (sessionId === null) {
      firstDocuments = undefined
      target.replaceChildren()
      return
    }
    const first = props.first
    // The server's markup is taken over only as the page it rendered, for the session that read its documents.
    const hydrate = Boolean(first && firstDocuments && firstUrl === props.url && initialLocale === language && target.hasChildNodes()
      && Object.values(firstDocuments).every(document => !isRecord(document) || typeof document.session_id !== 'string' || document.session_id === sessionId))
    if (!hydrate) {
      firstDocuments = undefined
      target.replaceChildren()
    }
    const root = createDashboardRoot(target, hydrate ? { ...first!, host, colorScheme: 'light', failure: first!.failure && { ...first!.failure, retry } } : undefined, () => { target.inert = false })
    if (!hydrate) target.inert = false
    const stopRender = watchEffect(() => root.render(shell()))
    cleanup(() => { stopRender(); root.unmount() })
  }, { immediate: true })
  onBeforeUnmount(() => { stop(); prefersDark.removeEventListener('change', systemTheme); window.removeEventListener('online', online) })
})
</script>
