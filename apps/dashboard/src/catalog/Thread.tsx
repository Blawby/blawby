import { ReadFailure } from '../ReadFailure'
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Image, Keyboard, Platform, Pressable, ScrollView, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Text, TextInput } from '../Typography'
import { Modal } from '../Dialog'
import { screenAddress } from '../../../../shared/dashboard-route'
import { INBOX_FILTER_KEYS } from '../../../../shared/inbox-screen'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { newRequestId } from '../requestId'
import { FormSheet } from './CatalogScreen'
import { accountReservationPath, bookingEditorPath, conversationDeliveryFailed, isAirbnbSupport, type ConversationEntriesPage, type ConversationEntry, type ConversationMessage, type ConversationPage } from '../../../../shared/messages-contract'
import { groupConversationEntries, messageTimes } from '../../../../shared/message-times'
import { threadLabel, type ThreadLabelKey } from '../../../../shared/thread-labels'
import { receiveRouteDraft, type DashboardHost, type PickedPhoto, type PickedPhotos } from '../host'
import { DateTimeField } from '../DateTimeField'
import { alpha, tones, useMessage, Said, type CatalogInk } from './ink'
import { CalendarDays, Plus } from '../Glyphs'
import { ArrowUp, Clock } from '../ScreenGlyphs'
import { SurfaceBack, SurfacePath } from '../SaveBar'
import { useBreakpoints } from '../shell/breakpoints'
import type { ChecklistPhoto, ChecklistSubmissionView, TaskChecklist } from '../../../../shared/turnover-checklist-types'
import { ChecklistCard, ChecklistDetail, ChecklistSheet } from './ThreadChecklist'
import { ThreadOrder } from './ThreadOrder'
import { ThreadSheet } from './ThreadSheet'
import { Avatar } from './Rows'
import { stayChannelBadge } from '../../../../shared/stay-channels'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isPage = (value: unknown): value is ConversationPage => isRecord(value) && isRecord(value.conversation) && Array.isArray(value.entries) && isRecord(value.page)
const isEntries = (value: unknown): value is ConversationEntriesPage => isRecord(value) && Array.isArray(value.entries) && isRecord(value.page) && typeof value.conversation_id === 'string'

export type ThreadWords = (key: ThreadLabelKey, values?: Record<string, string | number>) => string

type ThreadEventLink = NonNullable<Extract<ConversationEntry, { type: 'event' }>['link']>

type Row =
  | { type: 'day'; key: string; label: string }
  | { type: 'event'; key: string; text: string; agreement?: true; link?: ThreadEventLink }
  | { type: 'reservation'; key: string; to: string; text: string | null }
  | { type: 'run'; key: string; mine: boolean; runs: ConversationMessage[] }
  | { type: 'failed_send'; key: string; send: NonNullable<ConversationPage['failed_sends']>[number] }

type SendAttempt = { key: string; body: string; photos: PickedPhoto[]; suggestion?: { generation_id: string; index: number } }

/** The server marks the first message of each run with its time; a run continues until the next mark. The booking's own line sits where it happened. */
function buildRows(page: ConversationPage, older: readonly ConversationEntriesPage[], before: number | null | undefined, reservationTo: string | null, viewerId: string, pending: ConversationMessage | null, times: ReturnType<typeof messageTimes>): Row[] {
  const read: ConversationEntry[] = []
  const seen = new Set<string>()
  const headIds = new Set(page.entries.map(item => item.id))
  for (const item of [...older.flatMap(entries => entries.entries).filter(item => !headIds.has(item.id)), ...page.entries]
    .filter(item => item.type !== 'day').sort((a, b) => a.sequence - b.sequence)) {
    if (seen.has(item.id)) continue
    read.push(item)
    seen.add(item.id)
  }
  const items = [...groupConversationEntries(read, times), ...(pending && !seen.has(pending.id) ? [pending] : [])]
  const out: Row[] = []
  const { reservation } = page.conversation
  const reservationDay = reservation && times.day(new Date(reservation.at))
  const oldest = items.find(item => item.type !== 'day')
  let reservationPending = Boolean(reservationTo && reservation && (before == null || (oldest && oldest.sent_at <= reservation.at)))
  let day: string | undefined
  const placeReservation = () => {
    if (!reservationPending || !reservationDay || !reservationTo) return
    reservationPending = false
    if (day !== reservationDay.id) { day = reservationDay.id; out.push({ type: 'day', key: day, label: reservationDay.label }) }
    out.push({ type: 'reservation', key: 'reservation', to: reservationTo, text: reservation?.confirmation?.text ?? null })
  }
  // A scheduled message that never reached the thread sits where it was to go, once the history before it is read.
  const failed = (page.failed_sends ?? []).filter(send => before == null || (oldest !== undefined && oldest.sent_at <= send.sent_at))
  const placeFailed = (until?: string) => {
    while (failed.length && (until === undefined || failed[0]!.sent_at < until)) {
      const send = failed.shift()!
      out.push({ type: 'failed_send', key: `failed:${send.id}`, send })
    }
  }
  for (const [index, item] of items.entries()) {
    if (item.type !== 'day') placeFailed(item.sent_at)
    if (item.type === 'day') {
      const next = items[index + 1]
      if (reservation && item.id !== reservationDay?.id && next && next.type !== 'day' && next.sent_at > reservation.at) placeReservation()
      if (day !== item.id) out.push({ type: 'day', key: item.id, label: item.label })
      day = item.id
      continue
    }
    if (reservationPending && item.id === reservation?.confirmation?.message_id) { placeReservation(); continue }
    if (reservation && item.sent_at > reservation.at) placeReservation()
    if (item.type === 'event') { out.push({ type: 'event', key: item.id, text: item.text, ...(item.agreement ? { agreement: true as const } : {}), ...(item.link ? { link: item.link } : {}) }); continue }
    const last = out.at(-1)
    const mine = item.author_user_id === viewerId
    if (item.time === null && last?.type === 'run' && last.mine === mine && last.runs[0]!.author_user_id === item.author_user_id && last.runs[0]!.author === item.author) last.runs.push(item)
    else out.push({ type: 'run', key: item.id, mine, runs: [item] })
  }
  placeReservation()
  placeFailed()
  return out
}

/** A moment as this device's wall clock, YYYY-MM-DDTHH:MM, which a date-and-time field shows and `new Date` reads back as local time. */
const localNow = (at: string | number = Date.now()) => { const date = new Date(at); return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) }
/** A web link in a message opens: text is split around https:// addresses, never rendered as markup. Blawby's own link is drawn as its label. */
const linkParts = (text: string, links: ConversationMessage['links'] = []) => links.reduce((body, { label, url }) => body.replace(`${label}:\n${url}`, () => url), text)
  .split(/(https:\/\/[^\s]+)/u).filter(Boolean).map(part => ({ text: links.find(({ url }) => url === part)?.label ?? part, to: part.startsWith('https://') ? part : undefined }))

