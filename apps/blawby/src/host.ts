import { Linking, Platform as System } from 'react-native'
import type { Href } from 'expo-router'
import { useIsNavigating } from 'expo-router/build/global-state/useIsNavigating'
import { router } from 'expo-router/build/imperative-api'
import { handRouteDraft, Said, type CameraPhotoErrors, type DashboardHost, type ShellProps } from '@blawby/dashboard/host'
import { shownDashboardLevels } from '@blawby/dashboard/native'
import { buildLoginUrl } from '../../../shared/auth/return-target'
import type { PhotoUploadLimit, UploadLimit } from '../../../shared/catalog-screen'
import { isLeafLevel, resolveDashboardLevels, type DashboardLevel } from '../../../shared/dashboard-route'
import { nativeInvitationRoute, validInvitationId } from '../app/+native-intent'
import { api, send } from './api'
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
  land(to: string): Promise<void>
  openExternal(url: string): Promise<void>
  extras(scope: Pick<ShellState, 'userId' | 'organizationId'>): Pick<DashboardHost, 'clipboard' | 'shareLink' | 'install' | 'download' | 'appearance' | 'suggestedReplies' | 'organizationCreated'>
  /** The shell's live state on this device: the Messages dot, the colour scheme and the documents the page arrived with. */
  /** A business the reader entered (`enter_organization`): its start, or the plan's checkout where the device sells one. */
  entered(slug: string, target: { plan?: string; redirect?: string }): Promise<void>
  useShell(state: ShellState): Pick<ShellProps, 'unread' | 'colorScheme' | 'initialDocuments'> & { loaded: NonNullable<DashboardHost['loaded']> }
}

const form = (fields: Record<string, string>) => {
  const body = new FormData()
  for (const [key, value] of Object.entries(fields)) body.append(key, value)
  return body
}

/**
 * The host of one business's dashboard (or the account's): the device's adapters, Better Auth's account calls and the navigation its screens ask
 * for. It reads the address the reader is at when a call needs it (`here`), so moving between that business's screens keeps the same host.
 */
/** A dashboard screen's address from its route's params, as the screen draws it: its path and its query. */
export function dashboardAddress(params: Readonly<Record<string, unknown>>) {
  const { path, ...rest } = params
  const query = Object.entries(rest).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  return '/dashboard/' + [path].flat().filter((part): part is string => typeof part === 'string').map(encodeURIComponent).join('/') + (query.length ? '?' + new URLSearchParams(query) : '')
}
/** Whether the screen at `address` is the one `to` names. It may hold more than `to` says, such as the words its list was searched for, but not an editor open in it. */
const isScreen = (address: string, to: string) => {
  const shown = new URL(address, 'https://blawby.invalid'), asked = new URL(to, 'https://blawby.invalid')
  return shown.pathname === asked.pathname && shown.searchParams.get('editMode') === asked.searchParams.get('editMode') && [...asked.searchParams].every(([key, value]) => shown.searchParams.get(key) === value)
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
    async leaves(to: string | undefined) {
      if (settle) {
        if (asked) return false
        const mine = asked = Symbol()
        try { if (!await settle(to)) return false } finally { if (asked === mine) asked = undefined }
      }
      this.release?.()
      return true
    },
  }
}
type StackRoute = { key: string; name: string; params?: object; state?: object }
type StackState = { key: string; index: number; routes: readonly StackRoute[] }
/** The navigation a dashboard screen draws in: the apps' stack of screens, and the browser's visits, whose one screen stands above their navigator. */
type StackAction = { type: 'POP'; payload: { count: number }; target: string; source: string } | { type: 'REPLACE_PARAMS'; payload: { params: object }; target: string; source: string }
interface Stack { getState(): StackState | undefined; dispatch(action: StackAction): void }

/** The panes of an address without the sheet that ends it, and whether one does. */
function underSheet(address: string) {
  const levels = resolveDashboardLevels(address)
  const end = levels.length - 1
  const sheet = end >= 0 && (isLeafLevel(levels, end) || levels[end]!.sheet === true)
  return { panes: sheet ? levels.slice(0, -1) : levels, sheet }
}
/**
 * Whether `to` only opens, changes or closes the sheet over the screen at `from`. The apps then draw it on this screen, as the browser does:
 * the screen under the sheet stays the one the reader was on, with what it holds, instead of a second copy of it on a pushed screen.
 */
