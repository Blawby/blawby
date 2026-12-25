import { ReadFailure } from '../ReadFailure'
import type { DocumentChange } from '../../../../shared/dashboard-document-change'
import React, { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useContext } from 'react'
import { type ScrollView, ActivityIndicator, Pressable, useColorScheme, useWindowDimensions, View } from 'react-native'
import { Text } from '../Typography'
import { catalogScreenDocumentSchema, type ActivationReview, type CatalogListEdit, type CatalogRow, type CatalogScreenAction, type CatalogScreenDocument, type DeleteCatalogSection } from '../../../../shared/catalog-screen'
import { approvalRoute, type CatalogHead, type DashboardHost } from '../host'
import { CatalogReadPlaceholder } from './CatalogReadPlaceholder'
import { useCatalogDocument, type CatalogDocumentProps } from './useCatalogDocument'
import { dashboardPresentation } from '../../../../shared/dashboard-presentation'
import { resolveDashboardLevels } from '../../../../shared/dashboard-route'
import { BusinessCalendarControls, calendarMain, useDateSelection } from './BusinessCalendar'
import { ActivationPanel, InvitationPanel, parseActivationReview, useConfirm } from './Actions'
import { AirbnbNotice, unsyncedOf, type Unsynced } from './Airbnb'
import { CatalogForm } from './CatalogForm'
import { useBreakpoints } from '../shell/breakpoints'
import { Artwork, Cards, FooterLinks, Gallery, InstallPrompt, Intro, Issues, LinkCards, PrimaryAction, SearchBox, Tiles } from './Cards'
import { EditableList, TargetPicker, writeListEdit } from './Lists'
import { AirbnbSync } from './AirbnbSync'
import { PlaceSearch } from './PlaceSearch'
import { LogoEditor } from './LogoEditor'
import { Localization } from './Localization'
import { MediaLibraryLabels } from './MediaLibrary'
import { OrganizationCalendar } from './OrganizationCalendar'
import { Confirmation, isConfirmation, type ConfirmationAction } from './Confirmation'
import { EmptyState, FooterAction, PinnedAction, ViewBar } from './Chrome'
import { Button } from '../agreement/ui'
import { SheetFooter } from './SheetFooter'
import { DateGrid } from './DateGrid'
import { DeviceNotifications } from './DeviceNotifications'
import { FieldEdits } from './Fields'
import { oauthErrorMessage } from '../../../../shared/oauth-error'
import { isWritten, useMessage, Said, writeDone, type CatalogInk } from './ink'
import { LinkOrigin } from './link'
import { RowGroups } from './Rows'
import { RowTiles } from './RowTiles'
import { RowsFromState, useRowsFrom, useValuesFrom, withRowsFrom, withValuesFrom } from './RowsFrom'
import { BulkEdit } from './BulkEdit'
import { Schedule } from './Schedule'
import { Hours } from './Hours'
import { Settings } from './Settings'
import { Thread } from './Thread'
import { SaveBar, SurfaceFit, SurfaceInset } from '../SaveBar'
import { PageSheet } from '../FormControls'
import { InModal } from '../Dialog'
import { FieldScroll } from '../KeyboardSpace'
import { usePull } from '../pull'
import { FailureCard } from '../FailureCard'
import { inkOf } from '../ink'

// Initialize the document contract when the shared Catalog module loads, including when the calendar warms it after paint.
const parseCatalogDocument = catalogScreenDocumentSchema.parse.bind(catalogScreenDocumentSchema)

/** One server catalog document, the contract installed iOS decodes, rendered once for every family that uses it. */
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const destination = (to: string, replace = new URLSearchParams(to.split('?')[1]).get('editMode') === 'preview', pendingDocument?: CatalogScreenDocument) =>
    ({ to, presentation: to.startsWith('https://') ? 'external' as const : 'page' as const, replace, pendingDocument })

/** Whether an address asks for the search box, and the address without it. */
const searchOf = (route = '') => {
  const [path, query] = route.split('?')
  const rest = new URLSearchParams(query)
  const asked = rest.has('search')
  rest.delete('search')
  return { asked, address: `${path}?${rest}` }
}

type CatalogViewProps = Pick<CatalogDocumentProps, 'host' | 'endpoint' | 'unreadable'> & {
  route?: string; colorScheme?: 'light' | 'dark'; headless?: boolean
}
type CatalogScreenProps = CatalogDocumentProps & CatalogViewProps & { read?(document: CatalogScreenDocument): void }

export function CatalogScreen({ read, ...props }: CatalogScreenProps) {
  const document = useCatalogDocument(props)
  const onRead = useRef(read)
  onRead.current = read
  useEffect(() => { if (document.raw) onRead.current?.(document.raw) }, [document.raw])
  return <CatalogDocumentView {...props} document={document} />
}

