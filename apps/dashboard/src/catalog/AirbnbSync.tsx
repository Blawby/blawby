import { ReadFailure } from '../ReadFailure'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { Text, TextInput } from '../Typography'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { DETAIL_FIELD_TITLES, importStageTitle, isInterruptedStage, type DetailField, type ImportStage } from '../../../../shared/airbnb-import'
import type { DashboardHost } from '../host'
import { useMessage, Said, type CatalogInk } from './ink'
import { Badge, PrimaryButton } from './Rows'
import { SectionHeading } from '../FormControls'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

interface Account { channel_id: string | null; status: 'not_connected' | 'authorizing' | 'connected' | 'disconnecting'; connected_at: string | null; listing_count: number; channel_active: boolean; disconnect_error: string | null }
type Import = { status: 'not_imported' } | { status: 'imported'; product_id: string; stage: ImportStage; syncing: boolean }
interface Listing { id: string; channel_id: string; title: string; city: string; country_code: string; import: Import; review_required: boolean }
interface Missing { listing_id: string; product_id: string; internal_name: string }
interface ReviewSync { imported: number; updated: number; could_not_import: number; reasons: string[] }
interface Change { listing_id: string; product_id: string | null; action: 'sync' | 'stop'; status: 'queued' | 'running' | 'done' | 'failed'; stage: ImportStage | null; error: { code: string; message: string } | null; review_sync?: ReviewSync }
interface Details { currency: string; max_guests: number; nightly_rate: string; missing_fields: DetailField[]; check_in_time: string | null; check_in_end_time: string | null; check_out_time: string | null }
interface Workspace {
  connection: Account & { connections: Account[] }
  inventory: { listings: Listing[]; missing_listings: Missing[] } | null
  listing_details: Array<Details & { id: string }>; member_options: Array<{ value: string; label: string }>; jobs: Change[]
}
const isWorkspace = (value: unknown): value is Workspace => isRecord(value) && isRecord(value.connection) && Array.isArray(value.connection.connections)
  && (value.inventory === null || (isRecord(value.inventory) && Array.isArray(value.inventory.listings) && Array.isArray(value.inventory.missing_listings)))
  && Array.isArray(value.listing_details) && Array.isArray(value.member_options) && Array.isArray(value.jobs)
const isChanges = (value: unknown): value is { listings: Change[] } => isRecord(value) && Array.isArray(value.listings)
const isQuote = (value: unknown): value is { review: { title: string; detail: string; cancel_label: string; submit_label: string | null; billing_label: string | null } } =>
  isRecord(value) && isRecord(value.review) && typeof value.review.title === 'string' && typeof value.review.detail === 'string'
const isDetails = (value: unknown): value is Details => isRecord(value) && Array.isArray(value.missing_fields) && typeof value.max_guests === 'number'

const DETAIL_GROUPS: Array<{ title: 'location' | 'contact' | 'team'; fields: DetailField[] }> = [
  { title: 'location', fields: ['country', 'state', 'city', 'address', 'zipCode', 'timezone'] }, { title: 'contact', fields: ['email', 'phone'] }, { title: 'team', fields: ['assigned_member_id'] }]