/** A conversation: its transcript, its composer, and the sheet of who is in it. Every word is the document's; every read and write is the messages API's. */
export function Thread({ doc, host, ink, route }: { doc: CatalogScreenDocument; host: DashboardHost; ink: CatalogInk; route: string | undefined }) {
  const say = useMessage(undefined, host)
  const data = doc.thread!
  const back = useContext(SurfaceBack)
  const active = useContext(SurfacePath) === data.path
  const compact = !useBreakpoints().md
  const L: ThreadWords = useCallback((key, values) => threadLabel(data.labels, key, values), [data.labels])
  const [page, setPage] = useState<ConversationPage>(data.page)
  // A conversation opened on a document read earlier takes the transcript of the document read when it opened; the draft is the reader's.
  const shownPage = useRef(data.page)
  if (shownPage.current !== data.page) {
    shownPage.current = data.page
    setPage(data.page)
  }
  const [older, setOlder] = useState<ConversationEntriesPage[]>([])
  const [failure, setFailure] = useState('')
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  // A reservation's Manage guests/clients link arrives as ?manage=guests|clients: the people sheet opens with its management controls.
  const manageIntent = new URLSearchParams((route ?? '').split('?')[1] ?? '').get('manage') === (data.party)
  const [sheet, setSheet] = useState(manageIntent)
  // Arriving at this conversation with the management query while it is already open (a reservation beside it) opens the sheet; closing it stays the reader's.
  useEffect(() => { if (manageIntent) setSheet(true) }, [manageIntent])
  // A conversation read in a hidden tab is not read: its messages wait until the page is shown.
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden')
  useEffect(() => {
    if (typeof document === 'undefined') return
    const change = () => setVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', change)
    return () => document.removeEventListener('visibilitychange', change)
  }, [])
  const [checklist, setChecklist] = useState<{ checklist: TaskChecklist; path: string } | null>(null)
  const [submitted, setSubmitted] = useState<{ checklist: ChecklistSubmissionView; taken: string; assignee?: string } | null>(null)
  const [viewer, setViewer] = useState<{ photos: string[]; at: number } | null>(null)
  const [photos, setPhotos] = useState<PickedPhoto[]>([])
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [generationId, setGenerationId] = useState<string | null>(null)
  const [usedSuggestion, setUsedSuggestion] = useState<{ generation_id: string; index: number } | null>(null)
  const [suggesting, setSuggesting] = useState(false)
  // A suggestion's own failure, shown with its Retry; any other failure is not one Retry can fix.
  const [suggestFailure, setSuggestFailure] = useState('')
  const [deliveryDetails, setDeliveryDetails] = useState<string | null>(null)
  const [sendAt, setSendAt] = useState<string | null>(null)
  const [scheduling, setScheduling] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [notice, setNotice] = useState('')
  const [reporting, setReporting] = useState<ConversationMessage | null>(null)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  // A message action that names a document opens it over the thread; leaving it by save, cancel or back closes it.
  const [opened, setOpened] = useState<string | null>(null)
  const attempt = useRef<SendAttempt | null>(null)
  // Photo messages the server would not take: each stays in the conversation as Not delivered until Try again sends it.
  const [unsent, setUnsent] = useState<SendAttempt[]>([])
  const scroller = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const nearEnd = useRef(!data.message_id)
  const focusedMessage = useRef<Pick<React.ComponentRef<typeof View>, 'measureLayout'>>(null)
  const attachFocusedMessage = useCallback((node: typeof focusedMessage.current) => { focusedMessage.current = node }, [])
  const focusRef = (id: string) => id === data.message_id ? attachFocusedMessage : undefined
  const revealedMessage = useRef<string>(undefined)
  const revealMessage = () => {
    const messageId = data.message_id
    const container = scroller.current?.getInnerViewRef()
    if (!messageId || revealedMessage.current === messageId || !container) return
    focusedMessage.current?.measureLayout(container, (_x, y, _width, height) => {
      if (height <= 0 || revealedMessage.current === messageId) return
      revealedMessage.current = messageId
      scroller.current?.scrollTo({ y: Math.max(0, y - 16), animated: false })
    })
  }
  const readThrough = useRef<string | null>(null)
  const olderCount = useRef(0)
  olderCount.current = older.length
  const latest = useRef(0)
  const conversation = page.conversation
  const query = new URLSearchParams((route ?? '').split('?')[1] ?? '')
  const requestingChange = data.personal && query.get('intent') === 'booking-change' && Boolean(conversation.booking_id) && conversation.composer.channel === 'email'
  const [changeSent, setChangeSent] = useState(false)

  const reservationTo = conversation.booking_id ? data.reservation_to ?? null : null
  const agreementTo = conversation.booking_id && conversation.kind !== 'team'
    ? data.personal ? `${accountReservationPath(data.conversation_id)}/agreement/sign` : `${bookingEditorPath(data.org_slug!, conversation.booking_id)}/agreement` : null

  const [refreshFailure, setRefreshFailure] = useState('')

  /** Reads the head again, and the older pages the reader had loaded, so deleted or edited messages leave the transcript. */
  const refresh = useCallback(async (changed: boolean | 'order' = false) => {
    if (changed) host.changed?.(changed === 'order' ? { kind: 'order', documents: [] } : undefined)
    const read = ++latest.current
    try {
      let head: ConversationPage, pages: ConversationEntriesPage[], count: number
      // An older page the reader loads while this read is in flight changes the count: read again so that page stays.
      do {
        count = olderCount.current
        const query = new URLSearchParams({ view: 'thread', ...data.message_id && { message_id: data.message_id } })
        const first = await host.request(`${data.api_path}?${query}`)
        if (!isPage(first)) throw new Error('Invalid conversation page')
        head = first; pages = []
        let cursor = head.page.before
        for (let remaining = count; cursor != null && remaining > 0; remaining--) {
          const previous = await host.request(`${data.api_path}?before=${cursor}`)
          if (!isEntries(previous)) throw new Error('Invalid conversation history page')
          pages.unshift(previous)
          cursor = previous.page.before
        }
        if (latest.current !== read) return
      } while (olderCount.current !== count)
      setPage(head); setOlder(pages); setRefreshFailure('')
    } catch (cause) {
      if (latest.current === read) setRefreshFailure(say(cause, 'document', L('cms.loaded_messages_could_not_be_refreshed')))
    }
  }, [host, data.api_path, data.message_id, L, say])

  useEffect(() => host.subscribeRefresh(() => void refresh()), [host, refresh])
  useEffect(() => host.subscribeConversation?.(data.conversation_id, () => void refresh()), [host, data.conversation_id, refresh])

  const before = older.length ? older[0]!.page.before : page.page.before
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [olderFailure, setOlderFailure] = useState('')
  const loadOlder = async () => {
    if (before == null || loadingOlder) return
    setLoadingOlder(true); setOlderFailure('')
    const read = latest.current
    try {
      const previous = await host.request(`${data.api_path}?before=${before}`)
      if (!isEntries(previous) || previous.conversation_id !== data.conversation_id) throw new Error('Invalid older messages page')
      // A refresh that started meanwhile has read the window afresh: this page may hold a message it dropped.
      if (latest.current !== read) return
      nearEnd.current = false
      olderCount.current += 1
      setOlder(current => [previous, ...current])
    } catch (cause) { if (latest.current === read) setOlderFailure(say(cause, 'read', L('cms.older_messages_could_not_be_loaded'))) } finally { setLoadingOlder(false) }
  }

  const pending: ConversationMessage | null = sending && attempt.current ? {
    type: 'message', id: `pending:${attempt.current.key}`, sequence: Number.MAX_SAFE_INTEGER, side: data.personal ? 'guest' : 'business', author: L('cms.you_08b041'), author_user_id: data.viewer_user_id,
    author_kind: data.personal ? 'guest' : 'member', automatic: false, job: false, deliveries: [], sent_at: new Date().toISOString(), time: L('cms_metadata.messages.sending'), body: attempt.current.body || null,
    photos: attempt.current.photos.map((photo, at) => ({ id: `${attempt.current!.key}:${at}`, url: photo.preview, thumbnail_url: photo.preview, width: null, height: null })), files: [], unshown_files: 0, receipt: null, retryable: false,
  } : null
  const rows = useMemo(() => buildRows(page, older, before, reservationTo, data.viewer_user_id, pending, messageTimes(Intl.DateTimeFormat().resolvedOptions().timeZone, new Date(), data.locale, { today: L('cms.today'), yesterday: L('cms_metadata.messages.yesterday') })), [page, older, before, reservationTo, data.viewer_user_id, pending?.id])
  const empty = before == null && !unsent.length && !rows.some(row => row.type === 'run' || row.type === 'failed_send')
  const bookingLine = conversation.reservation?.summary
  const title = empty && conversation.customer_name ? conversation.customer_name : conversation.title
  const newest = page.entries.findLast(entry => entry.type !== 'day')
  const newestBusinessId = page.entries.findLast(entry => entry.type === 'message' && entry.side === 'business')?.id

  // A conversation on screen reads through to its newest message, one position for this reader.
  const [readError, setReadError] = useState('')
  const readNewest = useCallback(async () => {
    if (!active || !visible) return
    if (!newest || newest.sequence <= (page.page.read_through ?? 0)) return
    if (!page.entries.some(entry => entry.type !== 'day' && (entry.type !== 'message' || entry.author_user_id !== data.viewer_user_id))) return
    if (readThrough.current === newest.id) return
    readThrough.current = newest.id
    try {
      const result = await host.request(`${data.api_path}/read`, 'POST', { message_id: newest.id })
      if (!isRecord(result) || result.read !== true) throw new Said(L('cms.message_read_state_could_not_be_saved'))
      setReadError('')
    } catch (cause) { readThrough.current = null; setReadError(say(cause)) }
  }, [newest?.id, page.page.read_through, host, data.api_path, data.viewer_user_id, L, active, visible])
  useEffect(() => { void readNewest() }, [readNewest])
  // A message arriving while someone reads back leaves them where they were; one at the end follows.
  useEffect(() => { if (nearEnd.current && (!data.message_id || revealedMessage.current === data.message_id)) requestAnimationFrame(() => scroller.current?.scrollToEnd({ animated: false })) }, [rows.length, newest?.id, pending?.id, unsent.length])

  // Opening the keyboard to write shows the newest message above the composer, as iOS Messages does: the keyboard is up by now, so the end is final.
  useEffect(() => {
    if (Platform.OS === 'web') return
    const shown = Keyboard.addListener('keyboardDidShow', () => {
      if (!composer.current?.isFocused()) return
      nearEnd.current = true
      scroller.current?.scrollToEnd({ animated: true })
    })
    return () => shown.remove()
  }, [])

  const channel = conversation.composer.channel
  const maxPhotos = channel === 'airbnb' ? 1 : 10
  const guestThread = conversation.kind !== 'team'
  const airbnbSupport = isAirbnbSupport(conversation)
  const latestGuestMessage = guestThread && !airbnbSupport ? (() => { const last = page.entries.findLast(entry => entry.type === 'message'); return last?.type === 'message' && last.side === 'guest' ? last.id : null })() : null
  const suggestionsOn = host.suggestedReplies?.read() === true && Boolean(latestGuestMessage) && !data.personal
  useEffect(() => { setSuggestions([]); setSuggestFailure('') }, [latestGuestMessage])
  useEffect(() => { if (!draft.trim()) setUsedSuggestion(null) }, [draft])
  // A card on Today opens the conversation with its message written; the owner reviews and sends it.
  useEffect(() => {
    if (!active || !visible) return
    return receiveRouteDraft(data.path, written => setDraft(current => current.trim() ? `${current}\n${written}` : written))
  }, [data.path, active, visible])
  // Chosen, pasted or picked, photos join up to the message's limit; any that do not fit, and any the device could not read, are said by name.
  const photoLimit = channel === 'airbnb' ? L('cms.send_one_photo_at_a_time_to_airbnb') : L('cms.a_message_can_carry_at_most_10_photos')
  const attach = useRef((_picked: PickedPhotos) => {})
  attach.current = picked => {
    const room = Math.max(0, maxPhotos - photos.length)
    if (picked.photos.length) setPhotos(current => [...current, ...picked.photos.slice(0, room)])
    const said = [...picked.refused, ...picked.photos.length > room ? [photoLimit] : []]
    setFailure(said.join(' '))
  }
  // Instagram and Facebook replies carry text only; every other conversation, a team's included, carries photos.
  const photosAllowed = Boolean(host.photos) && channel !== 'instagram' && channel !== 'facebook'
  const composer = useRef<React.ComponentRef<typeof TextInput>>(null)
  // The host follows up with the cleaner who submitted a checklist by their first name; the cleaner reading their own has no one to message.
  const firstName = (userId: string | undefined) => userId && userId !== data.viewer_user_id ? conversation.participants.find(person => person.id === userId)?.name.trim().split(/\s+/)[0] : undefined
  const [composerHeight, setComposerHeight] = useState(44)
  const composerBox = { padding: 12, borderWidth: 1, fontSize: 14, lineHeight: 20 } as const
  // A paste into the composer adds the images copied with it, where the device pastes files.
  useEffect(() => {
    const node = composer.current as unknown as Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | null
    const pasted = host.photos?.carried
    if (!photosAllowed || !pasted || typeof node?.addEventListener !== 'function') return
    const onPaste = (event: Event) => {
      // The photos join the composer as it is when they are ready, not as it was when the paste began.
      void pasted(event, data.photo_upload).then(picked => attach.current(picked), (cause: unknown) => setFailure(say(cause)))
    }
    node.addEventListener('paste', onPaste)
    return () => node.removeEventListener('paste', onPaste)
  }, [host.photos, photosAllowed, data.photo_upload, say])
  const guestPath = `/api/dashboard/organizations/${encodeURIComponent(conversation.organization_id)}/guest-threads/${encodeURIComponent(data.conversation_id)}`
  const suggest = async () => {
    if (!latestGuestMessage || suggesting) return
    setSuggesting(true); setSuggestions([]); setSuggestFailure('')
    try {
      const result = await host.request(`${guestPath}/suggested-reply`, 'POST')
      if (!isRecord(result) || typeof result.generation_id !== 'string' || !Array.isArray(result.suggestions) || !result.suggestions.every(option => typeof option === 'string')) throw new Error('Invalid suggested replies response')
      setGenerationId(result.generation_id); setSuggestions(result.suggestions as string[])
    } catch (cause) { setSuggestFailure(say(cause, 'write', L('cms.suggested_replies_could_not_be_generated'))) } finally { setSuggesting(false) }
  }
  const useSuggestion = (option: string, index: number) => { setDraft(option); setUsedSuggestion(generationId ? { generation_id: generationId, index } : null); setSuggestions([]) }
  const addPhoto = async () => {
    setAdding(false); setFailure('')
    try {
      if (!host.photos) throw new Said(L('cms.the_photo_could_not_be_read'))
      if (photos.length >= maxPhotos) throw new Said(photoLimit)
      const picked = await host.photos.pick(data.photo_upload, maxPhotos - photos.length)
      attach.current(picked)
    } catch (cause) { setFailure(say(cause)) }
  }
  const schedule = () => {
    const instant = new Date(scheduling ?? '')
    if (Number.isNaN(instant.getTime()) || instant.getTime() <= Date.now()) { setFailure(L('cms.choose_a_time_in_the_future')); return }
    setSendAt(instant.toISOString()); setScheduling(null); setFailure('')
  }
  const incompatible = channel === 'airbnb' && Boolean(draft.trim()) && photos.length > 0
  const send = async (again?: SendAttempt) => {
    const body = again ? again.body : draft.trim()
    const sendingPhotos = again ? again.photos : photos
    if ((!body && !sendingPhotos.length) || sending || (!again && (incompatible || Boolean(sendAt && photos.length)))) return
    const suggestion = usedSuggestion ? { suggestion: usedSuggestion } : {}
    setSending(true); setFailure(''); setNotice('')
    nearEnd.current = true
    // A photo that finished joining while this was sending stays for the next message.
    const clearComposer = () => {
      const sentPhotos = new Set(sendingPhotos)
      setDraft(''); setPhotos(current => current.filter(photo => !sentPhotos.has(photo))); setUsedSuggestion(null)
    }
    // A retry borrows the attempt: a message still waiting in the composer keeps its own key.
    const composed = again ? attempt.current : null
    try {
      if (sendAt && !again) {
        const scheduled = await host.request(`${guestPath}/send-later`, 'POST', { body, due_at: sendAt, ...suggestion })
        if (!isRecord(scheduled) || !isRecord(scheduled.message)) throw new Said(L('cms.the_message_could_not_be_scheduled'))
        host.changed?.()
        setDraft(''); setSendAt(null); setUsedSuggestion(null); setNotice(L('cms.message_scheduled'))
        return
      }
      if (again) {
        attempt.current = again
        setUnsent(current => current.filter(item => item.key !== again.key))
      } else if (!attempt.current || attempt.current.body !== body || attempt.current.photos.length !== photos.length || attempt.current.photos.some((photo, at) => photo.file !== photos[at]!.file)) {
        attempt.current = { key: newRequestId(), body, photos, ...usedSuggestion ? { suggestion: usedSuggestion } : {} }
      }
      const current = attempt.current!
      const sent = await (current.photos.length
        ? host.photos!.post(data.api_path, { body, idempotency_key: current.key, ...(current.suggestion ? { suggestion: JSON.stringify(current.suggestion) } : {}) }, current.photos.map((photo): [string, PickedPhoto] => ['photos', photo]))
        : host.request(data.api_path, 'POST', { body, idempotency_key: current.key, ...(current.suggestion ? { suggestion: current.suggestion } : {}) }))
      if ((!isRecord(sent) || !isRecord(sent.message))) throw new Said(L('cms.failed_to_send_reply'))
      attempt.current = composed
      if (!again) clearComposer()
      if (requestingChange) setChangeSent(true)
      await refresh(true)
    } catch (cause) {
      const refused = attempt.current
      if (refused?.photos.length) {
        attempt.current = composed
        setUnsent(current => [...current, refused])
        if (!again) clearComposer()
      }
      setFailure(say(cause))
    } finally { setSending(false) }
  }

  const reportKeys = useRef(new Map<string, string>())
  const [reportReason, setReportReason] = useState('')
  const [reportBusy, setReportBusy] = useState(false)
  const report = async () => {
    if (!reporting || !reportReason.trim() || reportBusy) return
    const key = reportKeys.current.get(reporting.id) ?? newRequestId()
    reportKeys.current.set(reporting.id, key)
    setReportBusy(true); setFailure('')
    try {
      const result = await host.request(`/api/dashboard/team/threads/${encodeURIComponent(data.conversation_id)}/messages/${encodeURIComponent(reporting.id)}/report`, 'POST', { reason: reportReason.trim(), idempotency_key: key })
      if (!isRecord(result) || !isRecord(result.report)) throw new Said(L('cms.the_report_could_not_be_sent'))
      reportKeys.current.delete(reporting.id)
      setReporting(null); setReportReason('')
    } catch (cause) { setFailure(say(cause)) } finally { setReportBusy(false) }
  }

  const retry = async (messageId: string) => {
    setResending(messageId)
    try {
      await host.request(`/api/dashboard/organizations/${encodeURIComponent(conversation.organization_id)}/guest-threads/${encodeURIComponent(data.conversation_id)}/operations/retry`, 'POST', { message_id: messageId, idempotency_key: messageId })
      await refresh(true)
    } catch (cause) { setFailure(say(cause)) } finally { setResending(null) }
  }

  // Resend: the scheduled message sent now; the transcript read again shows it sent, or failed with its new reason.
  const [resending, setResending] = useState<string | null>(null)
  // The Not delivered mark whose Try again is offered: tapping the mark offers it, as iOS Messages does.
  const [offered, setOffered] = useState<string | null>(null)
  const resend = async (id: string) => {
    if (!data.org_slug) return
    setResending(id)
    try {
      await host.request(`/api/dashboard/scheduled-guest-messages/${encodeURIComponent(id)}/resend?${new URLSearchParams({ org: data.org_slug })}`, 'POST', {})
      await refresh(true)
    } catch (cause) { setFailure(say(cause)) } finally { setResending(null) }
  }

  // A job done, accepted or handed on: the task API's own call, then the transcript again.
  const [closing, setClosing] = useState(false)
  const [checklistFailure, setChecklistFailure] = useState<{ message: string; retry(): void }>()
  const [declining, setDeclining] = useState<string | null>(null)
  const done = async (messageId: string) => {
    const taskId = page.job_actions?.[messageId]
    if (!taskId || closing) return
    setClosing(true); setFailure(''); setChecklistFailure(undefined)
    const path = `/api/organizations/${encodeURIComponent(conversation.organization_id)}/tasks/${encodeURIComponent(taskId)}`
    try {
      // A turnover at a home with a checklist opens the checklist instead, read as the job stands now.
      const read = await host.request(path).catch(cause => {
        setChecklistFailure({ message: say(cause, 'read', L('cms.done_could_not_be_saved')), retry: () => void done(messageId) })
        return undefined
      })
      if (read === undefined) return
      const task = isRecord(read) && isRecord(read.task) && read.task.id === taskId ? read.task : null
      if (!task || (task.checklist !== null && !(isRecord(task.checklist) && Array.isArray(task.checklist.items)))) throw new Said(L('cms.done_could_not_be_saved'))
      if (task.checklist) { setChecklist({ checklist: task.checklist as unknown as TaskChecklist, path: `${path}/complete` }); return }
      await host.request(`${path}/complete`, 'POST', {})
      await refresh(true)
    } catch (cause) { setFailure(say(cause)) } finally { setClosing(false) }
  }
  const respond = async (messageId: string, action: 'accept' | 'decline', reason?: string | null) => {
    const job = page.job_responses?.[messageId]
    if (!job || closing) return
    setClosing(true); setFailure('')
    try {
      await host.request(`/api/organizations/${encodeURIComponent(conversation.organization_id)}/tasks/${encodeURIComponent(job.task_id)}/${action}`, 'POST', { version: job.version, ...(action === 'decline' ? { reason: reason ?? null } : {}) })
      setDeclining(null)
      await refresh(true)
    } catch (cause) { setFailure(say(cause)) } finally { setClosing(false) }
  }

  const counterparts = conversation.participants.filter(person => person.role !== page.viewer_role).slice(0, 3)
  // Airbnb Support is Airbnb writing: its one logo heads the case and stands beside its messages, never beside a teammate's.
  const supportFace = { name: L('cms.airbnb_support'), image: stayChannelBadge('airbnb') }
  const headerPeople = airbnbSupport ? [supportFace] : conversation.kind === 'team' ? conversation.participants.slice(0, 3) : counterparts.length ? counterparts : [{ name: conversation.customer_name ?? conversation.title, image: null }]
  const open = (to: string) => {
    const filters = new URLSearchParams([...query].filter(([key]) => INBOX_FILTER_KEYS.some(filter => filter === key)))
    void host.openRoute({ to: to === reservationTo ? screenAddress(to, filters) : to, presentation: 'page' })
  }
  const eventLink = (link: ThreadEventLink) => Platform.OS === 'web'
    ? { href: `${link.endpoint}?open=browser`, accessibilityRole: 'link' as const }
    : { onPress: () => void openEventLink(link), accessibilityRole: 'link' as const }
  const openEventLink = async (link: ThreadEventLink) => {
    setFailure('')
    try {
      const result = await host.request(link.endpoint)
      if (!isRecord(result) || typeof result.url !== 'string') throw new Said(L('cms.condition_link_unavailable'))
      await host.openRoute({ to: result.url, presentation: 'external' })
    } catch (cause) { setFailure(say(cause)) }
  }
  // The conversation is gone from this reader's list: the list reads again, then it opens.
  // Leaving returns to the mailbox the conversation was opened from.
  const left = () => { host.changed?.(); void host.openRoute({ to: data.path.slice(0, data.path.lastIndexOf('/')), presentation: 'page' }) }
  const sessionTo = !data.personal && conversation.session
    ? `/dashboard/${encodeURIComponent(data.org_slug!)}/calendar/sessions/${encodeURIComponent(conversation.session.id)}?${new URLSearchParams({ date: conversation.session.date, product_id: conversation.session.product_id })}` : null
  const scheduledTo = data.scheduled_to
  const text = { color: ink.text } as const
  const round = (label: string, Glyph: typeof Clock, onPress: () => void, disabled = false, primary = false) => <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} disabled={disabled} hitSlop={4}
    style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: primary && !disabled ? ink.text : ink.border }}>
    <Glyph size={19} color={disabled ? ink.disabled : primary ? ink.background : ink.text} /></Pressable>
  const button = (label: string, onPress: () => void, disabled = false, testID?: string) => <Pressable accessibilityRole="button" accessibilityLabel={label} testID={testID} disabled={disabled} onPress={onPress}
    style={{ paddingVertical: 10, paddingHorizontal: 16, borderRadius: 20, borderWidth: 1, borderColor: ink.border, backgroundColor: ink.card }}><Text style={{ color: disabled ? ink.disabled : ink.text, fontWeight: '600' }}>{label}</Text></Pressable>

  // A message that was not delivered says so under it with a red "!", as iOS Messages does; tapping it offers Try again when it can be sent again.
  const notDelivered = (key: string, text: string, again: (() => void) | null, marked = true) => <View testID="conversation-not-delivered" style={{ alignItems: 'flex-end', gap: 6 }}>
    <Pressable accessibilityRole={again ? 'button' : 'text'} accessibilityLabel={again ? `${text}. ${L('cms.try_again')}` : text} disabled={!again} hitSlop={8}
      onPress={() => setOffered(offered === key ? null : key)} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Text style={{ fontSize: 12, color: marked ? tones(ink).error : ink.secondary }}>{text}</Text>
      {marked ? <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: tones(ink).error, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: ink.background, fontSize: 12, lineHeight: 14, fontWeight: '700' }}>!</Text></View> : null}
    </Pressable>
    {again && offered === key ? button(L('cms.try_again'), () => { setOffered(null); again() }, resending !== null || sending, 'conversation-try-again') : null}
  </View>

  const renderNotificationFailures = (entry: ConversationMessage, mine: boolean) => {
    if (conversation.kind !== 'team') return null
    const failed = entry.deliveries.filter(delivery => delivery.status === 'failed')
    if (!failed.length) return null
    const reasons = [...new Set(failed.flatMap(delivery => delivery.error ? [delivery.error] : []))]
    const expanded = deliveryDetails === entry.id
    return <View style={{ alignItems: mine ? 'flex-end' : 'flex-start', gap: 2 }}>
      <Text style={{ fontSize: 12, color: ink.accent }}>{L('cms.message_saved_value_1', { value_1: failed.length === 1 ? L('cms.a_notification_failed') : L('cms.value_1_notifications_failed', { value_1: failed.length }) })}
        {reasons.length ? <Text accessibilityRole="button" aria-expanded={expanded} style={{ textDecorationLine: 'underline' }} onPress={() => setDeliveryDetails(expanded ? null : entry.id)}>{` · ${L('cms.delivery_error_details')}`}</Text> : null}</Text>
      {expanded ? reasons.map(reason => <Text key={reason} style={{ fontSize: 12, color: ink.secondary }}>{reason}</Text>) : null}
    </View>
  }

  const renderRun = (row: Extract<Row, { type: 'run' }>) => {
    const first = row.runs[0]!
    const team = conversation.kind === 'team'
    const person = first.author_user_id === null ? undefined : conversation.participants.find(candidate => candidate.id === first.author_user_id)
    if (team && row.runs.every(entry => entry.automatic)) return <View key={row.key} style={{ alignItems: 'center', gap: 8, marginVertical: 8 }}>{row.runs.map(entry => entry.job
      ? <View key={entry.id} testID="conversation-job-card" ref={focusRef(entry.id)} style={{ width: '100%', maxWidth: 448, padding: doc.presentation.card_padding, borderRadius: doc.presentation.corner_radius, backgroundColor: ink.card, gap: 6,
        boxShadow: [{ offsetX: 0, offsetY: doc.presentation.shadow_offset_y, blurRadius: doc.presentation.shadow_radius, color: alpha(ink.shadow, doc.presentation.shadow_opacity) }] }}>
        {/* The job's state follows its name in the same words' colour; a job nobody has accepted has none to say. */}
        <Text style={{ color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{[L('cms.job'), entry.job_status === 'done' ? L('cms.done') : entry.job_status === 'cancelled' ? L('cms.cancelled') : entry.job_status === 'skipped' ? L('cms.skipped')
          : entry.job_confirmation === 'confirmed' ? L('cms.confirmed') : ''].filter(Boolean).join(' · ')}</Text>
        <Text style={{ ...text, fontWeight: '600', fontSize: 16 }}>{entry.body}</Text>
        <ThreadPhotos photos={entry.photos} label={n => L('cms.open_photo_value_1_of_value_2', { value_1: n, value_2: entry.photos.length })} open={at => setViewer({ photos: entry.photos.map(photo => photo.url), at })} ink={ink} />
        {page.job_responses?.[entry.id] ? <View style={{ flexDirection: 'row', gap: 8 }}>{button(L('cms.accept'), () => void respond(entry.id, 'accept'), closing)}{button(L('cms.can_t_do_it'), () => setDeclining(entry.id), closing)}</View> : null}
        {page.job_actions?.[entry.id] && !page.job_responses?.[entry.id] ? button(page.job_checklists?.includes(entry.id) ? L('cms.open_checklist') : L('cms.done'), () => void done(entry.id), closing, 'conversation-job-done') : null}
        {renderNotificationFailures(entry, row.mine)}
      </View>
      : <Text key={entry.id} ref={focusRef(entry.id)} style={{ color: ink.secondary, textAlign: 'center' }}>{entry.body}</Text>)}</View>
    // Another person's run carries their circle at its foot, beside the last message, as Vue's and Airbnb's.
    const face = airbnbSupport && first.side === 'guest' ? supportFace : { name: first.author, image: person?.image ?? null }
    return <View key={row.key} style={{ alignSelf: row.mine ? 'flex-end' : 'flex-start', alignItems: row.mine ? 'flex-end' : 'flex-start', maxWidth: '76%', gap: 2, marginTop: 8, ...row.mine ? {} : { paddingLeft: 40 } }}>
      <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
        <Text style={{ color: ink.secondary, fontSize: 12 }}><Text style={{ ...text, fontWeight: '600' }}>{[first.author, first.side === 'business' ? person?.title : null].filter(Boolean).join(' · ')}</Text> {first.time}</Text>
      </View>
      {row.runs.map((entry, index) => {
          const deliveryFailed = conversationDeliveryFailed(entry.deliveries)
          const items = [
            ...(!data.personal ? entry.actions ?? [] : []).flatMap(option => option.action.kind === 'route'
              ? [{ label: option.label, run: () => {
                const action = option.action as Parameters<typeof host.openRoute>[0] & { document?: { kind: string; endpoint: string } }
                if (action.presentation === 'dialog' && action.document?.kind === 'catalog_screen') setOpened(action.document.endpoint)
                else void host.openRoute(action)
              } }] : []),
            ...(team && !entry.automatic && !row.mine && !entry.id.startsWith('pending:') ? [{ label: L('cms.report'), run: () => { setReportReason(''); setReporting(entry) } }] : []),
          ]
        return <View key={entry.id} ref={focusRef(entry.id)} collapsable={entry.id === data.message_id ? false : undefined} style={{ alignItems: row.mine ? 'flex-end' : 'flex-start', maxWidth: '100%', gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', maxWidth: '100%' }}>
        <View style={{ flexShrink: 1, minWidth: 0 }}>
        {!row.mine && index === row.runs.length - 1 && <View style={{ position: 'absolute', left: -40, bottom: 0 }}><View role="img" accessibilityLabel={face.name}><Avatar label={face.name} image={face.image} ink={ink} size={32} /></View></View>}

        {entry.comment ? <Text style={{ color: ink.secondary, fontSize: 12 }}>{entry.comment.label}{entry.comment.permalink
          ? <Text accessibilityRole="link" style={{ textDecorationLine: 'underline' }} onPress={() => void host.openRoute({ to: entry.comment!.permalink!, presentation: 'external' })}>{` · ${L('cms.view_post')}`}</Text> : null}</Text> : null}
        {entry.checklist ? <ChecklistCard checklist={entry.checklist} ink={ink} L={L} open={() => setSubmitted({ checklist: entry.checklist!, taken: entry.time, assignee: firstName(entry.assigned_user_id) })} />
          : entry.photos.length ? <ThreadPhotos photos={entry.photos} label={n => L('cms.open_photo_value_1_of_value_2_from_value_3', { value_1: n, value_2: entry.photos.length, value_3: entry.author })}
            open={at => setViewer({ photos: entry.photos.map(photo => Platform.OS === 'android' ? photo.preview_url ?? photo.url : photo.url), at })} ink={ink} /> : null}
        {entry.body && !entry.checklist ? <View testID={`conversation-bubble:${entry.id}`} style={{ paddingHorizontal: 14, paddingVertical: 10, borderRadius: 18, backgroundColor: row.mine ? entry.id.startsWith('pending:') ? ink.secondary : ink.text : ink.secondary }}>
          <Text selectable style={{ color: ink.background }}>{linkParts(entry.body, entry.links).map((part, index) => part.to
            ? <Text key={index} accessibilityRole="link" style={{ textDecorationLine: 'underline' }} onPress={() => void host.openRoute({ to: part.to!, presentation: 'external' })}>{part.text}</Text> : part.text)}</Text></View> : null}
        {entry.files.map(file => <Pressable key={file.id} testID="conversation-file" accessibilityRole="link" accessibilityLabel={file.name} onPress={() => void host.openRoute({ to: file.url, presentation: 'external' })}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 18, borderWidth: 1, borderColor: ink.border, backgroundColor: ink.background }}>
          <Text style={{ ...text, fontWeight: '600', flexShrink: 1 }} numberOfLines={1}>{file.name}</Text>
          {file.size !== null ? <Text style={{ color: ink.secondary, fontSize: 12 }}>{file.size < 1048576 ? `${Math.max(1, Math.round(file.size / 1024))} KB` : `${(file.size / 1048576).toFixed(1)} MB`}</Text> : null}
        </Pressable>)}
        {entry.unshown_files ? <Text style={{ color: ink.secondary, fontSize: 12 }}>{entry.unshown_files === 1 ? L('cms.sent_a_file_that_can_t_be_shown_here') : L('cms.sent_value_1_files_that_can_t_be_shown_here', { value_1: entry.unshown_files })}</Text> : null}

        </View>
        {items.length > 0 ? <Pressable testID={`conversation-actions:${entry.id}`} accessibilityRole="button" accessibilityLabel={L('cms.actions_for_value_1_s_message', { value_1: entry.author })} onPress={() => setMenuFor(menuFor === entry.id ? null : entry.id)}
              style={{ width: 44, height: 44, flexShrink: 0, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: ink.secondary }}>⋯</Text></Pressable> : null}

        </View>
            {menuFor === entry.id && items.length > 0 ? <View accessibilityRole="menu" style={{ width: 200, alignSelf: 'flex-end', padding: 4, borderRadius: 12, backgroundColor: ink.card, borderWidth: 1, borderColor: ink.border }}>
              {items.map(item => <Pressable key={item.label} accessibilityRole="menuitem" onPress={() => { setMenuFor(null); item.run() }} style={{ paddingHorizontal: 12, paddingVertical: 8 }}><Text style={text}>{item.label}</Text></Pressable>)}</View> : null}
        {(entry.not_delivered || entry.retryable) && !team ? notDelivered(entry.id, entry.receipt ?? L('cms_metadata.messages.not_delivered'), entry.retryable ? () => void retry(entry.id) : null, entry.not_delivered === true)
          : entry.receipt && (deliveryFailed || entry.id === newestBusinessId) ? <Text style={{ fontSize: 12, color: ink.secondary }}>{entry.receipt}</Text> : null}
        {/* A message Blawby sent on the business's behalf says so under it, with where it is managed, as Airbnb's "Sent via hosting software · Manage". */}
        {!team && entry.automatic && !data.personal && (!deliveryFailed || scheduledTo) ? <Text testID={deliveryFailed ? undefined : 'conversation-sent-automatically'} style={{ fontSize: 12, color: ink.secondary }}>
          {deliveryFailed ? null : L('cms_metadata.messages.sent_automatically')}
          {scheduledTo ? <Text accessibilityRole="link" style={{ textDecorationLine: 'underline' }} onPress={() => open(scheduledTo)}>{`${deliveryFailed ? '' : ' · '}${L('cms.manage')}`}</Text> : null}</Text> : null}
        {renderNotificationFailures(entry, row.mine)}
      </View>})}
    </View>
  }

  const sendLabel = requestingChange && !changeSent ? L('booking.request_change') : conversation.kind === 'team' ? L('cms.default_send_message') : L('cms.send_reply')
  const sendDisabled = sending || incompatible || Boolean(sendAt && photos.length) || (!draft.trim() && !photos.length)
  const closeViewer = () => setViewer(null)
  return <View style={{ flex: 1, minHeight: 0 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8, minHeight: 56, borderBottomWidth: 1, borderColor: ink.border }}>
      {back}
      <View testID="conversation-header" style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ flexDirection: 'row' }}>{headerPeople.map((person, index) => <View key={index} role="img" accessibilityLabel={person.name}
          // A ring of the page's ground parts each face from the one it overlaps.
          style={{ marginLeft: index ? -10 : 0, borderRadius: 16, borderWidth: index ? 2 : 0, borderColor: ink.background }}><Avatar label={person.name} image={person.image} ink={ink} size={28} /></View>)}</View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text role="heading" aria-level={1} tabIndex={-1} numberOfLines={1} style={{ color: ink.text, fontSize: 16, fontWeight: '600' }}>{title}</Text>
          {conversation.session ? <Text numberOfLines={1} style={{ color: ink.secondary, fontSize: 12 }}>{conversation.session.when}</Text> : null}
          {conversation.kind === 'support' && !airbnbSupport ? <Text numberOfLines={1} style={{ color: ink.secondary, fontSize: 12 }}>{L('cms.support')}</Text> : null}
        </View>
      </View>
      <Pressable accessibilityRole="button" onPress={() => setSheet(true)}
        style={{ minHeight: 40, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 20, backgroundColor: ink.card }}>
        <Text style={{ color: ink.text, fontSize: 14, fontWeight: '600' }}>{L('cms.details')}</Text>
      </Pressable>
      {sessionTo ? round(L('cms.open_the_session'), CalendarDays, () => open(sessionTo)) : null}
      {scheduledTo ? round(L('cms.sent_and_upcoming'), Clock, () => open(scheduledTo)) : null}
    </View>
    {!data.personal && conversation.order_id ? <ThreadOrder key={conversation.order_id} data={data} host={host} ink={ink} L={L} changed={() => refresh('order')} /> : null}
    {refreshFailure ? <ReadFailure message={refreshFailure} retry={() => void refresh()} color={ink.accent} label={L('cms.retry')} /> : null}
    <ScrollView ref={scroller} onLayout={() => {
      if (data.message_id) revealMessage()
      else if (Platform.OS !== 'web' && nearEnd.current) scroller.current?.scrollToEnd({ animated: false })
    }} onContentSizeChange={data.message_id ? revealMessage : undefined} style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 4 }} keyboardShouldPersistTaps="handled" scrollEventThrottle={64}
      onScroll={event => { const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent; nearEnd.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 120 }}>
      {before != null ? <View style={{ alignItems: 'center' }}>{loadingOlder ? <ActivityIndicator /> : olderFailure ? <ReadFailure message={olderFailure} retry={() => void loadOlder()} color={ink.accent} label={L('cms.retry')} /> : button(L('cms.earlier_messages'), () => void loadOlder())}</View> : null}
      {page.failed_sends_outbox ? <View style={{ alignItems: 'center' }}>{button(page.failed_sends_outbox.label, () => open(page.failed_sends_outbox!.to), false, 'conversation-failed-sends-outbox')}</View> : null}
      {empty ? <View style={{ alignItems: 'center', gap: 8, paddingVertical: 24 }}>
        {bookingLine ? <Text style={{ color: ink.secondary, textAlign: 'center' }}>{bookingLine}</Text> : null}
        <Text style={{ color: ink.text, fontWeight: '600', textAlign: 'center' }}>{L('cms.start_the_conversation')}</Text>
      </View> : null}
      {rows.map(row => row.type === 'day' ? <Text key={row.key} style={{ color: ink.secondary, textAlign: 'center', fontSize: 12, marginTop: 12 }}>{row.label}</Text>
        : row.type === 'event' ? <Text key={row.key} ref={focusRef(row.key)} style={{ color: ink.secondary, textAlign: 'center', fontSize: 12, marginVertical: 8 }}>{row.text}{row.agreement && agreementTo ? <Text testID="conversation-open-agreement" accessibilityRole="link" style={{ ...text, fontWeight: '600', textDecorationLine: 'underline' }} onPress={() => open(agreementTo)}>{` · ${L('cms.view')}`}</Text> : null}{row.link ? <Text {...eventLink(row.link)} style={{ ...text, fontWeight: '600', textDecorationLine: 'underline' }}>{` · ${row.link.label}`}</Text> : null}</Text>
        : row.type === 'reservation' ? <Text key={row.key} style={{ color: ink.secondary, textAlign: 'center', fontSize: 12, marginVertical: 8 }}>{row.text ? `${row.text} ` : ''}<Text testID="conversation-show-reservation" accessibilityRole="link" style={{ ...text, fontWeight: '600', textDecorationLine: 'underline' }} onPress={() => open(row.to)}>{L('cms.show_reservation')}</Text></Text>
        : row.type === 'failed_send' ? <View key={row.key} testID="conversation-failed-send" style={{ alignSelf: 'flex-end', alignItems: 'flex-end', maxWidth: '76%', gap: 4, marginTop: 8 }}>
          <Text style={{ color: ink.secondary, fontSize: 12 }}><Text style={{ ...text, fontWeight: '600' }}>{row.send.title}</Text></Text>
          {row.send.body ? <View style={{ paddingHorizontal: 14, paddingVertical: 10, borderRadius: 18, borderWidth: 1, borderColor: ink.border, backgroundColor: ink.card }}><Text selectable style={text}>{row.send.body}</Text></View> : null}
          {row.send.reason === L('cms_metadata.messages.not_delivered') ? null : <Text style={{ fontSize: 12, color: ink.secondary, textAlign: 'right' }}>{row.send.reason}</Text>}
          {notDelivered(row.key, L('cms_metadata.messages.not_delivered'), () => void resend(row.send.id), row.send.not_delivered === true)}
        </View>
        : renderRun(row))}
      {unsent.map(item => <View key={item.key} testID="conversation-failed-send" style={{ alignSelf: 'flex-end', alignItems: 'flex-end', maxWidth: '76%', gap: 4, marginTop: 8 }}>
        <ThreadPhotos photos={item.photos.map((photo, at) => ({ id: `${item.key}:${at}`, url: photo.preview, thumbnail_url: photo.preview, width: null, height: null }))}
          label={n => L('cms.open_photo_value_1_of_value_2', { value_1: n, value_2: item.photos.length })} open={at => setViewer({ photos: item.photos.map(photo => photo.preview), at })} ink={ink} />
        {item.body ? <View style={{ paddingHorizontal: 14, paddingVertical: 10, borderRadius: 18, borderWidth: 1, borderColor: ink.border, backgroundColor: ink.card }}><Text selectable style={text}>{item.body}</Text></View> : null}
        {notDelivered(`unsent:${item.key}`, L('cms_metadata.messages.not_delivered'), () => void send(item))}
      </View>)}
      {/* The work the member owes here, at the conversation's foot and seen by them alone, as Airbnb's suggestion card. */}
      {page.owed && !data.personal ? <View testID="conversation-owed" style={{ alignSelf: 'center', width: '100%', maxWidth: 448, marginTop: 12, padding: doc.presentation.card_padding, borderRadius: doc.presentation.corner_radius, backgroundColor: ink.card, gap: 8,
        boxShadow: [{ offsetX: 0, offsetY: doc.presentation.shadow_offset_y, blurRadius: doc.presentation.shadow_radius, color: alpha(ink.shadow, doc.presentation.shadow_opacity) }] }}>
        <Text style={{ ...text, fontWeight: '600', fontSize: 16 }}>{page.owed.text}</Text>
        {page.owed.kind === 'message_delivery' && page.owed.to ? button(L('cms_metadata.today.add_email'), () => open(page.owed!.to!), false, 'conversation-owed-action')
          : page.owed.kind !== 'order_fulfillment' && reservationTo ? button(L('cms.show_reservation'), () => open(reservationTo), false, 'conversation-owed-action') : null}
        <Text style={{ color: ink.secondary, fontSize: 12 }}>{L('cms.only_visible_to_you')}</Text>
      </View> : null}
    </ScrollView>
    <View style={{ padding: 12, gap: 8 }}>
      {checklistFailure ? <ReadFailure {...checklistFailure} color={ink.accent} /> : null}
      {!!(failure || readError) && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure || readError}</Text>}
      {readError ? button(L('cms.retry_read_receipt'), () => void readNewest()) : null}
      {suggestFailure && suggestionsOn ? <View style={{ gap: 4 }}><Text accessibilityRole="alert" style={{ color: ink.accent }}>{suggestFailure}</Text>
        <View style={{ flexDirection: 'row' }}>{button(L('cms.retry'), () => void suggest(), suggesting)}</View></View> : null}
      {notice ? <Text accessibilityRole="alert" style={{ color: ink.secondary }}>{notice}</Text> : null}
      {suggestions.length ? <View style={{ gap: 8 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><Text style={{ ...text, fontWeight: '600' }}>{L('cms.content_1_suggested_replies', { content_1: '✦' })}</Text>
          <Text accessibilityRole="button" accessibilityLabel={L('cms.dismiss_suggested_replies')} style={text} onPress={() => setSuggestions([])}>×</Text></View>
        {suggestions.map((option, index) => <Pressable key={option} accessibilityRole="button" onPress={() => useSuggestion(option, index)} style={{ padding: 14, borderRadius: 16, backgroundColor: ink.card }}><Text style={text}>{option}</Text></Pressable>)}
      </View> : null}
      {requestingChange ? <Text style={{ color: ink.secondary }}>{changeSent ? data.labels['booking.change_request_sent'] : data.labels['booking.change_request_help']}</Text> : null}
      {incompatible ? <Text style={{ color: ink.accent }}>{L('cms.send_text_and_photos_to_airbnb_separately_remove_the_text_or_photo')}</Text> : null}
      {sendAt && photos.length ? <Text style={{ color: ink.accent }}>{L('cms.send_later_carries_text_only_remove_the_photo_or_send_it_now')}</Text> : null}
      {sendAt ? <Pressable accessibilityRole="button" accessibilityLabel={L('cms.send_now_instead')} disabled={sending} onPress={() => setSendAt(null)} style={{ padding: 10, borderRadius: 12, borderWidth: 1, borderStyle: 'dashed', borderColor: ink.border }}>
        <Text style={text}>{`${L('cms.send_later')} · ${new Intl.DateTimeFormat(data.locale, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(sendAt))}  ×`}</Text></Pressable> : null}
      {photos.length ? <View style={{ flexDirection: 'row', gap: 8 }}>{photos.map((photo, at) => <Pressable key={`${at}:${photo.name}`} accessibilityRole="button" accessibilityLabel={L('cms.remove_value_1', { value_1: photo.name })} disabled={sending} onPress={() => setPhotos(photos.filter((_, index) => index !== at))}>
        <Image source={{ uri: photo.preview }} style={{ width: 64, height: 64, borderRadius: 12 }} /></Pressable>)}</View> : null}
      {scheduling !== null ? <View style={{ gap: 8 }}>
        <Text style={{ color: ink.secondary }}>{L('cms.choose_when_this_message_is_sent')}</Text>
        <DateTimeField kind="datetime" label={L('cms.date_and_time')} value={scheduling} setValue={setScheduling} today={localNow().slice(0, 10)} min={localNow().slice(0, 10)} ink={ink} />
        <View style={{ flexDirection: 'row', gap: 8 }}>{button(L('cms.done'), schedule)}{button(L('cms.cancel'), () => setScheduling(null))}</View></View> : null}
      {/* Suggest a reply sits over the composer, so a phone's message field keeps its width. */}
      {suggestionsOn ? <View style={{ flexDirection: 'row' }}>{button(L('cms.suggest_a_reply'), () => void suggest(), suggesting || sending)}</View> : null}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
        {photosAllowed || (!data.personal && guestThread) ? round(L('cms.attach'), Plus, () => setAdding(!adding), sending) : null}
        <View style={{ flex: 1, minWidth: 0 }}>
          {/* Measure the wrapped text like the text editor so both typed and prefilled drafts resize. */}
          <Text aria-hidden importantForAccessibility="no-hide-descendants" onLayout={event => setComposerHeight(event.nativeEvent.layout.height)}
            style={{ ...composerBox, position: 'absolute', left: 0, right: 0, opacity: 0, pointerEvents: 'none' }}>{draft + '\u200b'}</Text>
          <TextInput ref={composer} accessibilityLabel={conversation.kind === 'team' ? L('cms.message_your_team') : L('cms.default_write_a_message')} multiline value={draft} onChangeText={setDraft} editable={!sending}
            placeholder={sendAt ? L('cms.send_later') : conversation.kind === 'team' ? L('cms.message_your_team') : L('cms.default_write_a_message')} placeholderTextColor={ink.secondary}
            scrollEnabled={composerHeight > 160} textAlignVertical="top"
            style={{ ...composerBox, height: Math.max(44, Math.min(160, composerHeight)), borderRadius: 22, borderColor: ink.border, backgroundColor: ink.card, color: ink.text }} />
        </View>
        {compact ? round(sendLabel, ArrowUp, () => void send(), sendDisabled, true) : button(sendLabel, () => void send(), sendDisabled)}
      </View>
      {adding ? <View style={{ flexDirection: 'row', gap: 8 }}>
        {photosAllowed ? button(L('cms.photos_5e3147'), () => void addPhoto(), Boolean(sendAt)) : null}
        {data.quick_replies_to ? button(L('cms.quick_replies'), () => open(data.quick_replies_to!)) : null}
        {!data.personal && guestThread ? button(L('cms.send_later'), () => { setAdding(false); setScheduling(localNow(sendAt ?? Math.ceil((Date.now() + 3_600_000) / 900_000) * 900_000)) }) : null}
      </View> : null}
    </View>
    <FormSheet host={host} endpoint={opened ?? undefined} refresh={refresh} close={async (_path, saved) => { setOpened(current => current === opened ? null : current); if (saved) await refresh() }} />
    <ThreadSheet visible={sheet} manageFirst={manageIntent} data={data} page={page} host={host} ink={ink} L={L} close={() => setSheet(false)} changed={() => refresh(true)} left={left} reservationTo={reservationTo} view={(photos, at) => setViewer({ photos, at })} />
    {checklist ? <ChecklistSheet photoUpload={data.photo_upload} checklist={checklist.checklist} path={checklist.path} locale={data.locale} host={host} ink={ink} L={L} view={(photo: ChecklistPhoto) => setViewer({ photos: [photo.url], at: 0 })} close={() => setChecklist(null)} done={() => { setChecklist(null); void refresh(true) }} /> : null}
    {submitted ? <ChecklistDetail {...submitted} locale={data.locale} ink={ink} L={L} view={(photo: ChecklistPhoto) => setViewer({ photos: [photo.url], at: 0 })} close={() => setSubmitted(null)}
      message={name => { setSubmitted(null); setDraft(current => current.trim() ? current : L('cms.checklist_message_greeting', { value_1: name })); composer.current?.focus() }} /> : null}
    <Modal visible={viewer !== null} presentationStyle="fullScreen" backdropColor={ink.shadow} accessibilityLabel={L('cms.photo')} onRequestClose={closeViewer}>
      {viewer ? <PhotoViewer photos={viewer.photos} at={viewer.at} L={L} ink={ink} close={closeViewer} /> : null}
    </Modal>
    {reporting ? <View accessibilityRole="alert" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, padding: 16, gap: 12, backgroundColor: ink.background, borderTopWidth: 1, borderColor: ink.border }}>
      <Text style={{ color: ink.text, fontWeight: '600', fontSize: 18 }}>{L('cms.report_this_message')}</Text>
      <Text style={{ color: ink.secondary }}>{L('cms.tell_blawby_what_is_wrong_with_value_1_s_message', { value_1: reporting.author })}</Text>
      <TextInput accessibilityLabel={L('cms.report_this_message')} multiline maxLength={1000} value={reportReason} onChangeText={setReportReason} style={{ minHeight: 72, padding: 12, borderRadius: 8, backgroundColor: ink.card, color: ink.text }} />
      <View style={{ flexDirection: 'row', gap: 8 }}>{button(L('cms.report'), () => void report(), reportBusy || !reportReason.trim())}{button(L('cms.cancel'), () => { setReporting(null); setReportReason('') })}</View>
    </View> : null}
    {declining ? <DeclineSheet L={L} ink={ink} busy={closing} cancel={() => setDeclining(null)} submit={reason => void respond(declining, 'decline', reason)} /> : null}
  </View>
}