export function CatalogDocumentView({ host, endpoint, route, colorScheme, unreadable, document, headless = !host.titled }:
  CatalogViewProps & { document: ReturnType<typeof useCatalogDocument> }) {
  const say = useMessage(undefined, host)
  const { raw, revision, unread, reload, saved, left, edit } = document
  const [failedRead, setFailedRead] = useState<{ message: string; retry(): void }>()
  const [failure, setFailure] = useState('')
  // What a request said once it succeeded, until the next action.
  const [succeeded, setSucceeded] = useState('')
  const { lg } = useBreakpoints()
  const [retitled, setRetitled] = useState<string | undefined>()
  const [unsaved, setUnsaved] = useState(false)
  const [confirmation, setConfirmation] = useState<ConfirmationAction>()
  const [busy, setBusy] = useState(false)
  // The row being opened is the chosen one from the tap: a wide screen reads what it opens beside it before the address changes.
  const [opening, setOpening] = useState<string>()
  const travel = useCallback((action: Parameters<DashboardHost['openRoute']>[0]) => {
    if (action.presentation === 'page') setOpening(action.to)
    return host.openRoute(action).finally(() => setOpening(undefined))
  }, [host])
  const activeAction = useRef<symbol>(undefined)
  const queued = useRef<Parameters<DashboardHost['openRoute']>[0]>(undefined)
  useLayoutEffect(() => {
    setBusy(false)
    return () => { activeAction.current = undefined; queued.current = undefined }
  }, [endpoint])
  const [typed, setQuery] = useState('')
  // The header's Search opens the box at `?search`. It stays open, with what was typed, while a result is open over the list, on the way back and under
  // another filter, none of which name it; it shuts, and forgets what was typed, when the address drops it and
  // nothing else, as the browser's Back does. A shut box narrows nothing.
  const [box, setBox] = useState({ route, open: searchOf(route).asked })
  if (box.route !== route) {
    const before = searchOf(box.route), now = searchOf(route)
    const open = now.asked || box.open && !(before.asked && before.address === now.address)
    setBox({ route, open })
    if (box.open && !open) setQuery('')
  }
  const searching = !raw?.search?.close_label || box.open
  const query = searching ? typed : ''
  const cardPage = raw?.card_page
  const term = query.trim()
  const [cardReads, setCardReads] = useState<{ raw: CatalogScreenDocument; term: string; cards: CatalogRow[]; next: string | null }>()
  const [cardFailure, setCardFailure] = useState<{ raw: CatalogScreenDocument; term: string; path: string; message: string }>()
  const [readingCards, setReadingCards] = useState(false)
  const cardRequest = useRef<AbortController | null>(null)
  const cardExtent = useRef({ height: 0, content: 0 })
  const activeCards = cardReads?.raw === raw && cardReads?.term === term ? cardReads : undefined
  const failedCards = cardFailure?.raw === raw && cardFailure?.term === term ? cardFailure : undefined
  const nextCardPage = activeCards ? activeCards.next : term ? null : cardPage?.next
  const firstCardPage = term && cardPage ? cardPage.first + '&' + new URLSearchParams({ q: term }) : null
  const readCards = useCallback(async (path: string, append: boolean) => {
    if (!raw || cardRequest.current) return
    const controller = new AbortController()
    cardRequest.current = controller
    setReadingCards(true)
    setCardFailure(undefined)
    try {
      const result = parseCatalogDocument(await host.request(path, 'GET', undefined, controller.signal))
      if (controller.signal.aborted) return
      if (!result.card_page || !result.cards) throw new Error('The response is missing its catalog page')
      const incoming = result.cards
      const next = result.card_page.next
      if (next === path) throw new Error('The catalog cursor did not advance')
      setCardReads(previous => {
        const existing = append ? previous?.raw === raw && previous.term === term ? previous.cards : raw.cards ?? [] : []
        const ids = new Set(existing.map(card => card.id))
        return { raw, term, cards: [...existing, ...incoming.filter(card => !ids.has(card.id))], next }
      })
    } catch (cause) {
      if (!controller.signal.aborted) setCardFailure({ raw, term, path, message: say(cause, 'read', raw.card_page?.failed_label) })
    } finally {
      if (cardRequest.current === controller) {
        cardRequest.current = null
        setReadingCards(false)
      }
    }
  }, [host, raw, say, term])
  useEffect(() => {
    setReadingCards(false)
    if (firstCardPage) void readCards(firstCardPage, false)
    return () => { cardRequest.current?.abort(); cardRequest.current = null }
  }, [firstCardPage, readCards])
  const moreCards = () => { if (nextCardPage && !failedCards) void readCards(nextCardPage, true) }
  const fillCards = () => {
    if (cardExtent.current.height > 0 && cardExtent.current.content > 0 && cardExtent.current.content <= cardExtent.current.height) moreCards()
  }
  const [editing, setEditing] = useState(false)
  const [shown, setShown] = useState(Number.POSITIVE_INFINITY)
  const [targets, setTargets] = useState<CatalogListEdit>()
  const [activation, setActivation] = useState<{ action: Extract<CatalogScreenAction, { kind: 'review_home_activation' }>; review: ActivationReview }>()
  const [setup, setSetup] = useState<Extract<CatalogScreenAction, { kind: 'channex_setup' }>>()
  const [invitation, setInvitation] = useState<Extract<CatalogScreenAction, { kind: 'join_invitation' }>>()
  // The scroll and the groups a shortcut row jumps to.
  const scroller = useRef<React.ComponentRef<typeof ScrollView>>(null)
  /** Scrolls the screen to one of its own views: a section a shortcut names, or a refusal that appeared under what the reader was looking at. */
  const reveal = useCallback((target: React.ComponentRef<typeof View>) => {
    const into = scrolled.current, scroll = scroller.current
    // A screen with no scroller has nothing to scroll: what to show is already on it.
    if (!into || !scroll) return
    target.measureLayout(into, (_x, y) => scroll.scrollTo({ y, animated: true }))
  }, [])

  const scrolled = useRef<React.ComponentRef<typeof View>>(null)
  const anchors = useRef(new Map<string, React.ComponentRef<typeof View>>())
  const provided = useRowsFrom(host, raw)
  const stored = useValuesFrom(host, raw)
  const valued = useMemo(() => raw && withValuesFrom(raw, stored), [raw, stored.result, stored.failure, stored.loading, stored.retry])
  const doc = useMemo(() => {
    if (!valued) return undefined
    const assembled = calendarMain(withRowsFrom(valued.document, provided.result))
    return cardPage && (activeCards || term) ? { ...assembled, cards: activeCards?.cards ?? [] } : assembled
  }, [valued, provided.result, cardPage, activeCards, term])
  const selection = useDateSelection(route)
  const systemScheme = useColorScheme()
  const scheme = colorScheme ?? systemScheme
  const ink = doc && inkOf(doc.presentation, scheme === 'dark' ? 'dark' : 'light')
  const asking = useConfirm(ink)
  // Another document starts clean: nothing open on the last one can act on this one.
  useEffect(() => { setRetitled(undefined); setFailure(''); setFailedRead(undefined) }, [endpoint])
  useEffect(() => { setActivation(undefined) }, [revision])
  useEffect(() => { setConfirmation(undefined); setTargets(undefined); setActivation(undefined); setInvitation(undefined); setEditing(false) }, [endpoint])
  useEffect(() => { if (!box.open) setQuery(''); setShown(doc?.page_size ?? Number.POSITIVE_INFINITY) }, [doc?.page_size, endpoint])
  const onTitle = useRef(host.titled)
  onTitle.current = host.titled
  useLayoutEffect(() => { if (doc) onTitle.current?.({ title: retitled ?? doc.title, title_in_body: doc.title_in_body, lead: doc.artwork_style ? undefined : doc.lead, artwork_style: doc.artwork_style, compact_sheet: doc.compact_sheet, fit_sheet: doc.fit_sheet, title_to: doc.title_to, auto_open: doc.auto_open, back_to: doc.back_to, back_style: doc.back_style, create_open: doc.create_open, header_actions: doc.header_actions, palette: doc.palette, editor_bar: doc.editor_bar,
    in_steps: Boolean(doc.steps && doc.back_step_label && !doc.setup_progress_label),
    step_heading: Boolean((doc.steps || doc.setup_step) && doc.setup_progress_label), steps_beside: Boolean(doc.steps_beside) && lg,
    owns_header: Boolean(doc.thread), heading_in_content: doc.intro?.title === (retitled ?? doc.title), translate: doc.localization && !doc.localization.row_trigger ? doc.localization.labels?.open : undefined }) }, [retitled, doc, lg])
  async function act<T>(run: () => Promise<T>): Promise<boolean> {
    if (activeAction.current) return false
    const action = Symbol()
    activeAction.current = action
    setBusy(true)
    setFailure('')
    setFailedRead(undefined)
    setSucceeded('')
    let succeeded = false
    try {
      succeeded = await run() !== false
      return succeeded
    } catch (cause) {
      if (activeAction.current !== action) return false
      // A request refused until its refund is approved opens the screen that approves it.
      const approval = approvalRoute(cause)
      if (approval) await host.openRoute({ to: approval, presentation: 'page' }).catch((opening: unknown) => setFailure(say(opening)))
      else setFailure(say(cause, 'write'))
      return false
    } finally {
      if (activeAction.current === action) {
        activeAction.current = undefined
        const destination = queued.current
        queued.current = undefined
        setBusy(false)
        if (succeeded && destination) void host.openRoute(destination).catch(cause => setFailure(say(cause)))
      }
    }
  }
  /** What a saved change leaves to do before opening `to`: this document is read again when it is still open there, or `to` opens outside the dashboard. One being left may no longer exist, as a cancelled stay's Cancel. */
  const savedBefore = async (to: string | undefined, change?: DocumentChange) => {
    if (to?.startsWith('/dashboard/') && !resolveDashboardLevels(to).some(level => level.documentPath === endpoint)) return left(change)
    await saved(change)
  }
  const openSaved = async (action: Parameters<DashboardHost['openRoute']>[0], resume?: () => void) => {
    try { await host.openRoute({ ...action, onCancelled: resume }) }
    catch (cause) { resume?.(); throw cause }
  }
  // A save Airbnb does not receive keeps its screen until the owner has read where to make the same change.
  const [notice, setNotice] = useState<{ entries: Unsynced[]; next(): void }>()
  const announce = (response: unknown, next: () => void) => {
    const successKey = doc?.commit?.kind === 'submit_request' ? doc.commit.success_key : undefined
    const message = successKey && isRecord(response) ? response[successKey] : undefined
    if (typeof message === 'string') setSucceeded(message)
    const entries = unsyncedOf(response)
    if (!entries.length || !doc?.airbnb_notice) return false
    setNotice({ entries, next })
    return true
  }
  // A preview is a mode of the screen it opens from, so it takes that screen's place in history.
  const go = useCallback((to: string, replace?: boolean, pendingDocument?: CatalogScreenDocument) => {
    const action = destination(to, replace, pendingDocument)
    if (activeAction.current) queued.current = action
    else void travel(action).catch(cause => setFailure(say(cause)))
  }, [travel, say])
  const goAfterSave = (to: string, replace?: boolean, resume?: () => void) => {
    queued.current = undefined
    void openSaved(destination(to, replace), resume).catch(cause => setFailure(say(cause)))
  }
  // A document with nothing to show names the screen that replaces it.
  const redirect = doc?.redirect_to
  // A calendar beside a form can normalize its own filter without replacing the form's address.
  const redirectHere = redirect && (!doc?.business_calendar || !route || route.split('?')[0] === redirect.split('?')[0]) ? redirect : undefined
  useEffect(() => { if (redirectHere) go(redirectHere, true) }, [redirectHere])
  // A row whose action the host can't perform is not drawn, so there is no dead button: billing, the account, saving a file, printing.
  const BILLING_ACTIONS = ['start_checkout', 'restore_subscription', 'open_stripe_billing_portal']
  const ACCOUNT_ACTIONS = ['sign_out', 'delete_account', 'delete_workspace', 'enter_organization', 'switch_workspace', 'link_login_provider', 'connect_integration', 'impersonate_user', 'revoke_login_session', 'request_password_reset', 'reauthenticate', 'open_billing_portal']
  const offered = (action: { kind: string } | undefined) => !action || (host.billing !== undefined || !BILLING_ACTIONS.includes(action.kind))
    && (host.account !== undefined || !ACCOUNT_ACTIONS.includes(action.kind))
    && (action.kind !== 'download' || host.download !== undefined) && (action.kind !== 'print_itinerary' || host.printItinerary !== undefined)
  const billing = () => host.billing!
  const account = () => host.account!
  const search = new URLSearchParams((route ?? '').split('?')[1] ?? '')
  // Picking is a mode of the screen in its URL: leaving it takes that screen's place in history.
  const leaveMode = (key: 'select' | 'search') => { search.delete(key); const rest = search.toString(); return host.openRoute({ to: `${(route ?? '').split('?')[0]}${rest ? `?${rest}` : ''}`, presentation: 'page', replace: true }) }
  const oauth = doc?.rows.some(row => row.action?.kind === 'link_login_provider' || row.action?.kind === 'connect_integration') ? oauthErrorMessage(search.get('error'), search.get('error_description')) : ''
  async function deleteSection(action: DeleteCatalogSection) {
    if (!await asking.confirm({ title: action.title, description: action.detail, confirmLabel: action.label, cancelLabel: action.cancel_label })) return
    await host.request(action.path, 'DELETE').catch(writeDone(host))
    if (action.return_to) { host.changed?.(); await host.openRoute({ to: action.return_to, presentation: 'page', replace: true }) } else await saved()
  }
  // A screen's own first step (a plan chosen on the pricing page) runs once, when it first opens.
  const autoRan = useRef(false)
  useEffect(() => { if (doc?.auto_action && offered(doc.auto_action) && !autoRan.current) { autoRan.current = true; void press({ id: 'auto', label: doc.auto_action.label, action: doc.auto_action }) } })
  const pinned = new Set(doc?.groups?.filter(group => group.pinned).map(group => group.id))
  const paged = doc?.rows.filter(row => offered(row.action) && (!row.group || !pinned.has(row.group))) ?? []
  const showing = new Set(paged.slice(0, shown).map(row => row.id))
  const visible = (row: CatalogRow) => offered(row.action) && (showing.has(row.id) || Boolean(row.group && pinned.has(row.group)))
  async function press(row: CatalogRow) {
    const action = row.action
    if (!action && row.to && !row.append && !row.jump && !row.external_url) {
      go(row.to, row.replace ?? false)
      return
    }
    if (activeAction.current) return
    // A confirmation is answered before the row turns busy: the row stays enabled, so the dialog returns focus to it when cancelled.
    const question = action?.kind === 'remove_product_location' ? { title: action.title, description: action.detail, confirmLabel: action.label, cancelLabel: action.cancel_label }
      : action?.kind === 'request' && action.confirm ? { title: action.confirm.title, description: action.confirm.detail, confirmLabel: action.confirm.confirm_label, cancelLabel: action.confirm.cancel_label }
        // Logging out is asked over the Menu, where the reader tapped, not under its list.
        : action?.kind === 'sign_out' ? { title: action.label, description: action.confirmation, confirmLabel: action.label, cancelLabel: action.cancel_label }
          : null
    if (question && !await asking.confirm(question)) return
    return act(async () => {
      if (!action) {
        if (row.jump) {
          // A shortcut scrolls to its section, as Vue's in-page links did.
          const target = anchors.current.get(row.jump)
          if (!target) throw new Error(`The section ${row.jump} is not on this screen.`)
          reveal(target)
        } else if (row.external_url) await host.openRoute({ to: row.external_url, presentation: 'external' })
        else if (row.append && row.append_group && row.document) {
          // Show more appends the next page's rows under this page's, in place, and takes that page's own Show more; the rest of the screen stays as read.
          const group = row.append_group
          const response = await host.request(row.document.endpoint).catch(cause => { setFailedRead({ message: say(cause, 'read'), retry: () => void press(row) }); return undefined })
          if (response === undefined) return false
          const page = parseCatalogDocument(response)
          edit(previous => {
            const rows = previous.rows.filter(entry => entry.id !== row.id)
            const seen = new Set(rows.map(entry => entry.id))
            const added = page.rows.filter(entry => entry.group === group && !seen.has(entry.id))
            const next = page.rows.find(entry => entry.append && entry.append_group === group)
            const last = rows.map(entry => entry.group).lastIndexOf(group)
            const at = last < 0 ? rows.length : last + 1
            const before = rows.slice(0, at), after = rows.slice(at)
            const more = next ? (() => { const index = previous.rows.indexOf(row); return { index, next } })() : undefined
            const merged = [...before, ...added, ...after]
            if (more) merged.splice(Math.min(more.index + added.length, merged.length), 0, more.next)
            return { ...previous, rows: merged }
          })
        }
        else if (row.to) await travel({ to: row.to, presentation: 'page' })
        else if (row.copy_value && host.clipboard) await host.clipboard.write(row.copy_value)
      } else if (action.kind === 'sign_out') await account().signOut()
      else if (isConfirmation(action)) setConfirmation(action)
      else if (action.kind === 'join_invitation') setInvitation(action)
      else if (action.kind === 'enter_organization') await account().enterOrganization(action.organization_id, { plan: action.plan, redirect: action.redirect })
      else if (action.kind === 'switch_workspace') await account().switchWorkspace(action.organization_id, action.to)
      else if (action.kind === 'review_home_activation') {
        const response = await host.request(action.quote_path).catch(cause => { setFailedRead({ message: say(cause, 'read'), retry: () => void press(row) }); return undefined })
        if (response === undefined) return false
        setActivation({ action, review: parseActivationReview(response) })
      }
      else if (action.kind === 'catalog_list_edit') {
        if (!action.selected_ids?.length) throw new Error('The product to edit was not supplied.')
        if (action.mode === 'remove') {
          await writeListEdit(host, action, action.expected_ids.filter(item => !action.selected_ids!.includes(item)), action.expected_ids)
          await reload()
        } else setTargets(action)
      } else if (action.kind === 'remove_product_location') {
        await host.request(action.path, 'DELETE').catch(writeDone(host))
        host.changed?.()
        await host.openRoute({ to: action.return_to, presentation: 'page', replace: true })
      } else if (action.kind === 'request') {
        let response: unknown
        for (const request of action.requests) response = await host.request(request.path, request.method, request.body).catch(writeDone(host))
        // What the answer was to open or copy did not arrive.
        if (isWritten(response) && (action.open_response_url || action.copy_response_value)) throw response
        if (isRecord(response) && response.ok === false && typeof response.failure_path === 'string' && response.failure_path.startsWith('/dashboard/')) {
          await saved()
          await host.openRoute({ to: response.failure_path, presentation: 'page', replace: true })
          return false
        }
        if (action.open_response_url) {
          await host.openRoute({ to: (response as Record<string, string>)[action.open_response_url]!, presentation: 'external' })
          return
        }
        if (action.copy_response_value) {
          const value = isRecord(response) ? response[action.copy_response_value] : null
          if (typeof value !== 'string' || !value) throw new Error('The server did not return a value to copy.')
          if (!host.clipboard) throw new Error('Clipboard unavailable.')
          await host.clipboard.write(value)
          if (action.success_label) setSucceeded(action.success_label)
          return
        }
        const to = action.return_to
        const resume = await savedBefore(to)
        const leave = () => to ? openSaved({ to, presentation: 'page', replace: true }, resume) : Promise.resolve()
        if (!announce(response, () => { if (to) void act(leave) })) await leave()
        if (action.success_label) setSucceeded(action.success_label)
      } else if (action.kind === 'start_checkout') {
        const next = await billing().startCheckout(action.plan, action.return_to)
        if (next) await host.openRoute({ to: next, presentation: 'page', replace: true })
      } else if (action.kind === 'restore_subscription') { await billing().restoreSubscription(); await reload() }
      else if (action.kind === 'open_stripe_billing_portal') await billing().openBillingPortal()
      else if (action.kind === 'download') {
        await host.download!(action.filename, action.text !== undefined ? { text: action.text } : { path: action.path! })
      } else if (action.kind === 'delete_catalog_section') await deleteSection(action)
      else if (action.kind === 'link_login_provider') await account().linkProvider(action.provider, action.return_path)
      else if (action.kind === 'channex_setup') {
        // Channex prepares a home's property before its page opens; ask again until it is ready.
        for (let attempt = 0; attempt < 8; attempt++) {
          const started = await host.request(action.start_path, 'POST', { product_id: action.product_id })
          if (isRecord(started) && typeof started.url === 'string' && started.url.startsWith('https://')) { await host.openRoute({ to: started.url, presentation: 'external' }); setSetup(action); return }
          if (!isRecord(started) || started.preparing !== true) throw new Said(action.preparing)
          await new Promise(resolve => setTimeout(resolve, 2000))
        }
        throw new Said(action.preparing)
      } else if (action.kind === 'connect_integration') await account().connectIntegration(action.provider, action.scopes, action.params, action.return_path)
      else if (action.kind === 'impersonate_user') await account().impersonate(action.user_id, action.organization_id)
      else if (action.kind === 'revoke_login_session') { await account().revokeSession(action.token); await reload() }
      else if (action.kind === 'request_password_reset') await account().navigate(action.to)
      else if (action.kind === 'reauthenticate') await account().reauthenticate(action.return_path)
      else if (action.kind === 'open_billing_portal') {
        const { url } = await host.request(action.path, 'POST', { return_path: action.return_path }) as { url: string }
        await account().navigate(url)
      } else if (action.kind === 'print_itinerary') {
        if (!doc?.itinerary) throw new Error('A print_itinerary action came without its document\'s itinerary')
        host.printItinerary!(doc.itinerary)
      } else if (action.kind === 'set_device_appearance') throw new Error('set_device_appearance rows are drawn and pressed by Settings, not by the screen')
      else { const unhandled: never = action; return unhandled }
    })
  }
  const phone = useWindowDimensions().width < 768
  const footerGroups = phone ? doc?.groups?.filter(group => group.phone_footer) : undefined
  const scrollGroups = phone || host.titled ? doc?.groups?.filter(group => !group.phone_footer) : doc?.groups
  const rowGroups = (doc: CatalogScreenDocument, ink: CatalogInk, groups: CatalogScreenDocument['groups']) => <RowGroups doc={{ ...doc, groups }} ink={ink} route={opening ?? route} go={to => go(to)} busy={busy} unsaved={unsaved} editing={editing} copies={Boolean(host.clipboard)} visible={visible} valueFor={row => row.device_value === 'appearance' ? (host.appearance ? row.device_value_labels?.[host.appearance.read()] : undefined) : undefined} press={press}
    anchor={(id, view) => { if (view) anchors.current.set(id, view); else anchors.current.delete(id) }} />
  const leadingGroups = scrollGroups?.filter(group => group.before_fields)
  const content = (doc: CatalogScreenDocument, ink: CatalogInk, form?: React.ReactNode) => <>
      {!!(failure || oauth) && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure || oauth}</Text>}
      {unread ? <ReadFailure message={unread} retry={() => void reload()} color={ink.accent} label={unreadable?.retry_label} /> : null}
      {stored.result && stored.failure ? <ReadFailure message={stored.failure} retry={stored.retry} color={ink.accent} label={raw?.values_from?.retry_label} /> : null}
      {failedRead ? <ReadFailure {...failedRead} disabled={busy} color={ink.accent} /> : null}
      {!!succeeded && !(failure || unread || oauth) && <Text selectable accessibilityRole="alert" testID="catalog-succeeded" style={{ color: ink.success_accent }}>{succeeded}</Text>}
      <Issues doc={doc} ink={ink} />
      {raw && <BusinessCalendarControls doc={raw} host={host} ink={ink} go={go} saved={saved} selection={selection} route={route} headless={headless} />}
      {!doc.business_calendar?.header && <ViewBar doc={doc} ink={ink} go={go} press={row => void press(row)} headless={headless} />}
      {/* The review opens under the button that asks for it, above the listings. */}
      {activation && <ActivationPanel action={activation.action} review={activation.review} host={host} ink={ink} cancel={() => setActivation(undefined)}
        done={async sync => { setActivation(undefined); await saved(); if (sync) await host.openRoute({ to: activation.action.airbnb_to, presentation: 'page' }) }} />}
      <Gallery doc={doc} ink={ink} />
      <Artwork doc={doc} ink={ink} />
      <Intro doc={doc} ink={ink} go={go} press={row => void press(row)} />
      {searching ? <SearchBox doc={doc} ink={ink} query={query} setQuery={setQuery} close={() => { setQuery(''); setBox(current => ({ ...current, open: false })); void leaveMode('search').catch(cause => setFailure(say(cause))) }} /> : null}
      <Tiles doc={doc} ink={ink} query={cardPage ? '' : query} go={go} route={opening ?? route} />
      {failedCards && cardPage && doc.empty_illustration ? <FailureCard testID="catalog-page-failure" origin={host.apiBaseUrl} ink={ink} failure={{
        title: cardPage.failed_label, message: failedCards.message, retry_label: cardPage.retry_label, image: doc.empty_illustration,
        retry: () => void readCards(failedCards.path, failedCards.path !== firstCardPage),
      }} /> : null}
      {readingCards && cardPage ? <ActivityIndicator accessibilityLabel={cardPage.loading_label} /> : null}
      {cardPage && term && activeCards && !activeCards.cards.length && doc.search ? <Text style={{ color: ink.secondary }}>{doc.search.empty_label}</Text> : null}
      <Cards doc={doc.cards?.some(card => !offered(card.action)) ? { ...doc, cards: doc.cards.map(card => offered(card.action) ? card : { ...card, action: undefined, open_label: undefined }) } : doc} ink={ink} go={go} busy={busy} action={press} />
      <InstallPrompt doc={doc} host={host} ink={ink} />
      {(doc.date_grid || doc.year_grid) && <DateGrid grid={doc.date_grid} year={doc.year_grid} ink={ink} go={go} activeDay={doc.business_calendar?.day} selection={selection.selecting || selection.range ? selection : undefined} hideTitle={Boolean(doc.business_calendar?.header)} />}
      {(!cardPage || !term && !readingCards && !failedCards) && <EmptyState doc={doc} ink={ink} go={go} />}
      {doc.notification_control && <DeviceNotifications control={doc.notification_control} host={host} ink={ink} />}
      {leadingGroups?.length ? rowGroups(doc, ink, leadingGroups) : null}
      {doc.link_cards_before_fields && <LinkCards doc={doc} host={host} ink={ink} />}
      {form}
      {notice && doc.airbnb_notice ? <AirbnbNotice notice={doc.airbnb_notice} entries={notice.entries} host={host} ink={ink} done={() => { const next = notice.next; setNotice(undefined); next() }} /> : null}
      {doc.edit_label && doc.done_label ? <Pressable accessibilityRole="button" onPress={() => setEditing(!editing)} style={{ alignSelf: 'flex-start', padding: 12, borderRadius: 8, backgroundColor: ink.card }}>
        <Text style={{ color: ink.text }}>{editing ? doc.done_label : doc.edit_label}</Text></Pressable> : null}
      {provided.failure && unreadable ? <CatalogReadPlaceholder unread={unreadable.title} unreadable={unreadable}
        retry={provided.retry} scheme={scheme} origin={host.apiBaseUrl} /> : <RowsFromState state={provided} ink={ink} />}
      {doc.row_style === 'tiles' ? <RowTiles doc={doc} ink={ink} busy={busy} press={press} /> : !doc.selection && rowGroups(doc, ink, scrollGroups?.filter(group => !group.before_fields))}
      {doc.groups?.filter(group => group.list).map(group => <EditableList key={group.id} doc={doc} group={group} host={host} ink={ink} go={to => go(to)} saved={saved}
        confirm={action => asking.confirm({ title: action.title, description: action.detail, confirmLabel: action.label, cancelLabel: action.cancel_label })} />)}
      {doc.primary_action && !editing ? <PrimaryAction doc={doc} ink={ink} go={go} /> : null}
      {!doc.link_cards_before_fields && <LinkCards doc={doc} host={host} ink={ink} />}
      <FieldEdits doc={doc} host={host} ink={ink} saved={saved} />
      {doc.schedule_control && doc.availability_context && <Schedule key={endpoint} doc={doc} control={doc.schedule_control} context={doc.availability_context} host={host} ink={ink} route={route} saved={saved} close={() => host.closed?.()}
        readSchedule={scheduling => edit(current => current.availability_context ? { ...current, availability_context: { ...current.availability_context, scheduling } } : current)} />}
      {doc.location_hours && <Hours doc={doc} control={doc.location_hours} host={host} ink={ink} saved={saved} close={() => host.closed?.()} />}
      <AirbnbSync doc={doc} host={host} ink={ink} route={route} saved={saved} confirm={question => asking.confirm(question)} />
      <PlaceSearch doc={doc} host={host} ink={ink} saved={saved} />
      <Localization doc={doc} host={host} ink={ink} route={route} saved={saved} header={!headless} />
      <LogoEditor key={doc.logo_edit ? doc.logo_edit.path + JSON.stringify(doc.logo_edit.logos) : ''} doc={doc} host={host} ink={ink} saved={saved} />
      <OrganizationCalendar doc={doc} host={host} ink={ink} route={route} saved={saved} confirm={question => asking.confirm(question)} />
      {setup && <View role="group" style={{ gap: 12, padding: 16, borderWidth: 1, borderColor: ink.border, borderRadius: 12 }}>
        <Pressable accessibilityRole="button" disabled={busy} onPress={() => void act(async () => {
          const done = await host.request(setup.complete_path, 'POST', { product_id: setup.product_id })
          if (!isRecord(done) || done.success !== true) throw new Said(setup.preparing)
          setSetup(undefined)
          await saved()
        })} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.text }}><Text style={{ color: ink.background }}>{setup.done_label}</Text></Pressable></View>}
      {invitation && <InvitationPanel action={invitation} host={host} ink={ink} cancel={() => setInvitation(undefined)} />}
      {doc.more_label && shown < paged.length ? <Pressable accessibilityRole="button" onPress={() => setShown(shown + (doc.page_size ?? 0))} style={{ padding: 14, borderRadius: 8, backgroundColor: ink.card, alignItems: 'center' }}>
        <Text style={{ color: ink.text }}>{doc.more_label}</Text></Pressable> : null}
      <FooterLinks doc={doc} ink={ink} go={go} />
      {confirmation && <Confirmation key={confirmation.kind} action={confirmation} host={host} ink={ink} cancel={() => setConfirmation(undefined)} />}
      <TargetPicker action={targets} host={host} ink={ink} cancel={() => setTargets(undefined)} saved={saved} />
      {asking.dialog}
      {doc.bulk_edit && search.get('select') === '1' ? <BulkEdit doc={doc} bulk={doc.bulk_edit} host={host} ink={ink} saved={saved} close={() => leaveMode('select')} announce={announce} /> : null}
  </>
  // A calendar that a host fills with its own grid below takes the height of its controls; every other screen scrolls.
  const fit = Boolean(raw?.business_calendar?.operation)
  // The pane's side padding is drawn inside the scroll, so a form's footer and the scroll bar reach the pane's edges.
  const inset = useContext(SurfaceInset)
  // In a sheet as tall as its content, the screen and its scroll take the height of what they hold, and scroll only past the sheet's limit.
  const fitted = useContext(SurfaceFit)
  // A pull reads a list again. A form keeps what is being typed, and a sheet's pull closes it.
  const sheeted = useContext(InModal)
  const pull = usePull(reload, ink?.secondary)
  // A conversation whose read failed stays on what it showed and says so, with the read to try again.
  if (raw?.thread && ink) return <LinkOrigin.Provider value={host.apiBaseUrl}><View style={{ flex: 1, minHeight: 0, backgroundColor: ink.background }}>
    {unread ? <ReadFailure message={unread} retry={() => void reload()} color={ink.accent} label={unreadable?.retry_label} /> : null}
    <Thread doc={raw} host={host} ink={ink} route={route} /></View></LinkOrigin.Provider>
  const render = (doc: CatalogScreenDocument, ink: CatalogInk) => (form?: React.ReactNode, footer?: React.ReactNode) => <>
    {fit ? <View style={{ gap: doc.presentation.gap, paddingHorizontal: inset, paddingBottom: inset }}>{content(doc, ink, form)}</View>
      : <FieldScroll ref={scroller} refreshControl={sheeted || doc.fields.length ? undefined : pull.control} keyboardShouldPersistTaps="handled" style={[fitted?.scroll, (doc.floating_action || doc.pinned_action) && { flex: 1, minHeight: 0 }]}
        testID={cardPage ? 'catalog-card-scroll' : undefined}
        onLayout={cardPage ? ({ nativeEvent }) => { cardExtent.current.height = nativeEvent.layout.height; fillCards() } : undefined}
        onContentSizeChange={cardPage ? (_width, height) => { cardExtent.current.content = height; fillCards() } : undefined}
        onScroll={cardPage ? ({ nativeEvent }) => {
          if (nativeEvent.contentSize.height - nativeEvent.contentOffset.y - nativeEvent.layoutMeasurement.height < 240) moreCards()
        } : undefined} scrollEventThrottle={cardPage ? 32 : undefined}
        contentContainerStyle={{ flexGrow: 1, paddingHorizontal: inset, paddingBottom: inset }}>
        <View ref={scrolled} style={{ flexGrow: 1, gap: doc.compact_sheet ? 6 : doc.presentation.gap }}>{content(doc, ink, form)}</View>
      </FieldScroll>}
    {footerGroups?.length ? <View style={{ paddingHorizontal: inset, borderTopWidth: 1, borderTopColor: ink.border }}>
      <RowGroups doc={{ ...doc, groups: footerGroups }} ink={ink} route={opening ?? route} go={go} busy={busy} visible={visible} valueFor={() => undefined} press={press} />
    </View> : null}
    {footer}
    {!doc.save_label && doc.footer_action ? <SheetFooter ink={ink} save={offered(doc.footer_action.action) ? <Button testID={`catalog-${doc.footer_action.id}`} ink={ink} primary disabled={busy || Boolean(doc.footer_action.disabled)} label={doc.footer_action.label} onPress={() => press(doc.footer_action!)} /> : null}>
      <View>{doc.footer_action.lines?.map(line => <Text key={line} style={{ color: ink.text, fontSize: 16, lineHeight: 24, fontWeight: '600', fontVariant: ['tabular-nums'] }}>{line}</Text>)}</View>
    </SheetFooter> : null}
    {doc.pinned_action ? <PinnedAction item={doc.pinned_action} ink={ink} busy={busy} go={go} press={press} /> : null}
    {doc.floating_action && !editing ? <FooterAction item={doc.floating_action} ink={ink} go={go} /> : null}
  </>
  return <LinkOrigin.Provider value={host.apiBaseUrl}><MediaLibraryLabels.Provider value={doc?.media_library}><View style={{ ...fit ? {} : fitted ? fitted.column : { flex: 1 }, minHeight: 0, backgroundColor: ink?.background }}>
    {doc && ink ? doc.selection === 'single' && doc.rows.some(row => row.action?.kind === 'set_device_appearance')
      ? <Settings doc={doc} host={host} ink={ink} saved={saved} closed={() => host.closed?.()} render={render(doc, ink)} />
      : <CatalogForm route={route} doc={doc} waiting={valued?.waiting} runSave={act} host={host} ink={ink} saved={saved} savedBefore={savedBefore} go={goAfterSave} announce={announce} confirm={asking.confirm} retitle={setRetitled} toTop={() => scroller.current?.scrollTo({ y: 0, animated: false })} unsaved={setUnsaved} reveal={reveal} footerAction={row => void press(row)}
        render={render(doc, ink)} /> : <CatalogReadPlaceholder unread={unread} unreadable={unreadable} retry={() => void reload()} scheme={scheme} origin={host.apiBaseUrl} inset={inset} />}
    {doc?.done_label && !doc.edit_label && doc.back_to && ink ? <View style={{ paddingHorizontal: inset }}>
      <SaveBar ink={ink} fullWidth={!doc.compact_sheet} save={<Button ink={ink} label={doc.done_label} primary commit={!doc.compact_sheet} onPress={() => { void act(() => host.dismiss(doc.back_to!)) }} />} />
    </View> : null}
  </View></MediaLibraryLabels.Provider></LinkOrigin.Provider>
}

