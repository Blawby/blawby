import { Linking, Platform as System } from 'react-native'
import { uuid } from 'expo'
import { Blob as ExpoBlob } from 'expo-blob'
import type { UnreadMailboxes } from '../../../shared/unread-mailboxes'
import type { Href, ImperativeRouter, NavigationState } from 'expo-router'
import { useIsNavigating } from 'expo-router/build/global-state/useIsNavigating'
import { resolveHref } from 'expo-router/build/link/href'
import { handRouteDraft, Said, type CameraPhotoErrors, type DashboardHost, type ShellProps } from '@blawby/dashboard/host'
import { shownDashboardLevels, widthNow } from '@blawby/dashboard/native'
import { buildLoginUrl } from '../../../shared/auth/return-target'
import type { PhotoUploadLimit, UploadLimit } from '../../../shared/catalog-screen'
import { CONVERSATION_LEVEL_ID, resolveDashboardLevels, screenAddress as paneAddress, type DashboardLevel } from '../../../shared/dashboard-route'
import { nativeInvitationRoute, validInvitationId } from '../app/+native-intent'
import { api, endSession, send } from './api'
import { apiBaseUrl, authClient } from './auth'
import { reportExpoError } from './error-report'
import { platform } from './platform'
import { readWorkspaces } from './workspace'

/** A file chosen on this device: `part` is what a form posts, `preview` a URL the device can draw. */
export interface PickedFile { name: string; part: Blob; preview: string; bytes(): Promise<Uint8Array> }
/** The files a picker could use, and one sentence naming each it could not. */
export interface Picked { files: PickedFile[]; refused: string[] }

/** What the shell of one dashboard URL is drawn for. */
export interface ShellState {
  pathname: string
  url: string
  levels: readonly DashboardLevel[]
  /** The workspace's business, null in the reader's own. */
  organizationId: string | null
  workspaceReady: boolean
  /** Which mailboxes the read that opened the shell found something unread in. */
  mailboxes: UnreadMailboxes | undefined
  userId: string | undefined
  sessionId: string | undefined
  /** The apps have pushed another screen over this one; the browser has one screen. */
  covered: boolean
  dismiss(to: string): void
}

/** The one file a single pick chose, or nothing when it was cancelled; a file it could not use is its error. */
const one = (picked: Picked) => { if (picked.refused.length) throw new Said(picked.refused.join(' ')); return picked.files[0] }
const photos = (picked: Picked) => ({ photos: picked.files.map(file => ({ name: file.name, preview: file.preview, file })), refused: picked.refused })

/** What differs between the apps and the browser: their pickers, notifications, Stripe's pages, where a session change lands, and what the shell reads live. */
export interface Platform {
  embeddingOrigin?: string
  /** The device's file chooser; `photo` makes each image small enough to send. Nothing chosen resolves none. */
  pick(kind: 'image' | 'video' | 'pdf', limit: UploadLimit, count?: number, unreadable?: string): Promise<Picked>
  pickTextFile: NonNullable<DashboardHost['pickTextFile']>
  capturePhoto?(limit: PhotoUploadLimit, errors: CameraPhotoErrors): Promise<Picked>
  videoPoster?(video: PickedFile): Promise<PickedFile>
  /** The images a paste event carries, up to `count`, each made small enough to send, where the device pastes files. */
  carried?(event: unknown, limit: PhotoUploadLimit): Promise<Picked>
  currentLocation: NonNullable<DashboardHost['currentLocation']>
  device: DashboardHost['device']
  subscribeDevice: DashboardHost['subscribeDevice']
  subscribeRefresh: DashboardHost['subscribeRefresh']
  connectivity: NonNullable<DashboardHost['connectivity']>
  subscribeConversation: NonNullable<DashboardHost['subscribeConversation']>
  /** A screen saved a change other screens may show. */
  changed: NonNullable<DashboardHost['changed']>
  printItinerary: NonNullable<DashboardHost['printItinerary']>
  billing(organization: () => { id: string; slug: string }): NonNullable<DashboardHost['billing']>
  authorize?: NonNullable<DashboardHost['account']>['authorize']
  /** The session ended (signed out, account deleted, signing in again); `destination` is the browser's next page. */
  ended(destination: string): Promise<void>
  /** Who is signed in, or in which business, changed: open `to` for that session. */
  land(to: string, router: ImperativeRouter): Promise<void>
  openExternal(url: string): Promise<void>
  extras(scope: Pick<ShellState, 'userId' | 'organizationId'>): Pick<DashboardHost, 'clipboard' | 'shareLink' | 'install' | 'download' | 'appearance' | 'suggestedReplies' | 'organizationCreated'>
  /** The shell's live state on this device: the Messages dot, the colour scheme and the documents the page arrived with. */
  /** A business the reader entered (`enter_organization`): its start, or the plan's checkout where the device sells one. */
  entered(slug: string, target: { plan?: string; redirect?: string }, router: ImperativeRouter): Promise<void>
  useShell(state: ShellState): Pick<ShellProps, 'unread' | 'colorScheme' | 'initialDocuments'> & { answered: NonNullable<DashboardHost['answered']> }
}

