import type { DocumentChange } from '../../../shared/dashboard-document-change'
import type { DeviceNotificationState } from '../../../shared/device-notifications'
import type { DashboardLayoutAction, LayoutDocument } from '../../../shared/dashboard-layout'
import type { CatalogItinerary, CatalogRow, CatalogScreenDocument, PhotoUploadLimit, UploadLimit } from '../../../shared/catalog-screen'
import type { dashboardAppWords } from '../../../shared/dashboard-app-words'
import { ACCOUNT_CONVERSATION_LEVEL_ID, CONVERSATION_LEVEL_ID, resolveDashboardLevels, type DashboardLevel } from '../../../shared/dashboard-route'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import type { ExpoErrorDiagnostic, ExpoErrorReport } from '../../../shared/error-telemetry'
import { responseRefusal } from './catalog/ink'

export { isUnreachable, message, readRefused, Said } from './catalog/ink'
export { networkFetch, refusal } from './network'
export { changeDocuments } from './shell/documents'

/** What the pane around a screen draws from its document: its title and lead, where Back leads, what it opens first, and its header's actions. A screen that draws its own header says so. */
export type CatalogHead = Pick<CatalogScreenDocument, 'title' | 'title_in_body' | 'lead' | 'compact_sheet' | 'fit_sheet' | 'title_to' | 'auto_open' | 'back_to' | 'artwork_style' | 'back_style' | 'create_open' | 'header_actions' | 'palette' | 'editor_bar'> & { owns_header?: boolean
  /** The screen's content opens with this title as its heading, so the header around it holds only its controls. */
  heading_in_content?: boolean
  step_heading?: boolean
  /** The screen is drawing its two steps beside each other, each under its own heading and the first with Back, over the whole frame. */
  steps_beside?: boolean
  /** A form in steps: its header closes it at every width, since its footer's Back only returns to the step before. */
  in_steps?: boolean
  /** An editor saved or cancelled from one screen. */
  single_step_form?: boolean
  /** The record can be translated: the header's button, with this label, opens its translations. */
  translate?: string }
/** One of the choices a menu lists. */
export type MenuChoice = NonNullable<CatalogRow['menu']>[number] & {
  /** The group the choice belongs to, named over its choices; a group is set off from what is before it by a rule. */
  group?: string
  /** The test id the choice had where it was drawn before it moved into this menu. */
  testID?: string
}
/** What a form gives the header it is saved from. */
export interface FormCommit {
  label: string; disabled: boolean; busy: boolean; run(): void
  publish?: { label: string; disabled: boolean; run(): void }
  /** The writing under an editor's bar (`editor_bar`). */
  editor?: EditorControls & {
    title: string
    /** Opens a screen about what is written; a new record is made first. */
    open(to: string): void
  }
}
/** What a writing canvas lets its bar do; a step that has nothing to do is absent. */
export interface EditorControls { insert?(): void; undo?(): void; redo?(): void; block?: BlockControls }
/** The chosen block, and what can be done to it: `run` takes a mark or the id of one of `menu`. */
export interface BlockControls {
  label: string; icon: string; up?(): void; down?(): void
  marks?: { bold: boolean; italic: boolean; link: boolean }
  menu: MenuChoice[]; run(command: string): void
  labels: { move_up: string; move_down: string; bold: string; italic: string; link: string; more: string }
}
export type RouteAction = Extract<DashboardLayoutAction, { kind: 'route' }>
export type PickedPhotos = { photos: PickedPhoto[]; refused: string[] }
export type CameraPhotoErrors = { permissionDenied: string; unavailable: string }
export type HostRoute = Omit<RouteAction, 'kind'> & { pendingDocument?: CatalogScreenDocument; onCancelled?: () => void }
export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
export type DeviceCommand = 'notificationState' | 'enableNotifications' | 'dismissNotifications' | 'disableNotifications' | 'openSettings'
export interface DeviceSnapshot {
  status: DeviceNotificationState
  dismissed: boolean
  registered: boolean
}
export type RefreshReason = 'document' | 'message' | { home: string }