/**
 * A form opened over the screen that asked for it: the catalog document at `endpoint` in a page sheet under its title. A save closes it toward the
 * route the form returns to, as saved; its Cancel and the sheet's dismissal close it toward the same route unsaved. While a save is being sent
 * the sheet cannot be dismissed, and a sheet closes once. It stays mounted while closed, so iOS reports its dismissal (Dialog.tsx); each opening draws a new form
 * (the sheet's content is a new instance per opening), so a form opened again has no earlier error or edits.
 */
export function FormSheet({ host, endpoint, colorScheme, close, refresh }: {
  host: DashboardHost; endpoint: string | undefined; colorScheme?: 'light' | 'dark'; close(to?: string, saved?: boolean, onCancelled?: () => void): Promise<void>
  /** What a save changed is read again when the save lands after its form was replaced, which no longer closes anything. */
  refresh(): Promise<void>
}) {
  const systemScheme = useColorScheme()
  const ink = inkOf(dashboardPresentation, (colorScheme ?? systemScheme) === 'dark' ? 'dark' : 'light')
  const [head, setHead] = useState<CatalogHead>()
  // The open form's own dismissal, for the device's back and the sheet's swipe.
  const dismiss = useRef<() => void>(undefined)
  return <PageSheet visible={Boolean(endpoint)} title={head?.title} headingInContent={head?.heading_in_content} ink={ink} close={() => dismiss.current?.()}>
    {() => endpoint ? <FormSheetBody key={endpoint} host={host} endpoint={endpoint} colorScheme={colorScheme} close={close} refresh={refresh} ink={ink} titled={setHead} dismiss={dismiss} /> : null}
  </PageSheet>
}