const form = (fields: Record<string, string>) => {
  const body = new FormData()
  for (const [key, value] of Object.entries(fields)) body.append(key, value)
  return body
}

/** A dashboard screen's address from its route's params, as the screen draws it: its path and its query. */
export function dashboardAddress(name: string, params: Readonly<Record<string, unknown>>) {
  const { scope, ...rest } = params
  if (typeof scope !== 'string' || !scope) throw new Error('Dashboard route has no scope')
  const pathParams: Record<string, string | string[]> = { scope }
  if (name === '[scope]/[...path]') {
    const path = [rest.path].flat()
    if (!path.length || !path.every(part => typeof part === 'string')) throw new Error('Dashboard route has no path')
    pathParams.path = path
  }
  const pathname = resolveHref({ pathname: '/dashboard/' + name.replace(/\/index$/, ''), params: pathParams } as Href)
  const query = Object.entries(rest).filter((entry): entry is [string, string] =>
    entry[0] !== '#' && !Object.hasOwn(pathParams, entry[0]) && typeof entry[1] === 'string')
  return pathname + (query.length ? '?' + new URLSearchParams(query) : '')
}
export function screenAddress(address: string) {
  const url = new URL(address, 'https://blawby.invalid')
  url.searchParams.sort()
  return url.pathname + url.search
}
/** What is written on a screen and not saved. The screen gives `settle`, asked before anything takes the reader from it; the router gives `release`, which lets it go. */
export function createWriting() {
  let settle: ((to: string | undefined) => Promise<boolean>) | undefined
  let asked: symbol | undefined
  const watchers = new Set<() => void>()
  return {
    release: undefined as (() => void) | undefined,
    held: () => settle !== undefined,
    subscribe(watcher: () => void) { watchers.add(watcher); return () => { watchers.delete(watcher) } },
    hold(next: typeof settle) {
      settle = next
      asked = undefined
      for (const watcher of watchers) watcher()
    },
    /** Whether the reader may go. While the screen is still settling one way out, another waits for the reader to choose it again. */
    async leaves(to: string | undefined, resume?: () => void) {
      if (settle) {
        if (asked) return false
        const mine = asked = Symbol()
        try { if (!await settle(to)) return false } finally { if (asked === mine) asked = undefined }
      }
      resume?.()
      return true
    },
  }
}
type StackRoute = NavigationState['routes'][number]

export function dashboardVisitAddress(route: Pick<StackRoute, 'name' | 'params'> | undefined) {
  return route?.name.startsWith('[scope]/') ? dashboardAddress(route.name, { ...route.params }) : undefined
}

function sheetBackdrop(address: string) {
  const levels = resolveDashboardLevels(address)
  const leaf = levels.at(-1)
  // Ordinary leaves keep their responsive panes within the route. Sheets and fixed-width panels can reuse the prior visit.
  if (!leaf?.sheet && !leaf?.aside) return undefined
  const parent = levels.at(-2)
  return leaf.over ?? (parent && paneAddress(parent.path, new URL(address, 'https://blawby.invalid').searchParams, leaf.query))
}

