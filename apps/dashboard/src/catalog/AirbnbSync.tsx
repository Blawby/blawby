import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { DETAIL_FIELD_TITLES, importStageTitle, isInterruptedStage, type DetailField, type ImportStage } from '../../../../shared/airbnb-import'
import { currencyFractionDigits, isCurrencyCode, type CurrencyCode } from '../../../../shared/currencies'
import { formatMinorAmount, majorAmountToMinor } from '../../../../shared/prices'
import type { DashboardHost } from '../host'
import { message, type CatalogInk } from './ink'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

interface Account { channel_id: string | null; status: 'not_connected' | 'authorizing' | 'connected' | 'disconnecting'; connected_at: string | null; listing_count: number; channel_active: boolean; disconnect_error: string | null }
type Import = { status: 'not_imported' } | { status: 'imported'; product_id: string; stage: ImportStage; syncing: boolean; own_rate_plan: boolean; price_adjustment_type: 'percent' | 'amount' | null; price_adjustment: number | null }
interface Listing { id: string; channel_id: string; title: string; city: string; country_code: string; import: Import; review_required: boolean }
interface Missing { listing_id: string; product_id: string; internal_name: string }
interface Change { listing_id: string; product_id: string | null; action: 'sync' | 'stop'; own_home: boolean; status: 'queued' | 'running' | 'done' | 'failed'; stage: ImportStage | null; error: { code: string; message: string } | null }
interface Details { currency: string; max_guests: number; nightly_rate: string; missing_fields: DetailField[]; check_in_time: string | null; check_in_end_time: string | null; check_out_time: string | null }
interface Home { product_id: string; internal_name: string; currency: string; channel: { status: string } | null }
interface Workspace {
  home_context: { homes: Home[] }; connection: Account & { connections: Account[] }
  inventory: { listings: Listing[]; missing_listings: Missing[] } | null
  listing_details: Array<Details & { id: string }>; member_options: Array<{ value: string; label: string }>; jobs: Change[]
}
const isWorkspace = (value: unknown): value is Workspace => isRecord(value) && isRecord(value.connection) && Array.isArray(value.connection.connections) && isRecord(value.home_context) && Array.isArray(value.home_context.homes)
  && (value.inventory === null || (isRecord(value.inventory) && Array.isArray(value.inventory.listings) && Array.isArray(value.inventory.missing_listings)))
  && Array.isArray(value.listing_details) && Array.isArray(value.member_options) && Array.isArray(value.jobs)
const isChanges = (value: unknown): value is { listings: Change[] } => isRecord(value) && Array.isArray(value.listings)
const isQuote = (value: unknown): value is { review: { title: string; detail: string; cancel_label: string; submit_label: string | null; billing_label: string | null } } =>
  isRecord(value) && isRecord(value.review) && typeof value.review.title === 'string' && typeof value.review.detail === 'string'
const isDetails = (value: unknown): value is Details => isRecord(value) && Array.isArray(value.missing_fields) && typeof value.max_guests === 'number'

type Adjustment = { price_adjustment_type: 'percent' | 'amount' | null; price_adjustment: number | null }
type Panel = { kind: 'details'; id: string } | { kind: 'home'; id: string } | { kind: 'price'; id: string }
const DETAIL_GROUPS: Array<{ title: 'location' | 'contact' | 'team'; fields: DetailField[] }> = [
  { title: 'location', fields: ['country', 'state', 'city', 'address', 'zipCode', 'timezone'] }, { title: 'contact', fields: ['email', 'phone'] }, { title: 'team', fields: ['assigned_member_id'] }]

