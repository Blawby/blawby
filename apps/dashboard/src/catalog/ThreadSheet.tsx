import { ReadFailure } from '../ReadFailure'
import React, { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Image, Pressable, View } from 'react-native'
import { Text, TextInput } from '../Typography'
import type { ThreadScreen } from '../../../../shared/catalog-screen'
import { isAirbnbSupport, type ConversationDetails, type ConversationPage, type ConversationParticipant } from '../../../../shared/messages-contract'
import type { DashboardHost } from '../host'
import { alpha, useMessage, Said, type CatalogInk } from './ink'
import type { ThreadWords } from './Thread'
import { Avatar } from './Rows'
import { ChoicePicker } from './CatalogForm'
import { newRequestId } from '../requestId'
import { DocumentSheet } from '../DocumentSheet'
import { Picture } from '../Picture'
import { ChevronRight } from '../Glyphs'
import { SectionHeading } from '../FormControls'
import { useImage } from './link'
import { stayChannelBadge } from '../../../../shared/stay-channels'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
type Move = 'archive' | 'unarchive' | 'report' | 'block' | 'unblock'
type Group = { action: 'rename'; name: string | null } | { action: 'add'; member_user_ids: string[] } | { action: 'remove'; user_id: string } | { action: 'leave' }

/** "In this conversation": who is in it, what the reader can do to it, support and its photos. Each change is the messages or team API's own request, read back from the thread. */
export function ThreadSheet({ visible, manageFirst, data, page, host, ink, L, close, changed, left, reservationTo, view }: { manageFirst: boolean; data: ThreadScreen; page: ConversationPage; host: DashboardHost; ink: CatalogInk; L: ThreadWords
  /** Opens the gallery's photos in the thread's own viewer, as Vue's, at the one pressed. */
  view(photos: string[], at: number): void
  /** The sheet stays mounted while closed, so iOS reports it dismissed before another modal presents (Dialog.tsx). */
  visible: boolean
  close(): void; changed(): Promise<void>; left(): void; reservationTo: string | null }) {
  const say = useMessage(undefined, host)
  const conversation = page.conversation
  const image = useImage()
  const trip = reservationTo && conversation.reservation?.trip
  const [details, setDetails] = useState<ConversationDetails | null>(null)
  const [memberFailure, setMemberFailure] = useState('')
  const [readError, setReadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState('')
  const [name, setName] = useState(conversation.name ?? '')
  const [manage, setManage] = useState(manageFirst)
  const [removing, setRemoving] = useState<string | null>(null)
  const [leaving, setLeaving] = useState(false)
  const [picking, setPicking] = useState<Array<{ id: string; name: string; email: string; image: string | null }> | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [inviting, setInviting] = useState(false)
  const [email, setEmail] = useState('')
  const [url, setUrl] = useState('')
  const [copied, setCopied] = useState(false)
  const [reporting, setReporting] = useState<{ block: boolean } | null>(null)
  const [reason, setReason] = useState('')
  const [allPhotos, setAllPhotos] = useState(false)
  const [busy, setBusy] = useState(false)
  const keys = useRef(new Map<string, string>())
  const key = (identity: string) => { const known = keys.current.get(identity) ?? newRequestId(); keys.current.set(identity, known); return known }
  const guestPath = `/api/dashboard/organizations/${encodeURIComponent(conversation.organization_id)}/guest-threads/${encodeURIComponent(data.conversation_id)}`
  const party = data.party
  const currentRead = useRef({ host, L })
  currentRead.current = { host, L }

  // Each opening starts as the sheet was first drawn: what was being managed, picked or reported when it closed is not kept.
  useEffect(() => {
    if (!visible) return
    setManage(manageFirst); setRemoving(null); setLeaving(false); setPicking(null); setSelected([]); setInviting(false); setEmail(''); setReporting(null); setReason('')
    setAllPhotos(false); setError(''); setName(conversation.name ?? ''); setDetails(null); setMemberFailure(''); setReadError(''); setUrl(''); setCopied(false); setBusy(false)
  }, [visible])
  useEffect(() => {
    if (!visible) return
    let current = true
    const reader = currentRead.current
    setReadError('')
    reader.host.request(`${data.api_path}/details`).then(answer => {
      if (!current) return
      if (!isRecord(answer) || !Array.isArray(answer.photos) || !isRecord(answer.actions)) throw new Error('Invalid conversation details')
      setDetails(answer as unknown as ConversationDetails)
    }).catch(cause => { if (current) setReadError(say(cause, 'read', reader.L('cms.conversation_details_request_failed'))) })
    return () => { current = false }
  }, [visible, data.api_path, attempt, say])

  const run = async (work: () => Promise<void>) => {
    if (busy) return
    setBusy(true); setError('')
    try { await work() } catch (cause) { setError(say(cause)) } finally { setBusy(false) }
  }
  const operate = (operation: Group) => run(async () => {
    const identity = JSON.stringify(operation)
    const result = await host.request(`/api/dashboard/team/threads/${encodeURIComponent(data.conversation_id)}/operations?org=${encodeURIComponent(conversation.organization_slug)}`, 'POST', { ...operation, idempotency_key: key(identity) })
    if (!isRecord(result) || result.conversation_id !== data.conversation_id || result.status !== (operation.action === 'leave' ? 'left' : 'updated')) throw new Said(L('cms.the_conversation_change_could_not_be_verified'))
    keys.current.delete(identity)
    if (operation.action === 'leave') { left(); return }
    setSelected([]); setRemoving(null)
    await changed()
  })

  const participants = conversation.participants
  const target = (person: ConversationParticipant) => person.invitation_id ?? person.id
  const canManageGuests = Boolean(page.capabilities.can_invite_guest || conversation.participants.some(person => person.can_remove))
  const removeParticipant = () => {
    const id = removing
    if (!id) return Promise.resolve()
    if (page.capabilities.can_manage_participants) return operate({ action: 'remove', user_id: id })
    return run(async () => {
      const result = await host.request(`${data.api_path}/participants/${encodeURIComponent(id)}`, 'DELETE')
      if (!isRecord(result) || result.removed !== true) throw new Said(L('cms.the_guest_could_not_be_removed'))
      setRemoving(null)
      await changed()
    })
  }
  const move = (transition: Move, why?: string) => run(async () => {
    if (transition === 'archive' || transition === 'unarchive') {
      const archived = transition === 'archive'
      const result = await host.request(`${data.api_path}/archive`, 'POST', { archived })
      if (!isRecord(result) || result.archived !== archived) throw new Said(L('cms.the_conversation_could_not_be_moved'))
    } else {
      const result = await host.request(`${guestPath}/operations/${transition}`, 'POST', why === undefined ? { idempotency_key: key(`${transition}:`) } : { idempotency_key: key(`${transition}:${why}`), reason: why })
      if (!isRecord(result)) throw new Said(L('cms.the_conversation_could_not_be_moved'))
    }
    if (transition === 'archive' || transition === 'block') { left(); return }
    close()
    await changed()
  })
  // Mute is the reader's own: the request answers with the state it saved, and the sheet reads its details again.
  const mute = (on: boolean) => run(async () => {
    const result = await host.request(`${data.api_path}/seat`, 'POST', { muted_at: on })
    if (!isRecord(result) || (typeof result.muted_at === 'string') !== on) throw new Said(L('cms.the_conversation_could_not_be_updated'))
    setAttempt(count => count + 1)
    await changed()
  })
  const markUnread = () => run(async () => {
    const result = await host.request(`${data.api_path}/unread`, 'POST')
    if (!isRecord(result) || result.read !== false) throw new Said(L('cms.the_conversation_could_not_be_marked_as_unread'))
    left()
  })
  const loadMembers = async () => {
    if (busy) return
    setBusy(true); setMemberFailure('')
    try {
      const result = await host.request('/api/dashboard/team/members?org=' + encodeURIComponent(conversation.organization_slug))
      if (!isRecord(result) || !Array.isArray(result.members)) throw new Error('Invalid workspace members response')
      setPicking((result.members as Array<{ id: string; name: string; email: string; image: string | null }>).filter(person => !conversation.participants.some(participant => participant.id === person.id)))
    } catch (cause) { setMemberFailure(say(cause, 'read', L('cms.workspace_members_could_not_be_loaded'))) }
    finally { setBusy(false) }
  }
  const invite = () => run(async () => {
    setUrl(''); setCopied(false)
    const result = await host.request(`${data.api_path}/invite`, 'POST', { email: email.trim() })
    if (!isRecord(result) || typeof result.url !== 'string') throw new Said(L('cms.the_invitation_link_could_not_be_created'))
    setUrl(result.url)
  })
  const copy = () => run(async () => {
    if (!host.clipboard) throw new Said(L('cms.the_invitation_link_could_not_be_copied'))
    await host.clipboard.write(url)
    setCopied(true)
  })

  const text = { color: ink.text } as const
  // Each entry is a row with its picture, as Airbnb's; one that opens somewhere else ends in a chevron.
  const row = (label: string, icon: string, onPress: () => void, { danger = false, opens = false } = {}) => <Pressable key={label} accessibilityRole="button" disabled={busy} onPress={onPress}
    style={{ flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 52, paddingVertical: 12 }}>
    <Picture name={icon} size={22} color={busy ? ink.disabled : danger ? ink.accent : ink.text} required />
    <Text style={{ flex: 1, color: busy ? ink.disabled : danger ? ink.accent : ink.text, fontSize: 16 }}>{label}</Text>
    {opens ? <ChevronRight size={20} color={ink.secondary} /> : null}</Pressable>
  const button = (label: string, onPress: () => void, primary = false, disabled = false) => <Pressable accessibilityRole="button" disabled={busy || disabled} onPress={onPress}
    style={{ padding: 12, borderRadius: 8, alignSelf: 'flex-start', backgroundColor: busy || disabled ? ink.disabled_fill : primary ? ink.text : ink.card }}><Text style={{ color: busy || disabled ? ink.disabled : primary ? ink.background : ink.text }}>{label}</Text></Pressable>
  const heading = (label: string) => <SectionHeading label={label} ink={ink} style={{ marginTop: 24 }} />
  const partyLabel = (key: 'cms.content_1_manage_value_1') => L(key, { value_1: data.party_label })
  const can = details?.actions
  const photos = details ? allPhotos ? details.photos : details.photos.slice(0, 3) : []
  const open = (to: string) => void host.openRoute({ to, presentation: 'external' })
  const showReservation = reservationTo ? () => { close(); void host.openRoute({ to: reservationTo, presentation: 'page' }) } : null
  const reservationLabel = L('cms.show_reservation')
  const gallery = () => details?.photos.length ? <>
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>{heading(L('cms.gallery'))}
      {details.photos.length > 3 ? <Text accessibilityRole="button" style={{ ...text, fontWeight: '500' }} onPress={() => setAllPhotos(!allPhotos)}>{allPhotos ? L('cms.show_less') : L('cms.show_all')}</Text> : null}</View>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{photos.map((photo, at) => <Pressable key={photo.id} accessibilityRole="imagebutton" accessibilityLabel={L('cms.open_photo_value_1_of_value_2', { value_1: at + 1, value_2: details.photos.length })} onPress={() => { close(); view(details.photos.map(each => each.url), details.photos.indexOf(photo)) }}>
      <Image source={{ uri: photo.thumbnail_url }} style={{ width: 104, height: 104, borderRadius: 12, backgroundColor: ink.card }} /></Pressable>)}</View>
  </> : null

  // The shared sheet, as Airbnb's: a bottom sheet on a phone and a centred dialog on a wider screen, under the header every sheet has.
  // A photo opens in the thread's viewer once the sheet has closed.
  return <DocumentSheet visible={visible} sheet={{ id: 'conversation-sheet', accessibility_label: L(trip ? 'cms.details' : 'cms.in_this_conversation'), close_label: L('cms.close'), compact_below: 768, max_width: 560, corner_radius: 20 }}
    ink={ink} busy={busy} dismiss={close}
    footer={reporting ? () => <View accessibilityRole="alert" style={{ padding: 16, gap: 12, borderTopWidth: 1, borderColor: ink.border }}>
      <Text style={{ ...text, fontSize: 18, fontWeight: '600' }}>{reporting.block ? L('cms.block_this_guest') : L('cms.report_this_conversation')}</Text>
      <Text style={{ color: ink.secondary }}>{L('cms.value_1_blawby_reviews_every_report_within_24_hours', { value_1: reporting.block ? L('cms.their_conversation_moves_to_blocked_value_1_and_new_messages_from_them', { value_1: data.party_label }) : L('cms.tell_blawby_what_this_value_1_sent', { value_1: data.party_label }) })}</Text>
      <Text style={text}>{L('cms.what_is_wrong')}</Text>
      <TextInput accessibilityLabel={L('cms.what_is_wrong')} multiline maxLength={1000} value={reason} onChangeText={setReason} style={{ minHeight: 72, padding: 12, borderRadius: 8, backgroundColor: ink.card, color: ink.text }} />
      <View style={{ flexDirection: 'row', gap: 8 }}>{button(reporting.block ? L('cms.block_this_guest') : L('cms.report'), () => void move(reporting.block ? 'block' : 'report', reason.trim()), true, !reason.trim())}{button(L('cms.cancel'), () => setReporting(null))}</View>
    </View> : undefined}>
    {() => <View testID="conversation-details" style={{ width: '100%', paddingHorizontal: 24, paddingBottom: 16, gap: 4 }}>
      {trip && showReservation ? <>
        <SectionHeading label={trip.heading} ink={ink} style={{ marginBottom: 8 }} />
        <Pressable accessibilityRole="button" disabled={busy} onPress={showReservation}
          style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12, minHeight: 134, padding: 16, borderRadius: 16, backgroundColor: ink.card,
            boxShadow: [{ offsetX: 0, offsetY: 1, blurRadius: 4, color: alpha(ink.shadow, 0.18) }] }}>
          {trip.image ? <Image accessible={false} source={image(trip.image)} style={{ width: 72, height: 72, borderRadius: 12 }} /> : null}
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={{ ...text, fontSize: 16, fontWeight: '700' }}>{trip.location || trip.name}</Text>
            <Text style={{ color: ink.secondary, fontSize: 14 }}>{trip.status} · {trip.dates}</Text>
            {trip.location ? <Text numberOfLines={1} style={{ color: ink.secondary, fontSize: 14 }}>{trip.name}</Text> : null}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 8 }}>
              <Text style={{ color: busy ? ink.disabled : ink.text, fontWeight: '600', flexShrink: 1 }}>{reservationLabel}</Text>
              <ChevronRight size={16} color={busy ? ink.disabled : ink.text} />
            </View>
          </View>
        </Pressable>
        {heading(L('cms.in_this_conversation'))}
      </> : null}
      {page.capabilities.can_manage_participants ? <View style={{ gap: 8, marginBottom: 12 }}>
        <Text style={text}>{L('cms.conversation_name')}</Text>
        <TextInput accessibilityLabel={L('cms.conversation_name')} maxLength={100} value={name} onChangeText={setName} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.card, color: ink.text }} />
        {button(L('cms.save_name'), () => void operate({ action: 'rename', name: name.trim() || null }), false, (name.trim() || null) === conversation.name)}
      </View> : null}
      {participants.map((person, index) => <View key={target(person) ?? index} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, flexWrap: 'wrap' }}>
        <Avatar image={person.image} label={person.name} size={48} ink={ink} />
        <View style={{ flex: 1, minWidth: 0 }}><Text numberOfLines={1} style={{ ...text, fontSize: 16 }}>{person.id === data.viewer_user_id ? L('cms.you_08b041') : person.name}</Text><Text numberOfLines={1} style={{ color: ink.secondary }}>{person.title}</Text></View>
        {((manage && person.can_remove) || (page.capabilities.can_manage_participants && person.id !== data.viewer_user_id)) && target(person) && removing !== target(person)
          ? button(L('cms.remove'), () => setRemoving(target(person))) : null}
        {removing !== null && removing === target(person) ? <View style={{ width: '100%', gap: 8 }}>
          <Text style={{ color: ink.secondary }}>{L('cms.remove_value_1_from_this_conversation', { value_1: person.name })}</Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>{button(L('cms.remove'), () => void removeParticipant(), true)}{button(L('cms.cancel'), () => setRemoving(null))}</View>
        </View> : null}
      </View>)}
      {isAirbnbSupport(conversation) ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 }}><Avatar label={L('cms.airbnb_support')} image={stayChannelBadge('airbnb')} ink={ink} size={48} /><Text style={{ ...text, fontSize: 16 }}>{L('cms.airbnb_support')}</Text></View> : null}
      {trip ? gallery() : null}
      {!trip && showReservation ? row(reservationLabel, 'i-lucide-calendar-days', showReservation, { opens: true }) : null}
      {canManageGuests ? row(partyLabel('cms.content_1_manage_value_1'), 'i-lucide-users', () => { setManage(!manage); setRemoving(null) }) : null}
      {page.capabilities.can_manage_participants ? <View style={{ marginTop: 16, gap: 8 }}>
        {memberFailure ? <ReadFailure message={memberFailure} retry={() => void loadMembers()} color={ink.accent} label={L('cms.retry')} /> : picking === null ? button(L('cms.add_people'), () => void loadMembers()) : <>
          <ChoicePicker field={{ key: 'member_user_ids', label: L('cms.add_people'), kind: 'tags', choice_style: 'person', value: '', optional: false, placeholder: L('cms.search_teammates'),
            choices: picking.map(person => ({ value: person.id, label: person.name, description: person.email, image: person.image })) }} values={selected} setValues={setSelected} disabled={busy} ink={ink} />
          {!picking.length ? <Text style={{ color: ink.secondary }}>{L('cms.everyone_in_this_workspace_is_already_in_the_conversation')}</Text> : null}
          {picking.length ? button(L('cms.add'), () => void operate({ action: 'add', member_user_ids: selected }), true, !selected.length || selected.length + conversation.participants.length > 50) : null}
        </>}
      </View> : null}
      {page.capabilities.can_leave ? <View style={{ marginTop: 16, gap: 8 }}>
        {!leaving ? row(L('cms.leave_conversation'), 'i-lucide-log-out', () => setLeaving(true), { danger: true }) : <>
          <Text style={{ color: ink.secondary }}>{L('cms.leave_this_conversation_the_remaining_participants_will_keep_its_messages')}</Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>{button(L('cms.leave_conversation'), () => void operate({ action: 'leave' }), true)}{button(L('cms.cancel'), () => setLeaving(false))}</View></>}
      </View> : null}
      {!!error && <Text accessibilityRole="alert" style={{ color: ink.accent, marginTop: 12 }}>{error}</Text>}
      {readError ? <ReadFailure message={readError} retry={() => setAttempt(count => count + 1)} color={ink.accent} label={L('cms.retry')} /> : null}
      {!details && !error && !readError ? <ActivityIndicator accessibilityLabel={L('cms.loading')} style={{ marginTop: 16 }} /> : null}
      {details ? <>
        {manage && page.capabilities.can_invite_guest ? <View style={{ gap: 8, marginTop: 8 }}>
          {button(party === 'clients' ? L('cms.invite_a_client') : L('cms.invite_a_guest'), () => setInviting(!inviting))}
          {inviting ? <>
            <Text style={text}>{L('cms.email_address')}</Text>
            <TextInput accessibilityLabel={L('cms.email_address')} keyboardType="email-address" autoCapitalize="none" autoComplete="email" value={email} onChangeText={setEmail} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.card, color: ink.text }} />
            {button(L('cms.create_invitation_link'), () => void invite(), true, !email.trim())}
            {url ? <><Text style={text}>{L('cms.invitation_link')}</Text><Text selectable style={{ color: ink.secondary }}>{url}</Text>{button(copied ? L('cms.copied') : L('cms.copy_link'), () => void copy())}</> : null}
          </> : null}
        </View> : null}
        {heading(L('cms.conversation_actions'))}
        {can?.mark_unread ? row(L('cms.mark_as_unread'), 'i-lucide-mail-plus', () => void markUnread()) : null}
        {can?.mute ? row(details.muted_at ? L('cms.unmute_this_conversation') : L('cms.mute_this_conversation'), 'i-lucide-bell', () => void mute(!details.muted_at)) : null}
        {can?.archive ? row(L('cms.archive'), 'i-lucide-archive', () => void move('archive')) : null}
        {can?.unarchive ? row(L('cms.move_to_messages'), 'i-lucide-folder-input', () => void move('unarchive')) : null}
        {heading(L('cms.support'))}
        {row(L('cms.content_1_visit_the_help_center'), 'i-lucide-life-buoy', () => open('/help'), { opens: true })}
        {can?.report ? row(L('cms.report'), 'i-lucide-flag', () => { setReason(''); setReporting({ block: false }) }) : null}
        {can?.block ? row(L('cms.block_this_guest'), 'i-lucide-ban', () => { setReason(''); setReporting({ block: true }) }, { danger: true }) : null}
        {can?.unblock ? row(L('cms.unblock'), 'i-lucide-ban', () => void move('unblock')) : null}
        {!trip ? gallery() : null}
      </> : null}
    </View>}
  </DocumentSheet>
}