function sameTodayView(shown: URLSearchParams, asked: URLSearchParams) {
  return shown.get('category') === asked.get('category') && (shown.get('range') ?? 'today') === (asked.get('range') ?? 'today')
}

function matchesVisit(address: string, to: string) {
  const asked = new URL(to, 'https://blawby.invalid')
  const shown = new URL(address, asked.origin)
  if (shown.pathname !== asked.pathname || shown.searchParams.get('editMode') !== asked.searchParams.get('editMode')) return false
  // An open search with the text cleared must not restore a visit with the previous query.
  if (asked.searchParams.get('search') === '1' && shown.searchParams.get('q') !== asked.searchParams.get('q')) return false
  // Today, Upcoming and their category views share a path but have separate visits.
  if (resolveDashboardLevels(to).at(-1)?.id === 'today') {
    if (!sameTodayView(shown.searchParams, asked.searchParams)) return false
    asked.searchParams.delete('range')
  }
  // All Homes carries the grid's opening `from` as `date` when `from` becomes the night selection.
  if (asked.searchParams.has('date') && !shown.searchParams.has('date') && shown.searchParams.has('from') && resolveDashboardLevels(to).at(-1)?.screen === 'business_calendar') {
    shown.searchParams.set('date', shown.searchParams.get('from')!)
  }
  return [...asked.searchParams].every(([key, value]) => shown.searchParams.get(key) === value)
}

function pairedReservation(address: string) {
  const levels = resolveDashboardLevels(address)
  const reservation = levels.at(-1)
  const thread = levels.at(-2)
  if (reservation?.id === 'booking-details' && reservation.beside && thread?.id === CONVERSATION_LEVEL_ID) {
    return { reservation, thread: paneAddress(thread.path, new URL(address, 'https://blawby.invalid').searchParams, reservation.query) }
  }
}

/** A full reservation visit over the paired visit that already owns its conversation. */
export function reservationOpener({ index, routes }: NavigationState) {
  const params = routes[index - 1]?.params
  if (!params || !('pane' in params) || params.pane !== 'beside') return
  const previous = dashboardVisitAddress(routes[index - 1])
  const current = dashboardVisitAddress(routes[index])
  if (previous && current && matchesVisit(previous, current) && !new URL(current, 'https://blawby.invalid').searchParams.has('pane')) {
    return pairedReservation(previous)
  }
}

/** The preceding visit supplies the backdrop if it draws the parent, including a previous step over that same parent. */
export function sheetOpener(previous: Pick<StackRoute, 'name' | 'params'> | undefined, address: string) {
  const to = sheetBackdrop(address)
  const before = dashboardVisitAddress(previous)
  if (!to || !before) return undefined
  if (matchesVisit(before, to)) return 'parent'
  const backdrop = sheetBackdrop(before)
  return backdrop && screenAddress(backdrop) === screenAddress(to) ? 'step' : undefined
}

/** An inbox panel replaces the selected conversation. Restore its exact visit, including filters and any paired reservation. */
function inboxOpener({ index, routes }: NavigationState, to: string) {
  const active = dashboardVisitAddress(routes[index])
  if (!active || !widthNow('lg')) return -1
  const levels = resolveDashboardLevels(active)
  if (!levels.at(-1)?.aside || levels.at(-2)?.id !== 'organization-messages' || sheetBackdrop(active) !== to) return -1
  for (let at = index - 1; at >= 0; at--) {
    if (sheetOpener(routes[at], active) === 'step') continue
    const before = dashboardVisitAddress(routes[at])
    if (!before || sheetBackdrop(before)) break
    const { search } = new URL(before, 'https://blawby.invalid')
    const [inbox, thread] = resolveDashboardLevels(before)
    return inbox && thread?.id === CONVERSATION_LEVEL_ID && matchesVisit(inbox.path + search, to) ? at : -1
  }
  return -1
}