export interface DashboardHost {
  reportError(error: unknown, context: ExpoErrorReport['context'], diagnostic?: ExpoErrorDiagnostic): Promise<void>
  organizationId?: string | null
  apiBaseUrl: string
  embeddingOrigin?: string
  /** A refusal rejects with an Error carrying the server's message, its `statusCode` and, when the server names the body key it refused, that key as `field`; a request that never reached the server rejects with `unreachable: true`. */
  request(path: string, method?: HttpMethod, body?: Record<string, unknown>, signal?: AbortSignal, priority?: 'low'): Promise<unknown>
  openRoute(action: HostRoute): Promise<void>
  /** Whether a navigation is on its way, as the router reports it. */
  useNavigating(): boolean
  /**
   * Holds the reader on what is written here and not saved: `settle` is asked before anything takes them elsewhere, with the address where it is
   * known, and they stay when it resolves false.
   */
  holdWriting?(settle: ((to: string | undefined) => Promise<boolean>) | undefined): void
  /**
   * Leaves a sheet or pane for `to`: back in history when that is where the reader came from, in its place otherwise. `record` is the path of a record
   * being closed that has no list above it in its address: it closes to the screen it was opened over, where the app has one.
   */
  dismiss(to: string, record?: string): Promise<void>
  currentLocation?(): Promise<{ latitude: number; longitude: number } | null>
  device(command: DeviceCommand, retry?: boolean): Promise<DeviceSnapshot>
  rendered?(): Promise<void>
  /** A form screen closed, saved or not, for a host that opened it over its own page. */
  closed?(): void
  /** Prints or saves an itinerary as a PDF, where the device can. */
  printItinerary?(itinerary: CatalogItinerary): void
  /** Each layout document the screen shows: its title and the row it opens first. */
  loaded?(document: Pick<LayoutDocument, 'screen'>): void
  /** Each layout document a screen has just read: whether a conversation is unread and whether Today has work. */
  answered?(document: Pick<LayoutDocument, 'has_unread' | 'has_today_work'>): void
  /** A write invalidates the named documents. The shell supplies the pane's scope and can prepare the document the save returns to. */
  changed?(scope?: DocumentChange, returnTo?: string): void
  /** A catalog screen's title and the route it opens first or returns to, for a host that titles its panel. */
  titled?(screen: CatalogHead): void
  /** The form's Save in the pane's header; a form that publishes adds Publish beside it as the primary action. */
  formCommit?(action: FormCommit | undefined): void
  /** A setup's Save & exit, in the pane's header on every step, as Airbnb's. */
  formExit?(action: { label: string; disabled: boolean; run(): void } | undefined): void
  /** Better Auth owns these: the host that holds the session ends it, deletes the account or the workspace. */
  account?: { signOut(): Promise<void>; deleteAccount(password?: string): Promise<void>; deleteWorkspace(organizationId: string): Promise<void>; refreshSession(): Promise<void>
    linkProvider(provider: 'apple' | 'google', returnPath: string): Promise<void>; revokeSession(token: string): Promise<void>
    /** Better Auth's admin impersonation of `userId`, then that person's dashboard (the business named, or the default). */
    /** Better Auth links the provider account, then returns to `returnPath` naming it. */
    connectIntegration(provider: 'google' | 'facebook' | 'discord' | 'instagram', scopes: readonly string[], params: Record<string, string>, returnPath: string): Promise<void>
    impersonate(userId: string, organizationId?: string): Promise<void>
    /** Better Auth ends the impersonation and the administrator's own session returns. */
    stopImpersonating(): Promise<void>
    reauthenticate(returnPath: string): Promise<void>; navigate(to: string): Promise<void>
    /** A provider's sign-in page in the device's authentication session, resolved with the URL it returned to `redirect`; undefined when the person dismissed it. A host without it sends the person to the web page. */
    authorize?(url: string, redirect: string): Promise<string | undefined>
    /** Better Auth's account photo, offered as a member's public photo. */
    image(): string | null
    connectCalendar(calendar: { integration: 'personal-calendar'; authorizationPath: string; accountId?: string }
      | { integration: 'google-calendar'; authorizationPath: string; scopes: readonly string[] }): Promise<void>
    /** Make another workspace the one the reader works in, then open `to`. */
    switchWorkspace(organizationId: string | null, to: string): Promise<void>
    /** Better Auth makes `organizationId` the active organization, then the post-login route opens it. */
    enterOrganization(organizationId: string, target: { plan?: string; redirect?: string }): Promise<void> }
  /** Better Auth Stripe's subscription calls for this business: change plan (Stripe checkout), keep a cancelled plan, open Stripe's billing portal. A checkout paid without leaving the app resolves with `returnTo`, the screen to open next. A host without them names billing on the web. */
  billing?: { startCheckout(plan: string, returnTo?: string): Promise<string | undefined>; restoreSubscription(): Promise<void>; openBillingPortal(): Promise<void> }
  /** An organization a form created, reported to the host's analytics. */
  organizationCreated?(organizationId: string): void
  /** The device clipboard, for copying a link. */
  shareLink?(url: string, title: string): Promise<void>
  clipboard?: { write(text: string): Promise<void> }
  /** Installing the web app, offered only while the browser can. */
  install?: { available(): boolean; prompt(): Promise<void>; subscribe(listener: () => void): () => void }
  /** Saves a file on this device: its text, or what the endpoint at `path` answers with. */
  download?(filename: string, source: { path: string } | { text: string }): Promise<void>
  /** Selects a CSV and reads it into the unsaved form. */
  pickTextFile?(limit: UploadLimit): Promise<{ name: string; text: string } | undefined>
  /** The device's photo or PDF chooser: the chosen file is posted as `field` to `path`; nothing chosen resolves undefined. */
  upload?(path: string, field: string, limit: UploadLimit, accept?: 'image' | 'pdf', fields?: Record<string, string>): Promise<unknown | undefined>
  /** A video and its poster sent together to the media upload operation. */
  uploadVideo?(path: string, video: UploadLimit, poster: UploadLimit): Promise<unknown | undefined>
  /**
   * Photos chosen on this device, up to `count` at once, or carried by a paste or a drop where the device takes them (`carried`, given that event), made small enough to
   * send, then posted together with other form parts (a checklist's answers beside its photos). Nothing chosen is none.
   */
  /** Each chooses, captures or pastes photos, and names each file it could not use. */
  photos?: {
    pick(limit: PhotoUploadLimit, count: number): Promise<PickedPhotos>
    capture?(limit: PhotoUploadLimit, errors: CameraPhotoErrors): Promise<PickedPhotos>
    carried?(event: unknown, limit: PhotoUploadLimit): Promise<PickedPhotos>
    post(path: string, fields: Record<string, string>, files: Array<[field: string, photo: PickedPhoto]>): Promise<unknown>
  }
  /** A PDF the reader chooses on this device, held to be drawn and marked, then posted as the `file` of a form with its other parts. */
  pdf?: { pick(limit: UploadLimit): Promise<PickedPdf | undefined>; post(path: string, file: PickedPdf, fields: Record<string, string>): Promise<unknown> }
  /** The reader's appearance preference on this device. */
  appearance?: { read(): 'system' | 'light' | 'dark'; write(value: 'system' | 'light' | 'dark'): void }
  /** The reader's suggested-replies preference on this device. */
  suggestedReplies?: { read(): boolean; write(value: boolean): void }
  /** What a screen shows may have changed: read it again. A change to one home's stays or nights names the home. `messages` also hears every message of the inbox. */
  subscribeRefresh(listener: (reason?: RefreshReason) => void, messages?: boolean): () => void
  /** Whether the device reaches the internet, told as soon as the host knows it and at each change: the shell's one offline state reads it. A host inside another app's own offline state (the frozen apps' screens) leaves it out. */
  connectivity?: { subscribe(listener: (online: boolean) => void): () => void }
  /** A message in this conversation was written or changed, or the live connection came back: read it again. A host without a live connection leaves this out and reads on return. */
  subscribeConversation?(conversationId: string, listener: () => void): () => void
  subscribeDevice(listener: () => void): () => void
}
export interface PickedPdf { name: string; bytes: Uint8Array }
/** `preview` is a URL the device can draw; `file` is the device's own handle, handed back to `post`. */
export interface PickedPhoto { name: string; preview: string; file: unknown }
/** A document that could not be read: what failed, why, and Try again. */
export interface Failure { title: string; message: string; detail?: string; image: string; retry_label: string; retry(): void
  /** The way out beside Try again, where the failure took the whole screen. */
  back?: { label: string; go(): void } }