/** The Airbnb sync checklist: every listing on the connected account, checked when it syncs; changes apply together and run on the server. */
export function AirbnbSync({ doc, host, ink, route, saved, confirm }: { doc: CatalogScreenDocument; host: DashboardHost; ink: CatalogInk; route: string | undefined; saved(): Promise<void>
  confirm(question: { title: string; description: string; confirmLabel: string; cancelLabel: string }): Promise<boolean> }) {
  const control = doc.airbnb_sync
  const [workspace, setWorkspace] = useState<Workspace>()
  const [changes, setChanges] = useState<Change[]>()
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const [checked, setChecked] = useState<string[]>([])
  const [entered, setEntered] = useState<Record<string, Record<string, string>>>({})
  const [assigned, setAssigned] = useState<Record<string, string>>({})
  const [ownHome, setOwnHome] = useState<string[]>([])
  const [details, setDetails] = useState<Record<string, Details>>({})
  const [panel, setPanel] = useState<Panel>()
  const [fullSync, setFullSync] = useState<{ id: string; note: string }>()
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const finishing = useRef(false)
  const labels = control?.labels ?? {}
  const text = (name: string, first?: string | number, second?: string | number) => (labels[name] ?? '').replaceAll('§1§', String(first ?? '')).replaceAll('§2§', String(second ?? ''))
  const api = control?.api_path ?? ''
  const path = (route ?? '').split('?')[0]!

  const listings = workspace?.inventory?.listings ?? []
  const syncedHomes = workspace?.home_context.homes.filter(home => home.channel?.status === 'connected') ?? []
  const connected = workspace?.connection.status === 'connected'
  const accounts = workspace?.connection.connections.flatMap(account => account.channel_id ? [{ ...account, channel_id: account.channel_id }] : []) ?? []
  const jobs = connected ? changes ?? workspace?.jobs ?? [] : []
  const pending = jobs.some(job => job.status === 'queued' || job.status === 'running')
  const failed = jobs.filter(job => job.status === 'failed')
  const syncing = (listing: Listing) => listing.import.status === 'imported' && listing.import.syncing
  const interrupted = (listing: Listing) => listing.import.status === 'imported' && isInterruptedStage(listing.import.stage)
  const sharesHome = (listing: Listing) => listing.import.status === 'imported' && listings.some(other => other.id !== listing.id && other.import.status === 'imported' && other.import.product_id === (listing.import as { product_id: string }).product_id)
  const homesFor = (listing: Listing) => syncedHomes.filter(home => listing.import.status !== 'imported' || home.product_id !== listing.import.product_id)
  const canUseExistingHome = (listing: Listing) => Boolean(control?.can_manage) && (homesFor(listing).length > 0 || sharesHome(listing))
    && (listing.import.status === 'not_imported' || listing.import.stage === 'complete' || listing.import.stage === 'draft')
  const needsDetails = (listing: Listing) => {
    const known = details[listing.id]
    return (listing.review_required || ownHome.includes(listing.id)) && known !== undefined && !entered[listing.id] && !assigned[listing.id] && known.missing_fields.length > 0
  }

  const read = useCallback(async () => {
    if (!control) return
    const result = await host.request(`${api}/status?view=workspace`)
    if (!isWorkspace(result)) throw new Error(text('read_connection'))
    setWorkspace(result)
    setChanges(undefined)
    setDetails(Object.fromEntries(result.listing_details.map(detail => [detail.id, detail])))
    setChecked((result.inventory?.listings ?? []).filter(listing => (listing.import.status === 'imported' && (listing.import.syncing || isInterruptedStage(listing.import.stage)))).map(listing => listing.id))
  }, [host, api, control])
  const run = useCallback(async (work: () => Promise<void>) => {
    setBusy(true)
    setFailure('')
    try { await work() } catch (cause) { setFailure(message(cause)) } finally { setBusy(false) }
  }, [])
  useEffect(() => { void run(read) }, [read, run])

  // The work continues on the server whether or not this screen is open; while it runs, read what syncs every few seconds.
  const follow = useCallback((delay = 3000) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(async () => {
      try {
        const result = await host.request(`${api}/sync`)
        if (!isChanges(result)) throw new Error(text('read_progress'))
        setChanges(result.listings)
        if (result.listings.some(job => job.status === 'queued' || job.status === 'running')) { follow(); return }
        await read()
        await saved()
        setEntered(current => Object.fromEntries(Object.entries(current).filter(([id]) => !listings.some(listing => listing.id === id && syncing(listing)))))
        setAssigned({})
        setOwnHome([])
      } catch (cause) { setFailure(message(cause)) }
    }, delay)
  }, [host, api, read, saved, listings])
  useEffect(() => { if (pending) follow(); return () => clearTimeout(timer.current) }, [pending])
  useEffect(() => host.subscribeRefresh(() => { if (pending) follow(0) }), [host, pending, follow])

  // Returning from Airbnb: the sign-in names the token and channel to complete.
  const complete = async (success: string | null, token: string | null, channelId: string | null) => {
    if (success !== 'true' || !token || !channelId) throw new Error(text('airbnb_declined'))
    const done = await host.request(`${api}/complete`, 'POST', { token, channel_id: channelId })
    if (!isRecord(done) || done.connected !== true) throw new Error(text('airbnb_declined'))
    await read()
    await saved()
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
  const toSync = listings.filter(listing => checked.includes(listing.id) && (!syncing(listing) || interrupted(listing) || assigned[listing.id] || ownHome.includes(listing.id)) && !needsDetails(listing))
  const toStop = listings.filter(listing => !checked.includes(listing.id) && syncing(listing))
  const count = (n: number) => `${n} ${n === 1 ? control.noun : control.plural}`
  const applyLabel = connected && !pending ? toSync.length && toStop.length ? text('update_items', count(toSync.length + toStop.length)) : toSync.length ? text('sync_items', count(toSync.length)) : toStop.length ? text('stop_items', count(toStop.length)) : null : null

  const priceNote = (listing: Listing): string | null => {
    if (listing.import.status !== 'imported' || !listing.import.own_rate_plan) return null
    const { price_adjustment_type: type, price_adjustment: value } = listing.import
    if (type === null || value === null) return text('same_as_home')
    const currency = syncedHomes.find(home => home.product_id === (listing.import as { product_id: string }).product_id)?.currency
    if (!currency || !isCurrencyCode(currency)) return text('same_as_home')
    const amount = type === 'percent' ? `${Math.abs(value)}%` : formatMinorAmount(Math.abs(value), currency)
    return `${text(value > 0 ? 'percent_up' : 'percent_down').split(' ')[0] ?? ''} ${value > 0 ? '+' : '−'} ${amount}`.trim()
  }
  const toggle = async (listing: Listing) => {
    const on = !checked.includes(listing.id)
    setChecked(on ? [...checked, listing.id] : checked.filter(id => id !== listing.id))
    if (!on || (!listing.review_required && !ownHome.includes(listing.id)) || assigned[listing.id]) return
    await run(async () => {
      let known = details[listing.id]
      if (!known) {
        const result = await host.request(`${api}/listings/${encodeURIComponent(listing.id)}`)
        if (!isDetails(result)) throw new Error(text('read_details'))
        known = result
        setDetails(current => ({ ...current, [listing.id]: result }))
      }
      if (known.missing_fields.length > 0 && !entered[listing.id]) setPanel({ kind: 'details', id: listing.id })
    })
  }
  const submit = (body: { sync?: Array<Record<string, unknown>>; stop_listing_ids: string[] }) => run(async () => {
    const result = await host.request(`${api}/sync`, 'POST', body)
    if (!isChanges(result)) throw new Error(text('start_change'))
    setChanges(result.listings)
    follow()
  })
  const apply = async () => {
    if (!applyLabel) return
    const sync = toSync.map(listing => ({ listing_id: listing.id, ...(assigned[listing.id] ? { product_id: assigned[listing.id] }
      : { ...(ownHome.includes(listing.id) ? { own_home: true } : {}), ...(entered[listing.id] ? { details: entered[listing.id] } : {}) }) }))
    const linking = toSync.some(listing => assigned[listing.id]), separating = toSync.some(listing => ownHome.includes(listing.id))
    if ((linking || separating) && !await confirm({ title: text(linking ? 'share_title' : 'own_title'), description: text('home_effects'), confirmLabel: applyLabel, cancelLabel: text('cancel') })) return
    // New homes are quoted on the plan before they sync, the same review the catalog's home activation shows.
    const adding = toSync.filter(listing => !syncing(listing) && !assigned[listing.id]).length
    if (control?.quote_path && adding) {
      const quote = await host.request(`${control.quote_path}?${new URLSearchParams({ adding: String(adding), view: 'activation' })}`)
      if (!isQuote(quote)) throw new Error(text('start_change'))
      if (!quote.review.submit_label) {
        if (await confirm({ title: quote.review.title, description: quote.review.detail, confirmLabel: quote.review.billing_label ?? text('billing'), cancelLabel: quote.review.cancel_label }) && control.billing_to) await host.openRoute({ to: control.billing_to, presentation: 'page' })
        return
      }
      if (!await confirm({ title: quote.review.title, description: quote.review.detail, confirmLabel: quote.review.submit_label, cancelLabel: quote.review.cancel_label })) return
    }
    await submit({ sync, stop_listing_ids: toStop.map(listing => listing.id) })
  }
  const retryFailed = () => submit({
    sync: failed.filter(job => job.action === 'sync' && listings.some(listing => listing.id === job.listing_id)).map(job => ({ listing_id: job.listing_id, ...(job.product_id && !job.own_home ? { product_id: job.product_id } : { ...(job.own_home ? { own_home: true } : {}), ...(entered[job.listing_id] ? { details: entered[job.listing_id] } : {}) }) })),
    stop_listing_ids: failed.filter(job => job.action === 'stop').map(job => job.listing_id) })
  const sendCalendar = (listing: Listing) => run(async () => {
    if (listing.import.status !== 'imported') return
    setFullSync({ id: listing.id, note: '…' })
    const result = await host.request(`${api}/imports/${encodeURIComponent(listing.import.product_id)}/calendar`, 'POST')
    if (!isRecord(result) || !isRecord(result.channel_push)) throw new Error(text('send_calendar'))
    setFullSync({ id: listing.id, note: String(result.channel_push.detail ?? result.channel_push.state ?? '') })
  })
  const connect = () => run(async () => {
    const authorize = host.account!.authorize
    const started = await host.request(`${api}/start${authorize ? '' : '?client=web'}`, 'POST')
    if (!isRecord(started) || typeof started.authorization_url !== 'string') throw new Error(text('airbnb_declined'))
    if (!authorize) return host.account!.navigate(started.authorization_url)
    // The app's own callback, where Blawby sends an app-started sign-in.
    const returned = await authorize(started.authorization_url, 'krabiclaw://airbnb/callback')
    if (!returned) return
    const result = new URL(returned).searchParams
    await complete(result.get('success'), result.get('token'), result.get('channel_id'))
  })
  const disconnect = (account: Account & { channel_id: string }) => run(async () => {
    const result = await host.request(`${api}/disconnect`, 'POST', { channel_id: account.channel_id, retry: Boolean(account.disconnect_error) })
    if (!isRecord(result) || typeof result.disconnected !== 'boolean') throw new Error(text('disconnect_failed'))
    await read()
    await saved()
  })
  const stopListing = (id: string) => submit({ stop_listing_ids: [id] })

  const button = (label: string, onPress: () => void, primary = false, disabled = false) => <Pressable key={label} accessibilityRole="button" disabled={busy || disabled} onPress={onPress}
    style={{ padding: 12, borderRadius: 8, alignSelf: 'flex-start', opacity: busy || disabled ? 0.5 : 1, backgroundColor: primary ? ink.text : ink.card }}><Text style={{ color: primary ? ink.background : ink.text }}>{label}</Text></Pressable>
  const heading = (value: string) => <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600', fontSize: 18 }}>{value}</Text>

  if (!workspace) return failure ? <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text> : <ActivityIndicator />
  if (!control.entitled && workspace.connection.status === 'not_connected') return <View style={{ gap: 8, padding: 16, borderRadius: 12, backgroundColor: ink.card }}>
    <Text style={{ color: ink.secondary }}>{text('locked')}</Text>
    {control.billing_to ? <Pressable accessibilityRole="button" onPress={() => void host.openRoute({ to: control.billing_to!, presentation: 'page' })}><Text style={{ color: ink.accent, textDecorationLine: 'underline' }}>{text('billing')}</Text></Pressable> : null}</View>

  const open = panel && listings.find(listing => listing.id === panel.id)
  const rowFor = (listing: Listing) => {
    const job = jobs.find(candidate => candidate.listing_id === listing.id)
    const subtitle = [listing.city, listing.country_code].filter(Boolean).join(', ')
    const home = syncedHomes.find(candidate => candidate.product_id === assigned[listing.id])
    const own = ownHome.includes(listing.id)
    let note: string | null
    if (job && (job.status === 'queued' || job.status === 'running')) note = job.action === 'stop' ? text('stopping') : job.stage ? importStageTitle(job.stage) : text('preparing')
    else if (fullSync?.id === listing.id) note = fullSync.note
    else if (job?.status === 'failed') note = job.error?.message ?? null
    else if (interrupted(listing)) note = text('unfinished')
    else note = home ? `${text('shares')} ${home.internal_name}` : own ? text('own_home') : listing.import.status === 'imported' && listing.import.stage === 'draft' ? text('draft') : priceNote(listing)
    const idle = !(job && (job.status === 'queued' || job.status === 'running'))
    const actions: Array<[string, () => void]> = idle ? [
      ...canUseExistingHome(listing) ? [[text(home || own ? 'change_home' : 'use_existing_home'), () => setPanel({ kind: 'home', id: listing.id })] as [string, () => void]] : [],
      ...needsDetails(listing) ? [[text('add_details'), () => setPanel({ kind: 'details', id: listing.id })] as [string, () => void]] : [],
      ...control.can_manage && control.entitled && priceNote(listing) && !home && !own ? [[text('price'), () => setPanel({ kind: 'price', id: listing.id })] as [string, () => void]] : [],
      ...control.can_manage && control.entitled && listing.import.status === 'imported' && listing.import.stage === 'complete' && listing.import.syncing && !home && !own ? [[text('sync_full_calendar'), () => void sendCalendar(listing)] as [string, () => void]] : [],
      ...listing.import.status === 'imported' ? [[text('view_home'), () => void host.openRoute({ to: `${control.products_to}/${(listing.import as { product_id: string }).product_id}`, presentation: 'page' })] as [string, () => void]] : [],
    ] : []
    return <View key={listing.id} style={{ gap: 6, paddingVertical: 8 }}>
      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: checked.includes(listing.id), disabled: busy || pending }} disabled={busy || pending} onPress={() => void toggle(listing)} style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
        <View style={{ width: 24, height: 24, borderRadius: 6, borderWidth: 1, borderColor: ink.border, alignItems: 'center', justifyContent: 'center', backgroundColor: checked.includes(listing.id) ? ink.text : undefined }}>
          {checked.includes(listing.id) ? <Text style={{ color: ink.background }}>✓</Text> : null}</View>
        <View style={{ flex: 1 }}><Text style={{ color: ink.text, fontWeight: '500' }}>{listing.title}</Text>
          {subtitle ? <Text style={{ color: ink.secondary }}>{subtitle}</Text> : null}
          {note ? <Text style={{ color: job?.status === 'failed' || interrupted(listing) ? ink.accent : ink.secondary }}>{note}</Text> : null}</View>
      </Pressable>
      {actions.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingLeft: 36 }}>{actions.map(([label, onPress]) => button(label, onPress))}</View> : null}
    </View>
  }

  return <View style={{ gap: 16 }}>
    <View style={{ gap: 8 }}>{heading(accounts.length > 1 ? text('accounts') : text('account'))}
      {accounts.map(account => <View key={account.channel_id} style={{ gap: 2 }}>
        <Text style={{ color: ink.text, fontWeight: '600' }}>{listings.find(listing => listing.channel_id === account.channel_id)?.title ?? text('airbnb')}</Text>
        <Text style={{ color: ink.secondary }}>{text('linked', account.listing_count)}</Text>
        {account.disconnect_error ? <Text accessibilityRole="alert" style={{ color: ink.accent }}>{account.disconnect_error}</Text> : null}
        {control.can_manage ? button(`${account.disconnect_error ? text('retry_disconnecting') : text('disconnect')} ${accounts.length > 1 ? listings.find(listing => listing.channel_id === account.channel_id)?.title ?? '' : text('airbnb')}`.trim(), () => void disconnect(account), false, pending || account.status === 'disconnecting') : null}
      </View>)}
      {control.can_manage && control.entitled ? button(connected ? text('connect_another') : text('connect'), () => void connect(), !connected) : null}
    </View>
    {connected ? <View style={{ gap: 8 }}>
      <Text style={{ color: ink.secondary }}>{text('checked_lead')}</Text>
      {pending ? <Text style={{ color: ink.secondary }}>{text('updating', jobs.filter(job => job.status === 'queued' || job.status === 'running').length)}</Text>
        : failed[0] ? <Text style={{ color: ink.accent }}>{text('needs_attention', failed[0].error?.message ?? '')}</Text>
          : <Text style={{ color: ink.secondary }}>{text('syncing_count', listings.filter(syncing).length, listings.length)}</Text>}
      {failed.length && !pending ? button(text('retry'), () => void retryFailed()) : null}
      {listings.length > 1 && !pending ? <View style={{ flexDirection: 'row', gap: 8 }}>{button(text('select_all'), () => setChecked(listings.map(listing => listing.id)))}{button(text('select_none'), () => setChecked([]))}</View> : null}
      {listings.length ? listings.map(rowFor) : <Text style={{ color: ink.secondary }}>{text('empty')}</Text>}
      {workspace.inventory?.missing_listings.length ? <View style={{ gap: 6 }}>{heading(text('missing_title'))}<Text style={{ color: ink.secondary }}>{text('missing_detail')}</Text>
        {workspace.inventory.missing_listings.map(listing => <View key={listing.listing_id} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <Pressable accessibilityRole="link" onPress={() => void host.openRoute({ to: `${control.products_to}/${listing.product_id}`, presentation: 'page' })}><Text style={{ color: ink.text, textDecorationLine: 'underline' }}>{listing.internal_name}</Text></Pressable>
          {control.can_manage ? button(text('stop_sync'), () => void stopListing(listing.listing_id), false, pending) : null}</View>)}</View> : null}
    </View> : null}
    {open && panel?.kind === 'details' ? <DetailsPanel listing={open} details={details[open.id]} members={workspace.member_options} entered={entered[open.id] ?? {}} text={text} ink={ink}
      cancel={() => { setChecked(checked.filter(id => id !== open.id)); setPanel(undefined) }}
      done={values => { setEntered(current => ({ ...current, [open.id]: values })); if (!checked.includes(open.id)) setChecked([...checked, open.id]); setPanel(undefined) }} /> : null}
    {open && panel?.kind === 'home' ? <View style={{ gap: 8, padding: 16, borderRadius: 12, backgroundColor: ink.card }}>{heading(text('choose_home'))}
      <Text style={{ color: ink.secondary }}>{text('share_text', open.title)}{sharesHome(open) ? ` ${text('own_text')}` : ''}</Text>
      {assigned[open.id] || ownHome.includes(open.id) ? button(open.import.status === 'imported' ? text('keep_current_home') : text('import_new'), () => { clearHome(open.id); setPanel(undefined) }) : null}
      {sharesHome(open) && !ownHome.includes(open.id) ? button(text('own_home'), () => { chooseOwn(open.id); setPanel(undefined) }) : null}
      {homesFor(open).map(home => button(home.internal_name + (assigned[open.id] === home.product_id ? ' ✓' : ''), () => { chooseExisting(open.id, home.product_id); setPanel(undefined) }))}
      {button(text('cancel'), () => setPanel(undefined))}</View> : null}
    {open && panel?.kind === 'price' && open.import.status === 'imported' ? <PricePanel listing={open} currency={syncedHomes.find(home => home.product_id === (open.import as { product_id: string }).product_id)?.currency} text={text} ink={ink}
      cancel={() => setPanel(undefined)} save={adjustment => run(async () => {
        const result = await host.request(`${api}/listings/${encodeURIComponent(open.id)}`, 'PATCH', adjustment)
        if (!isRecord(result) || result.listing_id !== open.id) throw new Error(text('save_price'))
        setPanel(undefined)
        await read()
      })} /> : null}
    {applyLabel ? button(applyLabel, () => void apply(), true) : null}
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
  </View>

  function clearHome(id: string) { setAssigned(({ [id]: _removed, ...rest }) => rest); setOwnHome(current => current.filter(value => value !== id)) }
  function chooseOwn(id: string) { setAssigned(({ [id]: _removed, ...rest }) => rest); setOwnHome(current => [...new Set([...current, id])]); if (!checked.includes(id)) setChecked(current => [...current, id]) }
  function chooseExisting(id: string, productId: string) { setAssigned(current => ({ ...current, [id]: productId })); setOwnHome(current => current.filter(value => value !== id)); if (!checked.includes(id)) setChecked(current => [...current, id]) }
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
      <Pressable accessibilityRole="button" disabled={!complete} onPress={() => done(Object.fromEntries(details.missing_fields.map(field => [field, values[field]!.trim()])))} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.text, opacity: complete ? 1 : 0.4 }}>
        <Text style={{ color: ink.background }}>{text('done')}</Text></Pressable>
    </View>
  </View>
}