/** The Menu immediately below the native Account settings flow. */
export function accountMenuOpener({ index, routes }: Pick<NavigationState, 'index' | 'routes'>) {
  for (let at = index; at > 0; at--) {
    const url = dashboardVisitAddress(routes[at])
    if (!url || !resolveDashboardLevels(url).some(level => level.id === 'account-profile')) break
    if (routes[at - 1]?.name === '[scope]/menu') return at - 1
  }
  return -1
}
/** The place in `under`, the screens under a record, of the one it was opened over; its own forms are not it. */
function openedOver(under: readonly StackRoute[], record: string) {
  const at = under.findLastIndex(route => { const path = dashboardVisitAddress(route)?.split('?')[0]; return path !== record && !path?.startsWith(record + '/') })
  return at >= 0 && dashboardVisitAddress(under[at]!) ? at : -1
}
/** A standalone record lights the tab of its opener, or its declared tab when it has no opener. */
export function openerTab(routes: readonly StackRoute[], key: string, levels: readonly DashboardLevel[]): string | undefined {
  let at = routes.findIndex(route => route.key === key)
  let shown = levels
  while (at >= 0 && shown[0]?.org === levels[0]?.org) {
    const root = shown[0]
    if (root?.column !== 'record' || root.back === undefined) return root?.tab
    at = openedOver(routes.slice(0, at), root.path)
    const opener = at >= 0 ? routes[at] : undefined
    const address = opener && dashboardVisitAddress(opener)
    if (address === undefined) return root.tab
    shown = shownDashboardLevels(address)
  }
}

/**
 * Back and Close return to a prior visit when one matches, or put `to` in this visit's place. A paired reservation can close within its thread's
 * visit. A standalone `record` goes back to the screen it was opened over, as the device's own Back does.
 */
export function dismiss(router: ImperativeRouter, state: NavigationState, to: string, record?: string) {
  if (!to.startsWith('/dashboard/')) throw new Error('Invalid dashboard destination')
  const { index, routes } = state
  const under = routes.slice(0, index)
  const active = routes[index]
  const pairOpener = System.OS !== 'web' && reservationOpener(state)
  if (pairOpener && matchesVisit(pairOpener.thread, to)) return router.dismiss()
  const opener = record !== undefined ? openedOver(under, record)
    : System.OS !== 'web' && /^\/dashboard\/[^/?]+\/menu(?:\?|$)/.test(to) ? accountMenuOpener(state) : inboxOpener(state, to)
  const destination = opener >= 0 ? opener : under.findLastIndex(route => {
    const address = dashboardVisitAddress(route)
    return address !== undefined && matchesVisit(address, to)
  })
  // Pop to the visit itself, with its filters and state, even when multiple visits share its address.
  if (destination >= 0) return router.dismiss(index - destination)
  if (System.OS !== 'web' && index > 0 && widthNow('lg') && active?.name === '[scope]/[...path]') {
    // The conversation is already visible. Close its reservation without remounting the composer.
    const address = dashboardVisitAddress(active)
    const pair = address && pairedReservation(address)
    const params = active.params
    if (pair && screenAddress(pair.thread) === screenAddress(to) && params && 'path' in params && Array.isArray(params.path)) {
      return router.setParams({ path: params.path.slice(0, -2), pane: undefined })
    }
  }
  router.replace(to as Href)
}