export interface DashboardProps {
  screen: 'today' | 'layout' | 'all_homes' | 'insights' | 'catalog' | 'business_calendar' | 'agreement_prepare' | 'agreement_sign' | 'search' | 'preview'
  documentPath: string
  host: DashboardHost
  colorScheme?: 'light' | 'dark'
  initialDocument?: unknown
  /** `initialDocument` came in this page's HTML from the server that built it: drawn as it is, where a document the app reads is checked against its contract. */
  served?: boolean
  /** `initialDocument` was read before this screen opened: draw it, and read the document again behind it. */
  revalidate?: boolean
  /** The foreground web pane can show its loading indicator while its layout code arrives. */
  deferLayout?: boolean
  route?: string
  /** How the screen says its document could not be read: its title, illustration and Try again. */
  unreadable?: Pick<Failure, 'title' | 'image' | 'retry_label'>
}
export function apiPath(path: string, origin: string) {
  const url = new URL(path, origin)
  if (!path.startsWith('/api/') || url.origin !== new URL(origin).origin || !url.pathname.startsWith('/api/')) {
    throw new Error('Invalid dashboard API destination')
  }
  return url.pathname + url.search
}

/** The part of the server's workspace description the tabs draw (`server/utils/workspace-description.ts`). */
export interface WorkspaceTabsDescription {
  presentation: DashboardPresentation
  navigation: { height: number; icon_size: number; gap: number; font_family: 'Poppins' | 'Jost'; font_size: number; font_weight: number; selected_font_weight: number
    badge_size: number; badge_error_size: number; badge_offset_x: number; badge_offset_y: number; border_width: number; label: string; today_work_label: string; unread_label: string; unread_unavailable_label: string }
  sections: Array<{ id: string; label: string; icon: string; to: string; indicator?: 'unread_conversations' | 'today_work' }>
}

