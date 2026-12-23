import { affectedDocument } from '../../../shared/dashboard-document-change'
import { changeDocuments, Said } from '@blawby/dashboard/host'
import type { UploadLimit } from '../../../shared/catalog-screen'
import { useEffect, useSyncExternalStore } from 'react'
import type { Href } from 'expo-router'
import { router } from 'expo-router/build/imperative-api'
import { preloadScreen } from '@blawby/dashboard/native'
import { buildPostLoginUrl } from '../../../shared/auth/return-target'
import { CONVERSATION_LEVEL_ID, resolveDashboardLevels } from '../../../shared/dashboard-route'
import { calendarFrameVisible, dashboardFrameId } from '../../../shared/dashboard-frame'
import { flattenLocaleManifest } from '../../../shared/platform-locale-catalog'
import { reconcileAnalyticsConsent } from '../../../shared/zaraz-consent-mode'
import { loadPlatformCatalog, readPlatformCatalog } from '../../../shared/platform-catalogs.browser'
import { dashboardOrganizationSlug } from '../../../utils/dashboard-path'
import { afterWrites, announced, api, send } from './api'
import { authClient } from './auth.web'
import { reportExpoError } from './error-report'
import type { Picked, PickedFile, Platform } from './host'
import { readDashboardPage } from './page.web'
import * as device from './web/device'
import { businessChanged, createRealtime, createUnread, socketPath } from './web/realtime'
import * as services from './web/services'

const page = readDashboardPage()
let organizationId: string | null = null
let workspaceSlug: string | null = null
const realtime = createRealtime(() => organizationId)
const unread = createUnread(realtime, path => api(path), page)
const refreshers = new Set<() => void>()
const refresh = () => refreshers.forEach(fn => fn())
// What this tab's last saves announced: every open screen read again when they were saved, so their echo on the socket reads nothing.
let echoes = new Set<string>()

// The documents the server read belong to the URL the page arrived at, the rows its screens open on arrival in that order, and the session it read
// them for. Any other navigation, a saved change or a change of access drops them, and panes read their current document.
const paint = page?.paint
let documents = paint?.documents
const arrival = paint ? [paint.url, ...paint.opened] : []
// Their screens' code is run before the app first draws, as the page downloads it beside the app's own: a pane that opens on arrival then draws on
// the render that opens it instead of waiting for its code (React holds a screen that waits for code for up to 300ms).
for (const level of arrival.flatMap(url => resolveDashboardLevels(url))) void preloadScreen(level.screen, documents?.[level.documentPath])
const calendarFrame = document.getElementById(dashboardFrameId)
if (calendarFrame?.hasAttribute('data-calendar-frame')) {
  // The inline frame can fetch the editor scripts before Expo boots. Once the row can paint,
  // let Metro evaluate that same module so the tab or pane does not suspend on its first tap.
  const warmEditors = () => requestAnimationFrame(() => {
    const load = () => { void preloadScreen('catalog').catch(error => reportExpoError(error, 'Dashboard screen', paint?.url)) }
    if (typeof requestIdleCallback === 'function') requestIdleCallback(load, { timeout: 50 })
    else setTimeout(load, 0)
  })
  if (calendarFrame.hasAttribute('data-calendar-fonts')) window.addEventListener(calendarFrameVisible, warmEditors, { once: true })
  else warmEditors()
}
const paintSession = (paint?.session as { session?: { id?: string } } | null | undefined)?.session?.id
let arrived = -1
function arrive(url: string, sessionId: string | undefined) {
  if (!documents) return undefined
  if (url !== arrival[arrived]) {
    if (url === arrival[arrived + 1]) arrived++
    else documents = undefined
  }
  if (sessionId !== paintSession) documents = undefined
  return documents
}
realtime.subscribe((signal) => {
  if (signal.kind === 'access_ended') {
    documents = undefined
    changeDocuments({ documents: [], access: { slug: workspaceSlug, organizationId } })
  } else if (signal.kind === 'event' && signal.event.type === 'access.changed' && signal.event.organization_id === organizationId) {
    documents = undefined
    changeDocuments({ documents: [], access: { slug: workspaceSlug, organizationId } })
  }
})