function ThreadPhotos({ photos, label, open, ink }: { photos: ConversationMessage['photos']; label(at: number): string; open(at: number): void; ink: CatalogInk }) {
  if (!photos.length) return null
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, maxWidth: 384 }}>{photos.map((photo, at) => <Pressable key={photo.id} accessibilityRole="imagebutton" accessibilityLabel={label(at + 1)} onPress={() => open(at)}>
    <Image source={{ uri: Platform.OS === 'android' ? photo.preview_url ?? photo.thumbnail_url : photo.thumbnail_url }}
      style={{ width: photos.length > 1 ? 120 : 240, height: photos.length > 1 ? 120 : 180, borderRadius: 16, backgroundColor: ink.card }} /></Pressable>)}</View>
}

function DeclineSheet({ L, ink, busy, cancel, submit }: { L: ThreadWords; ink: CatalogInk; busy: boolean; cancel(): void; submit(reason: string | null): void }) {
  const [reason, setReason] = useState('')
  return <View accessibilityRole="alert" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, padding: 16, gap: 12, backgroundColor: ink.background, borderTopWidth: 1, borderColor: ink.border }}>
    <Text style={{ color: ink.text, fontWeight: '600', fontSize: 18 }}>{L('cms.can_t_do_it')}</Text>
    <TextInput multiline maxLength={500} value={reason} onChangeText={setReason} placeholder={L('cms.why_optional')} placeholderTextColor={ink.secondary} style={{ minHeight: 72, padding: 12, borderRadius: 12, backgroundColor: ink.card, color: ink.text }} />
    <View style={{ flexDirection: 'row', gap: 8 }}>
      <Pressable accessibilityRole="button" disabled={busy} onPress={() => submit(reason.trim() || null)} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.text }}><Text style={{ color: ink.background }}>{L('cms.hand_it_on')}</Text></Pressable>
      <Pressable accessibilityRole="button" disabled={busy} onPress={cancel} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.card }}><Text style={{ color: ink.text }}>{L('cms.cancel')}</Text></Pressable>
    </View>
  </View>
}

/** A photo full screen; a message's several photos step through. */
function PhotoViewer({ photos, at, L, ink, close }: { photos: string[]; at: number; L: ThreadWords; ink: CatalogInk; close(): void }) {
  const [index, setIndex] = useState(at)
  return <SafeAreaView accessibilityViewIsModal onAccessibilityEscape={close} style={{ flex: 1, backgroundColor: ink.shadow }}>
    <Image source={{ uri: photos[index] }} resizeMode="contain" style={{ flex: 1 }} />
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', padding: 16 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={L('cms.previous_photo')} disabled={index === 0} onPress={() => setIndex(index - 1)} style={{ padding: 12 }}><Text style={{ color: index === 0 ? ink.disabled : ink.on_scrim }}>‹</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={L('cms.close')} onPress={close} style={{ padding: 12 }}><Text style={{ color: ink.on_scrim }}>{L('cms.close')}</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={L('cms.next_photo')} disabled={index === photos.length - 1} onPress={() => setIndex(index + 1)} style={{ padding: 12 }}><Text style={{ color: index === photos.length - 1 ? ink.disabled : ink.on_scrim }}>›</Text></Pressable>
    </View>
  </SafeAreaView>
}