/** The part of the server's workspace description the shell draws (`server/utils/workspace-description.ts`). */
export interface ShellWorkspace extends WorkspaceTabsDescription {
  organization_name?: string
  chrome: { wordmark: string; home_label: string; back_label: string; close_label: string; more_label: string; search_label: string; account_label: string; account_to: string; account_menu: string; mark: string
    retry_label: string; impersonating_label: string; stop_impersonating_label: string; load_failure_label: string; page_failure_label: string; not_found_label: string; not_found_detail: string; businesses_label: string; unreachable_label: string; write_failure_label: string; empty_date_label: string; load_failure_image: string; offline: { status: string; title: string; detail: string; image: string }; screen_names: Record<string, string> }
  sections: Array<WorkspaceTabsDescription['sections'][number] & { document: { endpoint: string } }>
}
export interface ShellProps {
  host: DashboardHost
  /** The dashboard URL on screen, with its query. */
  url: string
  /** The URL's chain of panes (`resolveDashboardLevels`). */
  levels: readonly DashboardLevel[]
  /** The workspace the reader is in: a business's, or their own. Absent until it is known. */
  workspace?: ShellWorkspace
  /** What a failed read or save says where no workspace supplies its own words, as in website setup. */
  words: Pick<ReturnType<typeof dashboardAppWords>, 'unreachable' | 'write_failed' | 'failed' | 'retry'>
  /** The reader is in their own workspace, not a business's. */
  personal: boolean
  /** An app has pushed another screen over this one: a sheet this screen holds is not drawn over that screen. */
  covered?: boolean
  /** False while which workspace the reader is in is still being read: the shell is drawn without its tabs until then. */
  scopeKnown?: boolean
  /** The reader, for the account link. */
  account?: { name: string; image: string | null }
  /** A conversation has something unread; `unavailable` when that could not be read. */
  unread?: boolean | 'unavailable'
  /** Work of the reader's in this business is overdue or due today. */
  todayWork?: boolean
  /** The person an administrator is signed in as. */
  impersonating?: string
  /** A background read of the shell failed while what it had is still on screen. */
  /** The shell could not be read at all. */
  failure?: Failure
  /** A refused change of workspace stays on screen: the session did not move. */
  alert?: { message: string; dismiss(): void }
  colorScheme?: 'light' | 'dark'
  /** The documents the server read for the first paint, by their path. */
  initialDocuments?: Readonly<Record<string, unknown>>
}