/** The Airbnb sync checklist: every listing on the connected account, checked when it syncs; changes apply together and run on the server. */
export function AirbnbSync({ doc, host, ink, route, saved, confirm }: { doc: CatalogScreenDocument; host: DashboardHost; ink: CatalogInk; route: string | undefined; saved(): Promise<void>
  confirm(question: { title: string; description: string; confirmLabel: string; cancelLabel: string }): Promise<boolean> }) {
  const say = useMessage(undefined, host)
  const control = doc.airbnb_sync
  const [workspace, setWorkspace] = useState<Workspace>()
  const [changes, setChanges] = useState<Change[]>()
  const [readFailure, setReadFailure] = useState<{ message: string; retry(): void }>()
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const [checked, setChecked] = useState<string[]>([])
  const [entered, setEntered] = useState<Record<string, Record<string, string>>>({})
  const [details, setDetails] = useState<Record<string, Details>>({})
  const [panel, setPanel] = useState<string>()
  const [fullSync, setFullSync] = useState<{ id: string; note: string; review_sync?: ReviewSync }>()
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const finishing = useRef(false)
  const labels = control?.labels ?? {}
  const text = (name: string, first?: string | number, second?: string | number) => (labels[name] ?? '').replaceAll('§1§', String(first ?? '')).replaceAll('§2§', String(second ?? ''))
  const api = control?.api_path ?? ''
  const path = (route ?? '').split('?')[0]!

  const listings = workspace?.inventory?.listings ?? []
  const connected = workspace?.connection.status === 'connected'
  const accounts = workspace?.connection.connections.flatMap(account => account.channel_id ? [{ ...account, channel_id: account.channel_id }] : []) ?? []
  const jobs = connected ? changes ?? workspace?.jobs ?? [] : []
  const pending = jobs.some(job => job.status === 'queued' || job.status === 'running')
  const failed = jobs.filter(job => job.status === 'failed')
  const syncing = (listing: Listing) => listing.import.status === 'imported' && listing.import.syncing
  const interrupted = (listing: Listing) => listing.import.status === 'imported' && isInterruptedStage(listing.import.stage)
  const needsDetails = (listing: Listing) => {
    const known = details[listing.id]
    return listing.review_required && known !== undefined && !entered[listing.id] && known.missing_fields.length > 0
  }

  const read = useCallback(async () => {
    if (!control) return
    const result = await host.request(`${api}/status?view=workspace`)
    if (!isWorkspace(result)) throw new Error('Invalid Airbnb workspace response')
    setWorkspace(result)
    setChanges(undefined)
    setDetails(Object.fromEntries(result.listing_details.map(detail => [detail.id, detail])))
    setChecked((result.inventory?.listings ?? []).filter(listing => (listing.import.status === 'imported' && (listing.import.syncing || isInterruptedStage(listing.import.stage)))).map(listing => listing.id))
  }, [host, api, control])
  const run = useCallback(async function run(work: () => Promise<void>, readLabel?: string) {
    setBusy(true)
    setFailure('')
    if (readLabel) setReadFailure(undefined)
    try { await work() } catch (cause) {
      if (readLabel) setReadFailure({ message: say(cause, 'read', readLabel), retry: () => void run(work, readLabel) })
      else setFailure(say(cause))
    } finally { setBusy(false) }
  }, [say])
  const connectionFailure = text('read_connection')
  useEffect(() => { if (control) void run(read, connectionFailure) }, [read, run, connectionFailure, control])

  // The work continues on the server whether or not this screen is open; while it runs, read what syncs every few seconds.
  const follow = useCallback((delay = 3000) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(async () => {
      try {
        setReadFailure(undefined)
        const result = await host.request(`${api}/sync`)
        if (!isChanges(result)) throw new Error('Invalid Airbnb sync progress')
        setChanges(result.listings)
        if (result.listings.some(job => job.status === 'queued' || job.status === 'running')) { follow(); return }
        await read()
        await saved()
        setEntered(current => Object.fromEntries(Object.entries(current).filter(([id]) => !listings.some(listing => listing.id === id && syncing(listing)))))
      } catch (cause) { setReadFailure({ message: say(cause, 'read', control?.labels.read_progress), retry: () => follow(0) }) }
    }, delay)
  }, [host, api, read, saved, listings, say, control?.labels.read_progress])
  useEffect(() => { if (pending) follow(); return () => clearTimeout(timer.current) }, [pending])
  useEffect(() => host.subscribeRefresh(() => { if (pending) follow(0) }), [host, pending, follow])

  // Returning from Airbnb: the sign-in names the token and channel to complete.
  const complete = async (success: string | null, token: string | null, channelId: string | null) => {
    if (success !== 'true' || !token || !channelId) throw new Said(text('airbnb_declined'))
    const done = await host.request(`${api}/complete`, 'POST', { token, channel_id: channelId })
    if (!isRecord(done) || done.connected !== true) throw new Said(text('airbnb_declined'))
    await saved()
    await run(read, connectionFailure)
  }
  const query = new URLSearchParams((route ?? '').split('?')[1] ?? '')
  const success = query.get('success'), token = query.get('token'), channelId = query.get('channel_id')
  useEffect(() => {
    if (!control || finishing.current || (success === null && token === null && channelId === null)) return
    finishing.current = true
    void run(async () => {
      await host.openRoute({ to: path, presentation: 'page', replace: true })
      await complete(success, token, channelId)
    })
  }, [control, success, token, channelId])

  if (!control) return null
  const toSync = listings.filter(listing => checked.includes(listing.id) && (!syncing(listing) || interrupted(listing)) && !needsDetails(listing))
  const toStop = listings.filter(listing => !checked.includes(listing.id) && syncing(listing))
  const count = (n: number) => `${n} ${n === 1 ? control.noun : control.plural}`
  const applyLabel = connected && !pending ? toSync.length && toStop.length ? text('update_items', count(toSync.length + toStop.length)) : toSync.length ? text('sync_items', count(toSync.length)) : toStop.length ? text('stop_items', count(toStop.length)) : null : null

  const toggle = async (listing: Listing) => {
    const on = !checked.includes(listing.id)
    setChecked(on ? [...checked, listing.id] : checked.filter(id => id !== listing.id))
    if (!on || !listing.review_required) return
    await run(async () => {
      let known = details[listing.id]
      if (!known) {
        const result = await host.request(`${api}/listings/${encodeURIComponent(listing.id)}`)
        if (!isDetails(result)) throw new Error('Invalid Airbnb listing details')
        known = result
        setDetails(current => ({ ...current, [listing.id]: result }))
      }
      if (known.missing_fields.length > 0 && !entered[listing.id]) setPanel(listing.id)
    }, text('read_details'))
  }
  const submit = (body: { sync?: Array<Record<string, unknown>>; stop_listing_ids: string[] }) => run(async () => {
    const result = await host.request(`${api}/sync`, 'POST', body)
    if (!isChanges(result)) throw new Said(text('start_change'))
    setChanges(result.listings)
    follow()
  })
  const apply = async () => {
    if (!applyLabel) return
    const sync = toSync.map(listing => ({ listing_id: listing.id, ...(entered[listing.id] ? { details: entered[listing.id] } : {}) }))
    // New homes are quoted on the plan before they sync, the same review the catalog's home activation shows.
    const adding = toSync.filter(listing => !syncing(listing)).length
    if (control?.quote_path && adding) {
      setReadFailure(undefined)
      const response = await host.request(`${control.quote_path}?${new URLSearchParams({ adding: String(adding), view: 'activation' })}`)
        .then(quote => {
          if (!isQuote(quote)) throw new Error('Invalid Airbnb activation quote')
          return quote
        }).catch(cause => {
          setReadFailure({ message: say(cause, 'read', text('start_change')), retry: () => void apply() })
          return undefined
        })
      if (!response) return
      const quote = response
      if (!quote.review.submit_label) {
        if (await confirm({ title: quote.review.title, description: quote.review.detail, confirmLabel: quote.review.billing_label ?? text('billing'), cancelLabel: quote.review.cancel_label }) && control.billing_to) await host.openRoute({ to: control.billing_to, presentation: 'page' })
        return
      }
      if (!await confirm({ title: quote.review.title, description: quote.review.detail, confirmLabel: quote.review.submit_label, cancelLabel: quote.review.cancel_label })) return
    }
    await submit({ sync, stop_listing_ids: toStop.map(listing => listing.id) })
  }
  const retryFailed = () => submit({
    sync: failed.filter(job => job.action === 'sync' && listings.some(listing => listing.id === job.listing_id)).map(job => ({ listing_id: job.listing_id, ...(entered[job.listing_id] ? { details: entered[job.listing_id] } : {}) })),
    stop_listing_ids: failed.filter(job => job.action === 'stop').map(job => job.listing_id) })
  const sendCalendar = (listing: Listing) => run(async () => {
    if (listing.import.status !== 'imported') return
    setFullSync({ id: listing.id, note: '…' })
    const result = await host.request(`${api}/imports/${encodeURIComponent(listing.import.product_id)}/calendar`, 'POST')
    if (!isRecord(result) || !isRecord(result.channel_push)) throw new Said(text('send_calendar'))
    const review = result.review_sync
    const review_sync = isRecord(review) && typeof review.imported === 'number' && typeof review.updated === 'number'
      && typeof review.could_not_import === 'number' && Array.isArray(review.reasons)
      && review.reasons.every(reason => typeof reason === 'string')
      ? { imported: review.imported, updated: review.updated, could_not_import: review.could_not_import, reasons: review.reasons } : undefined
    setFullSync({ id: listing.id, note: String(result.channel_push.detail ?? result.channel_push.state ?? ''), review_sync })
  })
  const connect = () => run(async () => {
    const authorize = host.account!.authorize
    const started = await host.request(`${api}/start${authorize ? '' : '?client=web'}`, 'POST')
    if (!isRecord(started) || typeof started.authorization_url !== 'string') throw new Said(text('airbnb_declined'))
    if (!authorize) return host.account!.navigate(started.authorization_url)
    // The app's own callback, where Blawby sends an app-started sign-in.
    const returned = await authorize(started.authorization_url, 'krabiclaw://airbnb/callback')
    if (!returned) return
    const result = new URL(returned).searchParams
    await complete(result.get('success'), result.get('token'), result.get('channel_id'))
  })
  const disconnect = (account: Account & { channel_id: string }) => run(async () => {
    const result = await host.request(`${api}/disconnect`, 'POST', { channel_id: account.channel_id, retry: Boolean(account.disconnect_error) })
    if (!isRecord(result) || typeof result.disconnected !== 'boolean') throw new Said(text('disconnect_failed'))
    await read()
    await saved()
  })
  const stopListing = (id: string) => submit({ stop_listing_ids: [id] })

  const button = (label: string, onPress: () => void, primary = false, disabled = false) => <Pressable key={label} accessibilityRole="button" disabled={busy || disabled} onPress={onPress}
    style={{ padding: 12, borderRadius: 8, alignSelf: 'flex-start', backgroundColor: busy || disabled ? ink.disabled_fill : primary ? ink.text : ink.card }}><Text style={{ color: busy || disabled ? ink.disabled : primary ? ink.background : ink.text }}>{label}</Text></Pressable>
  const heading = (value: string) => <SectionHeading label={value} ink={ink} />

  const readNotice = readFailure ? <ReadFailure {...readFailure} color={ink.accent} /> : null
  if (!workspace) return readNotice ?? (failure ? <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text> : <ActivityIndicator />)
  if (!control.entitled && workspace.connection.status === 'not_connected') return <View style={{ gap: 8, padding: 16, borderRadius: 12, backgroundColor: ink.card }}>
    <Text style={{ color: ink.secondary }}>{text('locked')}</Text>
    {control.billing_to ? <Pressable accessibilityRole="button" onPress={() => void host.openRoute({ to: control.billing_to!, presentation: 'page' })}><Text style={{ color: ink.accent, textDecorationLine: 'underline' }}>{text('billing')}</Text></Pressable> : null}</View>

  const open = panel && listings.find(listing => listing.id === panel)
  // A listing's state as Vue's checklist named it: waiting or syncing, not syncing, or needing attention when its last change failed or its setup did not finish.
  const statusOf = (listing: Listing, job: Change | undefined): { label: string; tone: 'success' | 'neutral' | 'warning' | 'error' } =>
    job && (job.status === 'queued' || job.status === 'running') ? { label: text('status_waiting'), tone: 'neutral' }
      : job?.status === 'failed' || interrupted(listing) ? { label: text('status_attention'), tone: 'error' }
        : syncing(listing) ? { label: text('status_syncing'), tone: 'success' } : { label: text('status_not_syncing'), tone: 'neutral' }
  const backup = (listing: Listing) => /backup/i.test(listing.title) || listings.find(other => other.title === listing.title)?.id !== listing.id
  const rowFor = (listing: Listing) => {
    const job = jobs.find(candidate => candidate.listing_id === listing.id)
    const review = fullSync?.id === listing.id ? fullSync.review_sync : job?.review_sync
    const subtitle = [listing.city, listing.country_code].filter(Boolean).join(', ')
    let note: string | null
    if (job && (job.status === 'queued' || job.status === 'running')) note = job.action === 'stop' ? text('stopping') : job.stage ? importStageTitle(job.stage) : text('preparing')
    else if (fullSync?.id === listing.id) note = fullSync.note
    else if (job?.status === 'failed') note = text('status_attention')
    else if (interrupted(listing)) note = text('unfinished')
    else note = listing.import.status === 'imported' && listing.import.stage === 'draft' ? text('draft') : null
    const idle = !(job && (job.status === 'queued' || job.status === 'running'))
    const actions: Array<[string, () => void]> = idle ? [
      ...needsDetails(listing) ? [[text('add_details'), () => setPanel(listing.id)] as [string, () => void]] : [],
      ...control.can_manage && control.entitled && listing.import.status === 'imported' && listing.import.stage === 'complete' && listing.import.syncing ? [[text('sync_full_calendar'), () => void sendCalendar(listing)] as [string, () => void]] : [],
    ] : []
    return <View key={listing.id} style={{ gap: 6, paddingVertical: 8 }}>
      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: checked.includes(listing.id), disabled: busy || pending }} disabled={busy || pending} onPress={() => void toggle(listing)} style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
        <View style={{ width: 24, height: 24, borderRadius: 6, borderWidth: 1, borderColor: ink.border, alignItems: 'center', justifyContent: 'center', backgroundColor: checked.includes(listing.id) ? ink.text : undefined }}>
          {checked.includes(listing.id) ? <Text style={{ color: ink.background }}>✓</Text> : null}</View>
        <View style={{ flex: 1 }}>
          {/* An imported listing's title opens its home, as Vue's; a listing that repeats an earlier title or says Backup is named as one. */}
          {listing.import.status === 'imported' ? <Text accessibilityRole="link" onPress={() => void host.openRoute({ to: `${control.products_to}/${(listing.import as { product_id: string }).product_id}`, presentation: 'page' })}
            style={{ color: ink.text, fontWeight: '500', textDecorationLine: 'underline' }}>{listing.title}</Text> : <Text style={{ color: ink.text, fontWeight: '500' }}>{listing.title}</Text>}
          {subtitle ? <Text style={{ color: ink.secondary }}>{subtitle}</Text> : null}
          {note ? <Text style={{ color: job?.status === 'failed' || interrupted(listing) ? ink.accent : ink.secondary }}>{note}</Text>
            : backup(listing) ? <Text style={{ color: ink.secondary }}>{text('backup')}</Text> : null}
          {review ? <Text style={{ color: review.could_not_import ? ink.accent : ink.secondary }}>
            {[text('reviews_imported', review.imported), text('reviews_updated', review.updated),
              text('reviews_failed', review.could_not_import), ...review.reasons].join(' · ')}
          </Text> : null}
        </View>
        <Badge badge={statusOf(listing, job)} ink={ink} />
      </Pressable>
      {actions.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingLeft: 36 }}>{actions.map(([label, onPress]) => button(label, onPress))}</View> : null}
    </View>
  }

  return <View style={{ gap: 16 }}>
    <View style={{ gap: 8 }}>{accounts.length ? heading(accounts.length > 1 ? text('accounts') : text('account')) : null}
      {accounts.map(account => <View key={account.channel_id} style={{ gap: 2 }}>
        <Text style={{ color: ink.text, fontWeight: '600' }}>{listings.find(listing => listing.channel_id === account.channel_id)?.title ?? text('airbnb')}</Text>
        <Text style={{ color: ink.secondary }}>{text('linked', account.listing_count)}</Text>
        {account.disconnect_error ? <Text accessibilityRole="alert" style={{ color: ink.accent }}>{text('status_attention')}</Text> : null}
        {control.can_manage ? button(`${account.disconnect_error ? text('retry_disconnecting') : text('disconnect')} ${accounts.length > 1 ? listings.find(listing => listing.channel_id === account.channel_id)?.title ?? '' : text('airbnb')}`.trim(), () => void disconnect(account), false, pending || account.status === 'disconnecting') : null}
      </View>)}
      {control.can_manage && control.entitled ? connected ? button(text('connect_another'), () => void connect())
        : <PrimaryButton label={text('connect')} disabled={busy} ink={ink} pressable={{ onPress: () => void connect() }} /> : null}
    </View>
    {connected ? <View style={{ gap: 8 }}>
      <Text style={{ color: ink.secondary }}>{text('checked_lead')}</Text>
      {pending ? <Text style={{ color: ink.secondary }}>{text('updating', jobs.filter(job => job.status === 'queued' || job.status === 'running').length)}</Text>
        : failed[0] ? <Text style={{ color: ink.accent }}>{text('status_attention')}</Text>
          : <Text style={{ color: ink.secondary }}>{text('syncing_count', listings.filter(syncing).length, listings.length)}</Text>}
      {failed.length && !pending ? button(text('retry'), () => void retryFailed()) : null}
      {listings.length > 1 && !pending ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>{button(text('select_all'), () => setChecked(listings.map(listing => listing.id)))}{button(text('select_none'), () => setChecked([]))}
        <Text style={{ color: ink.secondary }}>{text('selected_count', checked.length, listings.length)}</Text></View> : null}
      {listings.length ? listings.map(rowFor) : <Text style={{ color: ink.secondary }}>{text('empty')}</Text>}
      {workspace.inventory?.missing_listings.length ? <View style={{ gap: 6 }}>{heading(text('missing_title'))}<Text style={{ color: ink.secondary }}>{text('missing_detail')}</Text>
        {workspace.inventory.missing_listings.map(listing => <View key={listing.listing_id} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <Pressable accessibilityRole="link" onPress={() => void host.openRoute({ to: `${control.products_to}/${listing.product_id}`, presentation: 'page' })}><Text style={{ color: ink.text, textDecorationLine: 'underline' }}>{listing.internal_name}</Text></Pressable>
          {control.can_manage ? button(text('stop_sync'), () => void stopListing(listing.listing_id), false, pending) : null}</View>)}</View> : null}
    </View> : null}
    {open ? <DetailsPanel listing={open} details={details[open.id]} members={workspace.member_options} entered={entered[open.id] ?? {}} text={text} ink={ink}
      cancel={() => { setChecked(checked.filter(id => id !== open.id)); setPanel(undefined) }}
      done={values => { setEntered(current => ({ ...current, [open.id]: values })); if (!checked.includes(open.id)) setChecked([...checked, open.id]); setPanel(undefined) }} /> : null}
    {applyLabel ? button(applyLabel, () => void apply(), true) : null}
    {readNotice}
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
  </View>
}