function FormSheetBody({ host, endpoint, colorScheme, close, refresh, ink, titled, dismiss: dismissal }: {
  host: DashboardHost; endpoint: string; colorScheme?: 'light' | 'dark'; close(to?: string, saved?: boolean, onCancelled?: () => void): Promise<void>; refresh(): Promise<void>
  ink: ReturnType<typeof inkOf>; titled(head: CatalogHead | undefined): void; dismiss: React.RefObject<(() => void) | undefined>
}) {
  const say = useMessage()
  const [head, setHead] = useState<CatalogHead>()
  const [failure, setFailure] = useState('')
  const returnTo = useRef<string | undefined>(undefined)
  // The writes in flight, and whether the sheet has closed: a save that lands after its sheet closed must not close the screen opened since.
  const sending = useRef(0)
  const saved = useRef(false)
  const closed = useRef(false)
  // A form replaced while its save was in flight (its screen covered and shown again) is retired: its save closes nothing.
  const retired = useRef(false)
  useEffect(() => { retired.current = false; return () => { retired.current = true } }, [])
  const shut = useCallback((to?: string, saved?: boolean, onCancelled?: () => void) => {
    if (retired.current) {
      if (closed.current || !saved) return Promise.resolve()
      closed.current = true
      return refresh()
    }
    if (closed.current) return Promise.resolve()
    closed.current = true
    const resume = () => { closed.current = false; onCancelled?.() }
    return close(to, saved, resume).catch((cause: unknown) => { resume(); setFailure(say(cause)) })
  }, [close, refresh])
  const dismiss = useCallback(() => { if (!sending.current) void shut(returnTo.current, saved.current) }, [shut])
  useLayoutEffect(() => { dismissal.current = dismiss }, [dismiss])
  useLayoutEffect(() => { titled(head) }, [head])
  const read = useCallback((doc: CatalogScreenDocument) => { returnTo.current = doc.commit?.kind === 'submit_request' ? doc.commit.return_to : undefined }, [])
  const sheet = useMemo<DashboardHost>(() => ({ ...host, titled: next => { setHead(next); host.titled?.(next) }, closed: dismiss,
    changed: change => { saved.current = true; host.changed?.(change) },
    request: async (path, method, body, signal) => {
      if (!method || method === 'GET') return host.request(path, method, body, signal)
      sending.current++
      try { return await host.request(path, method, body, signal) } finally { sending.current-- }
    },
    openRoute: action => action.presentation === 'external' ? host.openRoute(action) : shut(action.to, true, action.onCancelled) }), [host, shut, dismiss])
  return <>
    {failure ? <Text accessibilityRole="alert" style={{ color: ink.accent, paddingHorizontal: 24 }}>{failure}</Text> : null}
    <SurfaceInset.Provider value={24}><Suspense fallback={<ActivityIndicator />}><CatalogScreen key={endpoint} host={sheet} endpoint={endpoint} colorScheme={colorScheme} read={read} headless /></Suspense></SurfaceInset.Provider>
  </>
}