/**
 * A message a route writes for the conversation it opens, as a Today card's welcome. It travels with that one navigation: the host hands it over as
 * it navigates, the conversation at that path takes it, even one already on screen, and the next navigation or a screen at another path drops it.
 */
let handed: { path: string; draft: string } | null = null
const receivers = new Set<(path: string, draft: string) => boolean>()
const pathOf = (route: string | undefined) => (route ?? '').split('?')[0]!.replace(/\/+$/, '')
const atDestination = (route: string, destination: string) => route === destination || route.startsWith(destination + '/')
export function handRouteDraft(to: string, draft: string | undefined) {
  handed = null
  if (!draft) return
  const levels = resolveDashboardLevels(to)
  const thread = levels.at(-2)
  const path = levels.at(-1)?.thirdPane && (thread?.id === CONVERSATION_LEVEL_ID || thread?.id === ACCOUNT_CONVERSATION_LEVEL_ID) ? thread.path : pathOf(to)
  for (const receive of receivers) if (receive(path, draft)) return
  handed = { path, draft }
}
/** A conversation on screen at `route` takes the draft handed to its path, now or while it stays there. Returns the unsubscribe. */
export function receiveRouteDraft(route: string | undefined, take: (draft: string) => void) {
  const path = pathOf(route)
  if (handed?.path === path) { const { draft } = handed; handed = null; take(draft) }
  const receive = (to: string, draft: string) => { if (to !== path) return false; take(draft); return true }
  receivers.add(receive)
  return () => { receivers.delete(receive) }
}
/** A screen shown at another path than the draft's: the navigation that carried it went elsewhere, so nobody takes it. A tab drawn ahead has no path and settles nothing. */
export function settleRouteDraft(route: string | undefined) { if (route !== undefined && handed && !atDestination(pathOf(route), handed.path)) handed = null }

/** The screen that approves the refund a refused request needs, when the server names one. */
export const approvalRoute = (cause: unknown) => responseRefusal(cause) && cause instanceof Error && 'financial_approval_url' in cause && typeof cause.financial_approval_url === 'string' ? cause.financial_approval_url : undefined
/** The body key a refused request names, which the form shows its message under. */
export const refusedField = (cause: unknown) => responseRefusal(cause) && cause instanceof Error && 'field' in cause && typeof cause.field === 'string' ? cause.field : undefined