const picked = (file: File, preview: string): PickedFile => ({ name: file.name, part: file, preview, bytes: async () => new Uint8Array(await file.arrayBuffer()) })
/** A photo made at most 1600px on its long side, as JPEG, with a data URL that lives and dies with the draft; its caller names the file it refuses. */
async function photoFile(chosen: File, limit: UploadLimit, unreadable: string) {
  const bitmap = await createImageBitmap(chosen).catch(() => { throw new Said(unreadable) })
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/jpeg', 0.85))
  if (!blob) throw new Said(unreadable)
  if (blob.size > limit.max_bytes) throw new Said(limit.too_large_label)
  const file = new File([blob], chosen.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' })
  const preview = await new Promise<string>((done, fail) => {
    const reader = new FileReader()
    reader.onload = () => done(String(reader.result))
    reader.onerror = () => fail(reader.error)
    reader.readAsDataURL(file)
  })
  return picked(file, preview)
}

/** Each photo made small enough to send; one that cannot be is named with its reason, and the rest are kept. */
async function photoFiles(chosen: File[], limit: UploadLimit, unreadable: string): Promise<Picked> {
  const made = await Promise.allSettled(chosen.map(file => photoFile(file, limit, unreadable)))
  return {
    files: made.flatMap(result => result.status === 'fulfilled' ? [result.value] : []),
    refused: made.flatMap((result, at) => {
      if (result.status === 'fulfilled') return []
      if (!(result.reason instanceof Said)) throw result.reason
      return [`${chosen[at]!.name}: ${result.reason.message}`]
    }),
  }
}

/** The browser's chooser, for up to `count` files: each photo made small enough to send, any other file as it is. */
function choose(kind: Parameters<Platform['pick']>[0] | 'csv', limit: UploadLimit, count = 1, unreadable?: string) {
  return new Promise<Picked>((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = kind === 'csv' ? '.csv,text/csv' : kind === 'pdf' ? 'application/pdf' : `${kind}/*`
    input.multiple = count > 1
    // The camera takes one photo; choosing several opens the library.
    if (unreadable && count === 1) input.setAttribute('capture', 'environment')
    input.addEventListener('cancel', () => resolve({ files: [], refused: [] }))
    input.addEventListener('change', () => {
      const chosen = [...input.files ?? []]
      if (unreadable) { photoFiles(chosen, limit, unreadable).then(resolve, reject); return }
      const fits = chosen.filter(file => file.size <= limit.max_bytes)
      resolve({ files: fits.map(file => picked(file, '')), refused: chosen.filter(file => file.size > limit.max_bytes).map(file => `${file.name}: ${limit.too_large_label}`) })
    })
    input.click()
  })
}

/** The page's language's platform messages: English from its manifest, another language from its catalog chunk. */
async function messages(locale: string): Promise<Readonly<Record<string, string>>> {
  if (locale === 'en') return flattenLocaleManifest((await import('../../../i18n/locales/en')).default)
  await loadPlatformCatalog(locale)
  return readPlatformCatalog(locale) as Record<string, string>
}

const sessionUser = () => (authClient.$store.atoms.session?.get() as { data?: { user?: { id?: string } } } | undefined)?.data?.user?.id

/** The browser: file inputs, web push and installing the app, Stripe's pages in this tab, the live connection and the page's first paint. */
export const platform: Platform = {
  currentLocation() {
    if (!navigator.geolocation) return Promise.reject(new Error('Geolocation is unavailable'))
    return new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ latitude: coords.latitude, longitude: coords.longitude }),
      error => error.code === error.PERMISSION_DENIED ? resolve(null) : reject(error),
      { enableHighAccuracy: true, timeout: 15000 }))
  },
  embeddingOrigin: window.location.origin,
  pick: choose,
  async pickTextFile(limit) {
    const { files, refused } = await choose('csv', limit)
    if (refused.length) throw new Said(limit.too_large_label)
    const file = files[0]?.part as File | undefined
    return file ? { name: file.name, text: await file.text() } : undefined
  },
  async videoPoster(video) {
    const { generateVideoThumbnail } = await import('../../../utils/video-thumbnail')
    return picked(await generateVideoThumbnail(video.part as File), '')
  },
  // A paste into the page carries the images copied with it, as files.
  // The images a paste or a drop carries: a clipboard's files or a drag's.
  carried: (event, limit) => photoFiles([...((event as ClipboardEvent).clipboardData ?? (event as DragEvent).dataTransfer)?.files ?? []].filter(file => file.type.startsWith('image/')), limit, limit.unreadable_label),
  device: device.device,
  subscribeDevice: device.subscribe,
  // The browser's own reading of the connection, and its online and offline events.
  connectivity: {
    subscribe(listener) {
      listener(navigator.onLine)
      const online = () => listener(true), offline = () => listener(false)
      window.addEventListener('online', online)
      window.addEventListener('offline', offline)
      return () => { window.removeEventListener('online', online); window.removeEventListener('offline', offline) }
    },
  },
  subscribeRefresh(fn) {
    refreshers.add(fn)
    let listening = true
    const stop = realtime.subscribe((signal) => {
      if (signal.kind === 'reconnect' && signal.epoch > 0) return fn()
      if (signal.kind !== 'event' || signal.event.type === 'access.changed' || !businessChanged(signal.event)) return
      const id = signal.event.event_id
      // This tab's own write is already drawn by the screen that made it; its event is known by the id that write's response named.
      afterWrites(() => { if (listening && !echoes.has(id)) fn() })
    })
    // Coming back re-reads what the screen showed before it left; the focus a page gets as it loads is not a return.
    let away = document.visibilityState === 'hidden'
    const leave = () => { away = true }
    const resume = () => { if (away && document.visibilityState === 'visible') { away = false; fn() } }
    const visibility = () => { if (document.visibilityState === 'hidden') leave(); else resume() }
    window.addEventListener('blur', leave)
    window.addEventListener('focus', resume)
    // Back online, the screen reads again rather than keeping the failure it met offline.
    const online = () => fn()
    window.addEventListener('online', online)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      listening = false
      refreshers.delete(fn)
      stop()
      window.removeEventListener('blur', leave)
      window.removeEventListener('focus', resume)
      window.removeEventListener('online', online)
      document.removeEventListener('visibilitychange', visibility)
    }
  },
  // Messages of any conversation reach the socket; this one's, a change of access and a reconnect read the thread again.
  subscribeConversation(conversationId, fn) {
    return realtime.subscribe((signal) => {
      if (signal.kind === 'reconnect' && signal.epoch > 0) fn()
      if (signal.kind !== 'event') return
      const event = signal.event
      if (event.type === 'access.changed') fn()
      else if ((event.type === 'MESSAGE_CREATE' || event.type === 'MESSAGE_UPDATE') && !event.scheduled && event.conversation_id === conversationId) {
        afterWrites(() => { if (!echoes.has(event.event_id)) fn() })
      }
    })
  },
  changed(scope) {
    if (scope && documents) documents = Object.fromEntries(Object.entries(documents).filter(([path]) => !affectedDocument(scope, path)))
    echoes = new Set(announced.splice(0))
  },
  async printItinerary(itinerary) {
    const locale = document.documentElement.lang || 'en'
    const [{ printItinerary }, catalog] = await Promise.all([import('./web/actions'), messages(locale)])
    await printItinerary(itinerary, catalog, locale)
  },
  billing: organization => ({
    startCheckout: async (plan, returnTo) => { await (await import('./web/actions')).startOrganizationCheckout(api, organization(), plan, returnTo); return undefined },
    restoreSubscription: async () => { await authClient.subscription.restore({ referenceId: organization().id, customerType: 'organization' }, { throw: true }) },
    openBillingPortal: async () => (await import('./web/actions')).openBillingPortal(organization().id),
  }),
  // A full load: nothing of the signed-out account's screens, sockets or push subscription stays in the page.
  async ended(destination) {
    await device.forget()
    window.location.assign(destination)
  },
  // The server reads the page again for the session that now holds it.
  async land(to) { window.location.assign(to) },
  async entered(_slug, target) { window.location.assign(buildPostLoginUrl(target)) },
  async openExternal(url) { window.open(url, '_blank', 'noopener,noreferrer') },
  extras: () => ({
    clipboard: { write: text => navigator.clipboard.writeText(text) },
    install: device.install,
    async download(filename, source) {
      const text = 'text' in source ? source.text : await send(source.path, 'GET', undefined, false)
      if (typeof text !== 'string') throw new Error(`${filename} could not be downloaded.`)
      const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      link.click()
      URL.revokeObjectURL(url)
    },
    appearance: services.appearance,
    suggestedReplies: {
      read: () => services.suggestedReplies(sessionUser(), organizationId).read(),
      write: value => services.suggestedReplies(sessionUser(), organizationId).write(value),
    },
    organizationCreated: (id) => { void services.trackOrganizationCreated(id) },
  }),
  useShell({ pathname, url, levels, organizationId: business, userId, sessionId }) {
    organizationId = business
    workspaceSlug = dashboardOrganizationSlug(pathname)
    useEffect(() => { realtime.scope(socketPath(pathname, userId, sessionId === undefined), userId) }, [pathname, userId, sessionId])
    useEffect(() => { unread.scope(userId, business, pathname) }, [userId, business, pathname])
    // Like the app on launch: a browser already receiving push registers with this session.
    useEffect(() => { void device.resume() }, [sessionId])
    useEffect(() => { services.setUserId(userId ?? null) }, [userId])
    // Billing resumes signed in: honor the analytics choice made while signed out.
    useEffect(() => { void reconcileAnalyticsConsent() }, [])
    // Which screen of a business was opened, and at which of its tabs.
    const level = levels.at(-1)
    const tab = new URLSearchParams(url.split('?')[1]).get('tab')
    const section = level && level.org !== null && business ? `${level.id}${tab ? `:${tab}` : ''}` : null
    useEffect(() => {
      if (section && business) void services.trackDashboardVisited(section, business)
    }, [section, business])
    // An inbox reads again when a conversation of its mailbox changes; the conversation the reader has just left closes for its list.
    useEffect(() => realtime.subscribe((signal) => {
      if (signal.kind !== 'event' || !levels.some(level => level.tab === 'messages')) return
      const event = signal.event
      const slug = dashboardOrganizationSlug(pathname)
      if (slug && event.organization_id !== business) return
      if ('scheduled' in event && event.scheduled) return
      if ((event.type === 'CONVERSATION_LEAVE' || event.type === 'MESSAGE_ACK') && event.user_id !== userId) return
      if (event.type !== 'access.changed' && event.type !== 'CONVERSATION_LEAVE' && !('conversation_id' in event)) return
      // The open conversation and the mailbox list it was opened from are levels of the route table, whichever mailbox that is.
      const open = levels.findIndex(level => level.id === CONVERSATION_LEVEL_ID || level.id === 'account-message')
      if (event.type === 'CONVERSATION_LEAVE' && open > 0 && decodeURIComponent(levels[open]!.path.split('/').at(-1)!) === event.conversation_id) {
        router.replace((levels[open - 1]!.path + (url.includes('?') ? url.slice(url.indexOf('?')) : '')) as Href)
      }
      afterWrites(() => { if (!echoes.has(event.event_id)) refresh() })
    }), [pathname, url, levels, business, userId])
    const shownUnread = useSyncExternalStore(unread.subscribe, unread.value)
    const colorScheme = useSyncExternalStore(services.followAppearance, services.colorScheme)
    return { unread: shownUnread, colorScheme, initialDocuments: arrive(url, sessionId), loaded: document => unread.loaded(document.has_unread) }
  },
}