function DetailsPanel({ listing, details, members, entered, text, ink, cancel, done }: { listing: Listing; details: Details | undefined; members: Array<{ value: string; label: string }>; entered: Record<string, string>
  text(name: string, first?: string | number, second?: string | number): string; ink: CatalogInk; cancel(): void; done(values: Record<string, string>): void }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries((details?.missing_fields ?? []).map(field => [field, entered[field] ?? ''])))
  if (!details) return null
  const complete = details.missing_fields.every(field => values[field]?.trim())
  const times = details.check_in_time && details.check_out_time ? `${details.check_in_time}${details.check_in_end_time ? `–${details.check_in_end_time}` : ''} · ${details.check_out_time}` : null
  return <View style={{ gap: 12, padding: 16, borderRadius: 12, backgroundColor: ink.card }}>
    <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600', fontSize: 18 }}>{listing.title}</Text>
    <Text style={{ color: ink.secondary }}>{details.max_guests} · {details.nightly_rate} {details.currency}</Text>
    <Text style={{ color: ink.secondary }}>{text('details_intro')}</Text>
    {DETAIL_GROUPS.map(group => group.fields.filter(field => details.missing_fields.includes(field)).length ? <View key={group.title} style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600' }}>{text(group.title)}</Text>
      {group.fields.filter(field => details.missing_fields.includes(field)).map(field => <View key={field} style={{ gap: 4 }}>
        <Text style={{ color: ink.text }}>{DETAIL_FIELD_TITLES[field]}</Text>
        {field === 'assigned_member_id' ? <View style={{ gap: 4 }}>{members.map(member => <Pressable key={member.value} accessibilityRole="radio" accessibilityState={{ selected: values[field] === member.value }} onPress={() => setValues({ ...values, [field]: member.value })}
          style={{ padding: 10, borderRadius: 8, borderWidth: 1, borderColor: values[field] === member.value ? ink.text : ink.border }}><Text style={{ color: ink.text }}>{member.label}</Text></Pressable>)}</View>
          : <TextInput accessibilityLabel={DETAIL_FIELD_TITLES[field]} value={values[field] ?? ''} onChangeText={value => setValues({ ...values, [field]: value })} autoCapitalize={field === 'email' ? 'none' : field === 'country' ? 'characters' : 'words'}
            inputMode={field === 'email' ? 'email' : field === 'phone' ? 'tel' : 'text'} style={{ color: ink.text, borderColor: ink.border, borderWidth: 1, borderRadius: 8, padding: 12 }} />}
      </View>)}</View> : null)}
    {times ? <Text style={{ color: ink.secondary }}>{times}</Text> : null}
    <View style={{ flexDirection: 'row', gap: 12 }}>
      <Pressable accessibilityRole="button" onPress={cancel} style={{ padding: 12 }}><Text style={{ color: ink.text }}>{text('cancel')}</Text></Pressable>
      <Pressable accessibilityRole="button" disabled={!complete} onPress={() => done(Object.fromEntries(details.missing_fields.map(field => [field, values[field]!.trim()])))} style={{ padding: 12, borderRadius: 8, backgroundColor: !complete ? ink.disabled_fill : ink.text }}>
        <Text style={{ color: !complete ? ink.disabled : ink.background }}>{text('done')}</Text></Pressable>
    </View>
  </View>
}