export function sheetOnly(from: string, to: string) {
  const before = underSheet(from), after = underSheet(to)
  return (before.sheet || after.sheet) && before.panes.length === after.panes.length
    && before.panes.every((pane, at) => pane.path === after.panes[at]!.path && pane.documentPath === after.panes[at]!.documentPath)
}
/** The route params of a dashboard address, as `dashboardAddress` reads them back. */
const paramsOf = (to: string) => {
  const url = new URL(to, 'https://blawby.invalid')
  return { path: url.pathname.split('/').slice(2).filter(Boolean).map(decodeURIComponent), ...Object.fromEntries(url.searchParams) }
}

const addressOf = (route: StackRoute) => route.name === 'dashboard/[...path]' ? dashboardAddress({ ...route.params }) : undefined
function visits(stack: Stack): StackState {
  let state = stack.getState()
  while (state && !state.routes.some(route => addressOf(route))) state = state.routes[state.index]?.state as StackState | undefined
  if (!state) throw new Error('This screen is in no stack')
  return state
}
/** The place in `under`, the screens under a record, of the one it was opened over; its own forms are not it. */
function openedOver(under: readonly StackRoute[], record: string) {
  const at = under.findLastIndex(route => { const path = addressOf(route)?.split('?')[0]; return path !== record && !path?.startsWith(record + '/') })
  return at >= 0 && addressOf(under[at]!) ? at : -1
}
/** Opens, changes or closes the sheet over the screen on top in place, when that is all `to` does. */
function sheetHere(stack: Stack, to: string) {
  if (System.OS === 'web') return false
  const { key, index, routes } = visits(stack)
  const here = addressOf(routes[index]!)
  if (here === undefined || !sheetOnly(here, to)) return false
  stack.dispatch({ type: 'REPLACE_PARAMS', payload: { params: paramsOf(to) }, target: key, source: routes[index]!.key })
  return true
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
    const address = opener && addressOf(opener)
    if (address === undefined) return root.tab
    shown = shownDashboardLevels(address)
  }
}

/**
 * Back and Close, in the browser and the apps, go back to `to` as it was left when the reader came from it, and put it in this screen's place
 * otherwise. Every dashboard address is one route name, so Expo Router's dismissTo cannot tell them apart: it would rewrite this screen in place.
 * A `record` with no list above it in its address goes back to the screen it was opened over, as the device's own Back does; `to` is where it goes when there is none.
 */
export function dismiss(stack: Stack, to: string, record?: string) {
  if (!to.startsWith('/dashboard/')) throw new Error('Invalid dashboard destination')
  const { key, index, routes } = visits(stack)
  if (sheetHere(stack, to)) return
  const under = routes.slice(0, index)
  const opener = record === undefined ? -1 : openedOver(under, record)
  const at = opener >= 0 ? opener : under.findLastIndex(route => { const address = addressOf(route); return address !== undefined && isScreen(address, to) })
  // The browser's screen is in none of its visits, so the visit to leave is named; the router ignores a step back from a route it does not hold.
  if (at >= 0) stack.dispatch({ type: 'POP', payload: { count: index - at }, target: key, source: routes[index]!.key })
  else router.replace(to as Href)
}