/** A workspace's device, account and navigation adapters, shared across its visits. */
export function createHost(router: ImperativeRouter, context: Pick<ShellState, 'userId' | 'organizationId'> & { org: string | null; here: { readonly current: { path: string; query: Record<string, string> } }; stack: { readonly current: NavigationState }; writing: ReturnType<typeof createWriting> }): DashboardHost {
  const land = (to: string) => platform.land(to, router)
  const open = (to: string, replace = false) => {
    if (!replace) {
      const { routes, index } = context.stack.current
      const active = dashboardVisitAddress(routes[index])
      if (System.OS === 'web' || active === undefined || screenAddress(active) !== screenAddress(to)) router.push(to as Href)
      return
    }
    if (System.OS !== 'web') {
      const target = new URL(to, apiBaseUrl)
      const path = target.pathname
      const { routes, index } = context.stack.current
      // A form names its parent without the filters the reader opened it with.
      if (context.here.current.path.startsWith(path + '/')) return dismiss(router, context.stack.current, to)
      // Keep the focused search field and scrolled filters mounted as the query changes.
      const active = dashboardVisitAddress(routes[index])
      if (path === context.here.current.path && active?.split('?')[0] === path) {
        const id = resolveDashboardLevels(to).at(-1)?.id
        if (id === 'organization-tasks' || (id === 'today' && target.searchParams.has('category') &&
          sameTodayView(new URL(active, apiBaseUrl).searchParams, target.searchParams))) return router.navigate(to as Href)
      }
    }
    router.replace(to as Href)
  }
  const organization = () => {
    if (!context.org || !context.organizationId) throw new Error('Organization context is unavailable')
    return { id: context.organizationId, slug: context.org }
  }
  // A provider returns to the screen it was opened from, without the outcome of an earlier return.
  const callback = () => {
    const { path, query } = context.here.current
    const returned = Object.entries(query).filter(([key]) => !['account_id', 'error', 'error_description', 'cookie'].includes(key))
    return path + (returned.length ? '?' + new URLSearchParams(returned) : '')
  }
  const link = (provider: string, scopes: readonly string[], additionalParams: Record<string, string> | undefined, returnPath: string, loginHint?: string) =>
    authClient.linkSocial({ provider, scopes: [...scopes], callbackURL: returnPath, errorCallbackURL: returnPath, additionalParams, loginHint }, { throw: true })
  // iOS delivers the callback to the auth session. The Expo auth plugin consumes it without returning the link result.
  const linkIOSCalendar = async (integration: 'google-calendar' | 'personal-calendar', authorizationPath: string, accountId?: string) => {
    const returnPath = callback()
    const session = () => authClient.$store.atoms.session.get().data?.session.id
    const sessionId = session()
    const checkContext = () => {
      if (!sessionId || session() !== sessionId || callback() !== returnPath) throw new Error('The calendar connection screen or session changed')
    }
    checkContext()
    const attempt = uuid.v4()
    const endpoint = new URL(authorizationPath, apiBaseUrl)
    if (endpoint.origin !== new URL(apiBaseUrl).origin || endpoint.pathname !== '/api/dashboard/connection-authorization' || !endpoint.searchParams.get('org')) {
      throw new Error('The calendar connection workspace is unavailable')
    }
    const result = await api(authorizationPath, 'POST', {
      integration, attempt, ...(accountId === undefined ? {} : { account_id: accountId }),
    }) as { authorization_url: string }
    const authorization = new URL(result.authorization_url)
    if (authorization.origin !== endpoint.origin || authorization.pathname !== endpoint.pathname
      || authorization.searchParams.get('integration') !== integration || authorization.searchParams.get('attempt') !== attempt) {
      throw new Error('Invalid calendar authorization address')
    }
    const authorize = platform.authorize
    if (!authorize) throw new Error('The iOS authorization browser is unavailable')
    checkContext()
    const redirect = `krabiclaw://connections/${integration}`
    const returned = await authorize(authorization.href, redirect)
    if (returned === undefined) return
    checkContext()
    const outcome = new URL(returned)
    const [returnedAttempt, extraAttempt] = outcome.searchParams.getAll('attempt')
    if (`${outcome.protocol}//${outcome.host}${outcome.pathname}` !== redirect || returnedAttempt !== attempt || extraAttempt !== undefined) {
      throw new Error('Invalid calendar authorization return')
    }
    const destination = new URL(returnPath, apiBaseUrl)
    const error = outcome.searchParams.get('error')
    if (error) {
      destination.searchParams.set('error', error)
    } else {
      const [linkedAccount, extraAccount] = outcome.searchParams.getAll('account_id')
      if (!linkedAccount || extraAccount !== undefined) throw new Error('The calendar authorization did not return one linked account')
      destination.searchParams.set('account_id', linkedAccount)
    }
    open(destination.pathname + destination.search, true)
  }
  return {
    apiBaseUrl,
    organizationId: context.organizationId,
    reportError: (error, reason) => reportExpoError(error, reason, context.here.current.path),
    ...platform.embeddingOrigin && { embeddingOrigin: platform.embeddingOrigin },
    async request(path, method, body, signal, priority) {
      const accept = path === '/api/auth/organization/accept-invitation'
      const decline = path === '/api/auth/organization/reject-invitation'
      if (System.OS === 'web' || method !== 'POST' || (!accept && !decline)) return api(path, method, body, signal, priority)
      const invitationId = body?.invitationId
      if (typeof invitationId !== 'string' || !invitationId) throw new Error('Choose an invitation')
      if (decline) return authClient.organization.rejectInvitation({ invitationId }, { throw: true, signal })
      const answer = await authClient.organization.acceptInvitation({ invitationId }, { throw: true, signal })
      await readWorkspaces('joined')
      return answer
    },
    useNavigating: useIsNavigating,
    async dismiss(to, record) {
      if (await context.writing.leaves(to, context.writing.release)) dismiss(router, context.stack.current, to, record)
    },
    async openRoute(action) {
      if (action.presentation === 'external') {
        const url = new URL(action.to, apiBaseUrl)
        if (url.protocol === 'tel:') await Linking.openURL(url.href)
        else if (url.protocol === 'https:') await platform.openExternal(url.href)
        else throw new Error('Invalid destination')
        return
      }
      if (!action.to.startsWith('/dashboard/')) throw new Error('Invalid dashboard destination')
      if (!await context.writing.leaves(action.to, action.replace ? context.writing.release : undefined)) { action.onCancelled?.(); return }
      if (System.OS !== 'web' && action.replace && context.here.current.path.startsWith('/dashboard/account/invitations/')) {
        await land(action.to)
        return
      }
      // A card's written message goes with this navigation to the conversation it opens.
      handRouteDraft(action.to, action.draft)
      open(action.to, action.replace)
    },
    holdWriting: context.writing.hold,
    currentLocation: platform.currentLocation,
    device: platform.device,
    subscribeDevice: platform.subscribeDevice,
    subscribeRefresh: platform.subscribeRefresh,
    connectivity: platform.connectivity,
    subscribeConversation: platform.subscribeConversation,
    changed(scope) {
      platform.changed(scope)
      if (scope?.kind !== 'stay-nights') void readWorkspaces()
    },
    printItinerary: platform.printItinerary,
    ...platform.extras(context),
    pickTextFile: platform.pickTextFile,
    async upload(path, field, limit, accept = 'image', fields = {}) {
      const file = one(await platform.pick(accept, limit))
      if (!file) return undefined
      const body = form(fields)
      body.append(field, file.part, file.name)
      return await send(path, 'POST', body, false)
    },
    async uploadVideo(path, videoLimit, posterLimit) {
      const video = one(await platform.pick('video', videoLimit))
      if (!video) return undefined
      const poster = platform.videoPoster ? await platform.videoPoster(video) : one(await platform.pick('image', posterLimit))
      if (!poster) return undefined
      if (poster.part.size > posterLimit.max_bytes) throw new Said(posterLimit.too_large_label)
      const body = new FormData()
      body.append('video', video.part, video.name)
      body.append('thumbnail', poster.part, poster.name)
      return await send(path, 'POST', body, false)
    },
    photos: {
      pick: async (limit, count) => photos(await platform.pick('image', limit, count, limit.unreadable_label)),
      ...platform.capturePhoto && { capture: async (limit: PhotoUploadLimit, errors: CameraPhotoErrors) => photos(await platform.capturePhoto!(limit, errors)) },
      ...platform.carried && { carried: async (event: unknown, limit: PhotoUploadLimit) => photos(await platform.carried!(event, limit)) },
      post(path, fields, files) {
        const body = form(fields)
        for (const [field, photo] of files) body.append(field, (photo.file as PickedFile).part, photo.name)
        return send(path, 'POST', body, false)
      },
    },
    pdf: {
      async pick(limit) {
        const file = one(await platform.pick('pdf', limit))
        return file && { name: file.name, bytes: await file.bytes() }
      },
      post(path, files, fields) {
        const body = form(fields)
        // Expo's native multipart encoder takes the filename from the part. Browsers use the third argument.
        for (const file of 'bytes' in files ? [files] : files) {
          const pdf = Object.assign(new ExpoBlob([file.bytes], { type: 'application/pdf' }), { name: file.name })
          // Expo declares bytes() with ArrayBufferLike even though it returns a copy backed by ArrayBuffer.
          body.append('file', pdf as Blob, file.name)
        }
        return send(path, 'POST', body, false)
      },
    },
    account: {
      // The next sign-in opens that person's own start, not the screen the last one left.
      signOut: () => endSession(() => authClient.signOut(undefined, { throw: true }), () => platform.ended('/login')),
      deleteAccount: password => endSession(() => authClient.deleteUser(password ? { password } : {}, { throw: true }), () => platform.ended('/')),
      deleteWorkspace: async (organizationId) => { await authClient.organization.delete({ organizationId }, { throw: true }) },
      refreshSession: async () => {
        const { error } = await authClient.getSession({ query: { disableCookieCache: true } })
        if (error) throw new Error(error.message || 'Your session could not be refreshed.')
      },
      revokeSession: async (token) => { await authClient.revokeSession({ token }, { throw: true }) },
      linkProvider: async (provider, returnPath) => { await link(provider, [], undefined, returnPath) },
      connectIntegration: async (provider, scopes, params, returnPath) => { await link(provider, scopes, params, returnPath) },
      connectCalendar: async (calendar) => {
        const linkedAccountId = calendar.integration === 'personal-calendar' ? calendar.accountId : undefined
        if (System.OS === 'ios') return linkIOSCalendar(calendar.integration, calendar.authorizationPath, linkedAccountId)
        const scopes = calendar.integration === 'google-calendar' ? calendar.scopes : (await import('../../../shared/member-scheduling')).MEMBER_BUSY_SCOPES
        let loginHint: string | undefined
        if (linkedAccountId) {
          const { data, error } = await authClient.listAccounts()
          if (error) throw new Error(error.message || 'Your linked accounts could not be read.')
          loginHint = data?.find(account => account.id === linkedAccountId && account.providerId === 'google')?.accountId
          if (!loginHint) throw new Error('The selected account is no longer linked. Connect that account again in Account settings.')
        }
        await link('google', scopes, { access_type: 'offline', prompt: 'consent select_account' }, callback(), loginHint)
      },
      // With a business named, Better Auth makes it the impersonated session's active organization, which it refuses unless the person belongs to
      // it; refused, the impersonation is stopped rather than left open on some other business.
      impersonate: async (userId, organizationId) => {
        await authClient.admin.impersonateUser({ userId }, { throw: true })
        if (!organizationId) { await land('/dashboard/account'); return }
        const active = await authClient.organization.setActive({ organizationId })
        if (active.error || !active.data) {
          await authClient.admin.stopImpersonating({}, { throw: true })
          throw new Error(active.error?.message ?? 'This person cannot open that organization.')
        }
        await land(`/dashboard/${encodeURIComponent(active.data.slug)}`)
      },
      stopImpersonating: async () => {
        await authClient.admin.stopImpersonating({}, { throw: true })
        await land('/dashboard/account')
      },
      reauthenticate: async (returnPath) => {
        const invitePrefix = '/accept-invitation/'
        const invitationId = System.OS !== 'web' && returnPath.startsWith(invitePrefix) ? returnPath.slice(invitePrefix.length) : null
        if (invitationId !== null && !validInvitationId(invitationId)) throw new Error('Choose an invitation')
        await endSession(() => authClient.signOut(undefined, { throw: true }), async () => {
          if (invitationId === null) await platform.ended(buildLoginUrl({ redirect: returnPath }))
          else await land(nativeInvitationRoute(invitationId))
        })
      },
      ...platform.authorize && { authorize: platform.authorize },
      navigate: async (to) => {
        if (/^https?:/.test(to)) await platform.openExternal(to)
        else open(to)
      },
      image: () => authClient.$store.atoms.session?.get().data?.user?.image ?? null,
      switchWorkspace: async (organizationId, to) => {
        await authClient.organization.setActive({ organizationId }, { throw: true })
        await land(to)
      },
      enterOrganization: async (organizationId, target) => {
        const active = await authClient.organization.setActive({ organizationId }, { throw: true })
        await platform.entered(active.slug, target, router)
      },
    },
    billing: platform.billing(organization),
  }
}