type Kind = 'home' | 'percent_up' | 'percent_down' | 'amount_up' | 'amount_down'
function PricePanel({ listing, currency, text, ink, cancel, save }: { listing: Listing; currency: string | undefined; text(name: string, first?: string | number): string; ink: CatalogInk; cancel(): void; save(adjustment: Adjustment): Promise<void> }) {
  const current = listing.import.status === 'imported' ? listing.import : null
  const code = currency && isCurrencyCode(currency) ? currency as CurrencyCode : null
  const value = current?.price_adjustment ?? 0
  const [kind, setKind] = useState<Kind>(!current || current.price_adjustment_type === null ? 'home' : `${current.price_adjustment_type}_${value > 0 ? 'up' : 'down'}` as Kind)
  const [input, setInput] = useState(!current || !code ? '' : current.price_adjustment_type === 'amount' ? (Math.abs(value) / 10 ** currencyFractionDigits(code)).toFixed(currencyFractionDigits(code)) : current.price_adjustment_type === 'percent' ? String(Math.abs(value)) : '')
  const chosen = useMemo<Adjustment | null>(() => {
    if (kind === 'home') return { price_adjustment_type: null, price_adjustment: null }
    const sign = kind.endsWith('_up') ? 1 : -1
    const typed = input.trim()
    if (kind.startsWith('percent')) {
      if (!/^\d+$/.test(typed) || Number(typed) === 0 || (sign < 0 && Number(typed) >= 100) || Number(typed) > 1000) return null
      return { price_adjustment_type: 'percent', price_adjustment: sign * Number(typed) }
    }
    if (!code) return null
    const digits = currencyFractionDigits(code)
    if (!new RegExp(digits === 0 ? '^(?:0|[1-9]\\d*)$' : `^(?:0|[1-9]\\d*)(?:\\.\\d{1,${digits}})?$`).test(typed)) return null
    const minor = majorAmountToMinor(typed, code)
    return minor > 0 ? { price_adjustment_type: 'amount', price_adjustment: sign * minor } : null
  }, [kind, input, code])
  const kinds: Kind[] = ['home', 'percent_up', 'percent_down', 'amount_up', 'amount_down']
  return <View style={{ gap: 8, padding: 16, borderRadius: 12, backgroundColor: ink.card }}>
    <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600', fontSize: 18 }}>{listing.title}</Text>
    <Text style={{ color: ink.secondary }}>{text('price_intro')}</Text>
    {kinds.map(option => <Pressable key={option} accessibilityRole="radio" accessibilityState={{ selected: kind === option }} onPress={() => setKind(option)}
      style={{ padding: 10, borderRadius: 8, borderWidth: 1, borderColor: kind === option ? ink.text : ink.border }}><Text style={{ color: ink.text }}>{text(option === 'home' ? 'same_as_home' : option)}</Text></Pressable>)}
    {kind !== 'home' ? <TextInput accessibilityLabel={kind.startsWith('percent') ? text('percent') : text('amount', code ?? '')} inputMode="decimal" value={input} onChangeText={setInput}
      style={{ color: ink.text, borderColor: ink.border, borderWidth: 1, borderRadius: 8, padding: 12 }} /> : null}
    <View style={{ flexDirection: 'row', gap: 12 }}>
      <Pressable accessibilityRole="button" onPress={cancel} style={{ padding: 12 }}><Text style={{ color: ink.text }}>{text('cancel')}</Text></Pressable>
      <Pressable accessibilityRole="button" disabled={!chosen} onPress={() => chosen && void save(chosen)} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.text, opacity: chosen ? 1 : 0.4 }}>
        <Text style={{ color: ink.background }}>{text('save')}</Text></Pressable>
    </View>
  </View>
}