export function createHost(context: Pick<ShellState, 'userId' | 'organizationId'> & { org: string | null; here: { readonly current: { path: string; query: Record<string, string> } }; stack: { readonly current: Stack }; writing: ReturnType<typeof createWriting> }): DashboardHost {
  const open = (to: string, replace = false) => {
    if (sheetHere(context.stack.current, to)) return
    if (replace) router.replace(to as Href)
    else router.push(to as Href)
  }
  const organization = () => {
    if (!context.org || !context.organizationId) throw new Error('Organization context is unavailable')
    return { id: context.organizationId, slug: context.org }
  }
  // A provider returns to the screen it was opened from, without the outcome of an earlier return.
  const callback = () => {
    const { path, query } = context.here.current
    const returned = Object.entries(query).filter(([key]) => !['account_id', 'error', 'error_description'].includes(key))
    return path + (returned.length ? '?' + new URLSearchParams(returned) : '')
  }
  const link = (provider: string, scopes: readonly string[], additionalParams: Record<string, string> | undefined, returnPath: string, loginHint?: string) =>
    authClient.linkSocial({ provider, scopes: [...scopes], callbackURL: returnPath, errorCallbackURL: returnPath, additionalParams, loginHint }, { throw: true })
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
      // The joined business is not in the list held so far.
      await readWorkspaces(true)
      // Better Auth activates the joined organization. Read it past the cookie cache before opening the returned page.
      await authClient.getSession({ query: { disableCookieCache: true } }, { throw: true })
      return answer
    },
    useNavigating: useIsNavigating,
    async dismiss(to, record) { if (await context.writing.leaves(to)) dismiss(context.stack.current, to, record) },
    async openRoute(action) {
      if (action.presentation === 'external') {
        const url = new URL(action.to, apiBaseUrl)
        if (url.protocol === 'tel:') await Linking.openURL(url.href)
        else if (url.protocol === 'https:') await platform.openExternal(url.href)
        else throw new Error('Invalid destination')
        return
      }
      if (!action.to.startsWith('/dashboard/')) throw new Error('Invalid dashboard destination')
      if (!await context.writing.leaves(action.to)) { action.onCancelled?.(); return }
      if (System.OS !== 'web' && action.replace && context.here.current.path.startsWith('/dashboard/account/invitations/')) {
        await platform.land(action.to)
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
    // A write can finish the last thing due today, or add one, whichever screen it was made on: the tabs read again whether any is left.
    changed(scope) {
      platform.changed(scope)
      void readWorkspaces()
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
      post(path, file, fields) {
        const body = form(fields)
        body.append('file', new Blob([file.bytes.slice()], { type: 'application/pdf' }), file.name)
        return send(path, 'POST', body, false)
      },
    },
    account: {
      // The next sign-in opens that person's own start, not the screen the last one left.
      signOut: async () => { await authClient.signOut(undefined, { throw: true }); await platform.ended('/login') },
      deleteAccount: async (password) => { await authClient.deleteUser(password ? { password } : {}, { throw: true }); await platform.ended('/') },
      deleteWorkspace: async (organizationId) => { await authClient.organization.delete({ organizationId }, { throw: true }) },
      refreshSession: async () => {
        const { error } = await authClient.getSession({ query: { disableCookieCache: true } })
        if (error) throw new Error(error.message || 'Your session could not be refreshed.')
      },
      revokeSession: async (token) => { await authClient.revokeSession({ token }, { throw: true }) },
      linkProvider: async (provider, returnPath) => { await link(provider, [], undefined, returnPath) },
      connectIntegration: async (provider, scopes, params, returnPath) => { await link(provider, scopes, params, returnPath) },
      connectCalendar: async (linkedAccountId) => {
        const { MEMBER_BUSY_SCOPES } = await import('../../../shared/member-scheduling')
        let loginHint: string | undefined
        if (linkedAccountId) {
          const { data, error } = await authClient.listAccounts()
          if (error) throw new Error(error.message || 'Your linked accounts could not be read.')
          loginHint = data?.find(account => account.id === linkedAccountId && account.providerId === 'google')?.accountId
          if (!loginHint) throw new Error('The selected account is no longer linked. Connect that account again in Account settings.')
        }
        await link('google', MEMBER_BUSY_SCOPES, { access_type: 'offline', prompt: 'consent select_account' }, callback(), loginHint)
      },
      // With a business named, Better Auth makes it the impersonated session's active organization, which it refuses unless the person belongs to
      // it; refused, the impersonation is stopped rather than left open on some other business.
      impersonate: async (userId, organizationId) => {
        await authClient.admin.impersonateUser({ userId }, { throw: true })
        if (!organizationId) { await platform.land('/dashboard/account'); return }
        const active = await authClient.organization.setActive({ organizationId })
        if (active.error || !active.data) {
          await authClient.admin.stopImpersonating({}, { throw: true })
          throw new Error(active.error?.message ?? 'This person cannot open that organization.')
        }
        await platform.land(`/dashboard/${encodeURIComponent(active.data.slug)}`)
      },
      stopImpersonating: async () => {
        await authClient.admin.stopImpersonating({}, { throw: true })
        await platform.land('/dashboard/account')
      },
      reauthenticate: async (returnPath) => {
        const invitePrefix = '/accept-invitation/'
        const invitationId = System.OS !== 'web' && returnPath.startsWith(invitePrefix) ? returnPath.slice(invitePrefix.length) : null
        if (invitationId !== null && !validInvitationId(invitationId)) throw new Error('Choose an invitation')
        await authClient.signOut(undefined, { throw: true })
        if (invitationId === null) await platform.ended(buildLoginUrl({ redirect: returnPath }))
        else await platform.land(nativeInvitationRoute(invitationId))
      },
      ...platform.authorize && { authorize: platform.authorize },
      navigate: async (to) => {
        if (/^https?:/.test(to)) await platform.openExternal(to)
        else open(to)
      },
      image: () => authClient.$store.atoms.session?.get().data?.user?.image ?? null,
      switchWorkspace: async (organizationId, to) => {
        await authClient.organization.setActive({ organizationId }, { throw: true })
        await platform.land(to)
      },
      enterOrganization: async (organizationId, target) => {
        const active = await authClient.organization.setActive({ organizationId }, { throw: true })
        await platform.entered(active.slug, target)
      },
    },
    billing: platform.billing(organization),
  }
}
