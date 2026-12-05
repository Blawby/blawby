import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native'
import { Picker } from '@react-native-picker/picker'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { formatMinorAmount } from '../../../../shared/prices'
import { isMigrationContext, isMigrationPreview, isMigrationReceipt, isMigrationVerification, MIGRATION_FIELD_LABELS, MIGRATION_FIELDS, MIGRATION_MAX_CSV_BYTES, MIGRATION_REQUIRED_FIELDS,
  type MigrationBlock, type MigrationContext, type MigrationDateFormat, type MigrationDecimalFormat, type MigrationField, type MigrationInput, type MigrationPreview, type MigrationReceipt, type MigrationVerification } from '../../../../shared/stay-migration'
import type { DashboardHost } from '../host'
import { message, type CatalogInk } from './ink'

type Step = 'upload' | 'columns' | 'homes' | 'review' | 'verify'
const STEPS: Step[] = ['upload', 'columns', 'homes', 'review', 'verify']
const STEP_KEYS: Record<Step, string> = { upload: 'your_hostaway_export', columns: 'match_the_columns', homes: 'homes_and_blocked_dates', review: 'review_your_move', verify: 'check_your_calendars' }
type Draft = Omit<MigrationInput, 'date_format' | 'decimal_format'> & { date_format: MigrationDateFormat | ''; decimal_format: MigrationDecimalFormat | ''; filename: string; paused: boolean; additional_homes: string[] }
const blank = (): Draft => ({ csv: '', columns: {}, homes: {}, blocks: [], blocks_reviewed: [], overrides: {}, date_format: '', decimal_format: '', filename: '', paused: false, additional_homes: [] })
const OPTIONAL_FIELDS = MIGRATION_FIELDS.filter(field => !MIGRATION_REQUIRED_FIELDS.includes(field))
const CORRECTION_FIELDS = MIGRATION_FIELDS.filter(field => !['source_id', 'source_listing'].includes(field))
const UNMAPPED = '__unmapped__'

/** The one-time move from Hostaway: pick the export, match columns and homes, review every stay, import, then check the calendars. */
export function HostawayMigration({ doc, host, ink, saved }: { doc: CatalogScreenDocument; host: DashboardHost; ink: CatalogInk; saved(): Promise<void> }) {
  const control = doc.hostaway_migration
  const [step, setStep] = useState<Step>('upload')
  const [context, setContext] = useState<MigrationContext>()
  const [draft, setDraft] = useState<Draft>(blank)
  const [preview, setPreview] = useState<MigrationPreview | null>(null)
  const [receipt, setReceipt] = useState<MigrationReceipt | null>(null)
  const [verification, setVerification] = useState<MigrationVerification | null>(null)
  const [unpaused, setUnpaused] = useState(false)
  const [lastPreview, setLastPreview] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const active = useRef(true)
  useEffect(() => () => { active.current = false }, [])
  const text = (key: string, a?: string | number, b?: string | number, c?: string | number, d?: string | number) =>
    (control?.messages[`cms.${key}`] ?? '').replaceAll('§1§', String(a ?? '')).replaceAll('§2§', String(b ?? '')).replaceAll('§3§', String(c ?? '')).replaceAll('§4§', String(d ?? ''))
  const api = control?.api_path ?? '/api/dashboard/stays/migration'

  useEffect(() => {
    if (!control) return
    host.request(api).then(result => { if (!isMigrationContext(result)) throw new Error(text('could_not_load_your_homes')); setContext(result) }, cause => setFailure(message(cause)))
  }, [control])

  const input = useMemo(() => ({ csv: draft.csv, columns: draft.columns, homes: draft.homes, blocks: draft.blocks, blocks_reviewed: draft.blocks_reviewed, overrides: draft.overrides, date_format: draft.date_format, decimal_format: draft.decimal_format }), [draft])
  const signature = JSON.stringify(input)
  const dirty = signature !== lastPreview
  const importComplete = Boolean(receipt) && receipt!.failed === 0 && !receipt!.has_more && receipt!.remaining === 0 && !receipt!.outcomes.some(outcome => ['failed', 'pending'].includes(outcome.state) || outcome.completion_pending) && receipt!.blocks.every(block => block.state === 'saved')
  const mappingsReady = Boolean(preview) && (preview!.source_listings.length > 0 || draft.additional_homes.length > 0) && preview!.source_listings.every(source => Boolean(draft.homes[source]))
  const blocksReady = mappingsReady && [...new Set([...Object.values(draft.homes), ...draft.additional_homes])].every(id => draft.blocks_reviewed.includes(id))
  const homes = context?.homes ?? []
  const targetName = (productId: string | null) => homes.find(home => home.product_id === productId)?.name ?? ''
  if (!control) return null

  const invalidate = () => { setVerification(null); setUnpaused(false) }
  const edit = (change: Partial<Draft>) => { setDraft(current => ({ ...current, ...change })); invalidate() }
  const refreshPreview = async (body: Record<string, unknown> = input) => {
    const response = await host.request(`${api}/preview`, 'POST', body)
    if (!isMigrationPreview(response)) throw new Error(text('the_export_could_not_be_read'))
    if (active.current) { setPreview(response); setLastPreview(JSON.stringify(body)) }
    return response
  }
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setFailure('')
    try { await work() } catch (cause) { setFailure(message(cause)) } finally { setBusy(false) }
  }
  const pickFile = () => run(async () => {
    if (!host.pickTextFile) throw new Error(text('the_export_could_not_be_read'))
    const file = await host.pickTextFile('.csv,text/csv', MIGRATION_MAX_CSV_BYTES)
    if (!file) return
    if (file.size > MIGRATION_MAX_CSV_BYTES) throw new Error(text('choose_a_file_no_larger_than_value_1_mb', MIGRATION_MAX_CSV_BYTES / 1_000_000))
    const next = { ...blank(), csv: file.text, filename: file.name }
    setDraft(next); setPreview(null); setLastPreview(''); setReceipt(null); setVerification(null); setUnpaused(false)
    const body = (value: Draft) => ({ csv: value.csv, columns: value.columns, homes: value.homes, blocks: value.blocks, blocks_reviewed: value.blocks_reviewed, overrides: value.overrides, date_format: value.date_format, decimal_format: value.decimal_format })
    const first = await refreshPreview(body(next))
    const matched = { ...next, columns: { ...first.suggested_columns } }
    setDraft(matched)
    await refreshPreview(body(matched))
  })

  const payload = () => ({ ...(JSON.parse(signature) as MigrationInput), fingerprint: preview!.fingerprint })
  const checkCalendars = async () => {
    if (!importComplete) throw new Error(text('finish_or_retry_the_incomplete_import_from_review_your_move_before_checking'))
    setVerification(null); setUnpaused(false)
    const body = payload()
    const allIds = [...new Set([...Object.values(body.homes), ...body.blocks_reviewed, ...body.blocks.map(block => block.product_id)])].sort()
    const checked = new Map<string, MigrationVerification['homes'][number]>()
    const issues = new Set<string>()
    for (let offset = 0; offset < allIds.length && active.current; offset += 5) {
      const result = await host.request(`${api}/verify`, 'POST', { ...body, product_ids: allIds.slice(offset, offset + 5) })
      if (!isMigrationVerification(result)) throw new Error(text('the_migration_could_not_be_completed'))
      if (result.fingerprint !== body.fingerprint || JSON.stringify([...result.all_product_ids].sort()) !== JSON.stringify(allIds)) throw new Error(text('the_verification_scope_changed_update_your_preview_and_check_the_calendars_again'))
      for (const home of result.homes) checked.set(home.product_id, home)
      for (const issue of result.issues) issues.add(issue)
      const complete = allIds.every(id => checked.has(id))
      const verified = allIds.flatMap(id => checked.has(id) ? [checked.get(id)!] : [])
      setVerification({ ...result, homes: verified, issues: [...issues], product_ids: verified.map(home => home.product_id), scope_complete: complete,
        state: complete && issues.size === 0 && verified.every(home => home.state === 'verified' && home.unverified_dates.length === 0 && home.mismatches.length === 0) ? 'verified' : 'needs_attention' })
    }
  }
  const importStays = async () => {
    const body = payload()
    const importedIds = new Set<string>()
    let previousRemaining: number | null = null
    let finished: MigrationReceipt | null = null
    setVerification(null); setUnpaused(false)
    while (active.current) {
      const result = await host.request(`${api}/import`, 'POST', body)
      if (!isMigrationReceipt(result)) throw new Error(text('the_migration_could_not_be_completed'))
      for (const outcome of result.outcomes) if (outcome.state === 'imported') importedIds.add(outcome.source_id)
      finished = { ...result, imported: importedIds.size, existing: result.outcomes.filter(outcome => outcome.state === 'existing' && !importedIds.has(outcome.source_id)).length }
      setReceipt(finished)
      if (result.failed || result.blocks.some(block => block.state === 'failed')) { setFailure(text('some_records_need_attention_saved_stays_are_retained_update_the_preview_before')); await refreshPreview(); return }
      if (!result.has_more) break
      const progressed = result.outcomes.some(outcome => outcome.committed && ['imported', 'existing'].includes(outcome.state) && !outcome.completion_pending) || result.blocks.some(block => block.state === 'saved' && block.committed)
      if (!progressed || (previousRemaining !== null && result.remaining >= previousRemaining)) throw new Error(text('the_remaining_records_could_not_advance_saved_records_are_retained_resolve_the'))
      previousRemaining = result.remaining
    }
    if (!active.current || !finished) return
    const complete = finished.failed === 0 && !finished.has_more && finished.remaining === 0 && !finished.outcomes.some(outcome => ['failed', 'pending'].includes(outcome.state) || outcome.completion_pending) && finished.blocks.every(block => block.state === 'saved')
    if (!complete) { setFailure(text('some_imported_records_still_need_delivery_return_to_this_review_and_retry')); await refreshPreview(); return }
    setStep('verify')
    await saved()
    await checkCalendars()
  }

  const disabled = busy || !context || (step === 'upload' ? !draft.csv || !draft.paused : step === 'columns' ? !draft.columns.source_id || !draft.columns.source_listing || !draft.date_format || !draft.decimal_format
    : step === 'homes' ? !blocksReady : step === 'review' ? !preview : !importComplete || dirty)
  const next = STEPS[STEPS.indexOf(step) + 1]
  const nextLabel = step === 'verify' ? text('check_calendars_again') : step === 'review' ? dirty || !preview?.can_import ? text('update_preview') : receipt?.failed ? text('retry_import') : text('import_stays') : text('next_value_1', text(STEP_KEYS[next!]))
  const advance = () => run(async () => {
    if (step === 'verify') { await checkCalendars(); return }
    if (step === 'review') { if (dirty || !preview?.can_import) await refreshPreview(); else await importStays(); return }
    await refreshPreview()
    setStep(next!)
  })

  const button = (label: string, onPress: () => void, primary = false, off = false) => <Pressable accessibilityRole="button" disabled={busy || off} onPress={onPress}
    style={{ padding: 12, borderRadius: 8, alignSelf: 'flex-start', opacity: busy || off ? 0.5 : 1, backgroundColor: primary ? ink.text : ink.card }}><Text style={{ color: primary ? ink.background : ink.text }}>{label}</Text></Pressable>
  const check = (label: string, on: boolean, toggle: (value: boolean) => void) => <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: on }} onPress={() => toggle(!on)} style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
    <View style={{ width: 22, height: 22, borderRadius: 6, borderWidth: 1, borderColor: ink.border, backgroundColor: on ? ink.text : undefined, alignItems: 'center', justifyContent: 'center' }}>{on ? <Text style={{ color: ink.background }}>✓</Text> : null}</View>
    <Text style={{ flex: 1, color: ink.text }}>{label}</Text></Pressable>
  const field = (label: string, child: React.ReactNode) => <View key={label} style={{ gap: 4 }}><Text style={{ color: ink.text }}>{label}</Text>{child}</View>
  const pick = (label: string, value: string, items: Array<{ label: string; value: string }>, onChange: (value: string) => void, placeholder?: string) =>
    <Picker accessibilityLabel={label} selectedValue={value} style={{ color: ink.text }} onValueChange={next => onChange(String(next))}>
      {placeholder ? <Picker.Item label={placeholder} value="" /> : null}{items.map(item => <Picker.Item key={item.value} label={item.label} value={item.value} />)}</Picker>
  const input_ = (label: string, value: string, onChange: (value: string) => void, placeholder?: string) => <TextInput accessibilityLabel={label} value={value} placeholder={placeholder} onChangeText={onChange} autoCapitalize="none"
    style={{ color: ink.text, borderColor: ink.border, borderWidth: 1, borderRadius: 8, padding: 12 }} />
  const heading = (value: string) => <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600', fontSize: 16 }}>{value}</Text>
  const columnItems = [{ label: text('not_in_this_export'), value: UNMAPPED }, ...(preview?.headers ?? []).map(value => ({ label: value, value }))]
  const setColumn = (key: MigrationField, value: string) => {
    const column = value === UNMAPPED ? '' : value
    if (draft.columns[key] === column) return
    const reset = key === 'source_id' || key === 'source_listing' ? { homes: {}, overrides: {}, blocks: [], blocks_reviewed: [], additional_homes: [] } : {}
    if (Object.keys(reset).length) setReceipt(null)
    edit({ columns: { ...draft.columns, [key]: column }, ...reset })
  }
  const selected = () => new Set([...Object.values(draft.homes), ...draft.additional_homes])
  const prune = (change: Partial<Draft>) => {
    const merged = { ...draft, ...change }
    const chosen = new Set([...Object.values(merged.homes), ...merged.additional_homes])
    edit({ ...change, blocks: merged.blocks.filter(block => chosen.has(block.product_id)), blocks_reviewed: merged.blocks_reviewed.filter(id => chosen.has(id)) })
  }
  const mapped = homes.filter(home => selected().has(home.product_id))
  const setBlock = (index: number, change: Partial<MigrationBlock>) => edit({ blocks: draft.blocks.map((block, at) => at === index ? { ...block, ...change } : block) })
  const override = (sourceId: string, key: MigrationField, value: string) => {
    const previous = draft.overrides && Object.hasOwn(draft.overrides, sourceId) ? draft.overrides[sourceId]! : {}
    edit({ overrides: { ...draft.overrides, [sourceId]: value ? { ...previous, [key]: value } : Object.fromEntries(Object.entries(previous).filter(([name]) => name !== key)) } })
  }
  const stayLink = (id: string) => button(text('view_saved_stay'), () => void host.openRoute({ to: `${control.bookings_to}/${id}`, presentation: 'page' }))

  return <View style={{ gap: 16 }}>
    <Text style={{ color: ink.secondary }}>{text('this_is_a_one_time_move_using_your_export_your_hostaway_account')}</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{STEPS.map(key => <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: key === step }} disabled={busy} onPress={() => setStep(key)}
      style={{ padding: 8, borderRadius: 8, backgroundColor: key === step ? ink.text : ink.card }}><Text style={{ color: key === step ? ink.background : ink.text }}>{text(STEP_KEYS[key])}</Text></Pressable>)}</View>
    {!context && !failure ? <ActivityIndicator /> : null}
    {step === 'upload' ? <View style={{ gap: 12 }}>
      <Text style={{ color: ink.secondary }}>1. {text('pause_the_airbnb_listings_you_are_moving_and_keep_them_paused_while')}</Text>
      <Text style={{ color: ink.secondary }}>2. {text('in_hostaway_open_content_1_and_choose_the_complete_list_of_fields')}</Text>
      <Text style={{ color: ink.secondary }}>3. {text('include_every_current_and_future_stay_across_all_booking_channels_include_guests')}</Text>
      {button(text('hostaway_export_instructions'), () => void host.openRoute({ to: control.instructions_url, presentation: 'external' }))}
      {button(text('reservation_export'), () => void pickFile())}
      {draft.filename ? <Text style={{ color: ink.secondary }}>{text('value_1_value_2_reservation_rows', draft.filename, preview?.rows.length ?? 0)}</Text> : null}
      {check(text('i_ve_paused_the_affected_airbnb_listings_for_this_handover'), draft.paused, value => edit({ paused: value }))}
      <Text style={{ color: ink.secondary }}>{text('blawby_does_not_pause_or_reopen_your_listings_manual_blocks_are_reviewed')}</Text>
      {context && !context.homes.length ? <View style={{ gap: 8 }}>{heading(text('add_your_airbnb_homes_first'))}<Text style={{ color: ink.secondary }}>{text('keep_the_listings_paused_sync_the_homes_you_are_moving_then_return')}</Text>
        {button(text('open_airbnb_sync'), () => void host.openRoute({ to: control.airbnb_to, presentation: 'page' }))}</View> : null}
    </View> : null}
    {step === 'columns' ? <View style={{ gap: 12 }}>
      {field(text('date_format'), pick(text('date_format'), draft.date_format, [{ label: text('year_month_day_2026_11_04'), value: 'iso' }, { label: text('month_day_year_11_04_2026'), value: 'mdy' }, { label: text('day_month_year_04_11_2026'), value: 'dmy' }],
        value => edit({ date_format: value as MigrationDateFormat | '' }), text('choose_the_export_s_date_format')))}
      {field(text('decimal_format'), pick(text('decimal_format'), draft.decimal_format, [{ label: text('decimal_point_3700_00'), value: 'dot' }, { label: text('decimal_comma_3700_00'), value: 'comma' }],
        value => edit({ decimal_format: value as MigrationDecimalFormat | '' }), text('choose_the_export_s_decimal_format')))}
      {MIGRATION_REQUIRED_FIELDS.map(key => field(MIGRATION_FIELD_LABELS[key], pick(MIGRATION_FIELD_LABELS[key], draft.columns[key] || UNMAPPED, columnItems, value => setColumn(key, value))))}
      {heading(text('additional_details_and_payment_receipts'))}
      {OPTIONAL_FIELDS.map(key => field(MIGRATION_FIELD_LABELS[key], pick(MIGRATION_FIELD_LABELS[key], draft.columns[key] || UNMAPPED, columnItems, value => setColumn(key, value))))}
      <Text style={{ color: ink.secondary }}>{text('suggested_column_matches_are_shown_for_you_to_confirm_missing_values_stay')}</Text>
    </View> : null}
    {step === 'homes' ? <View style={{ gap: 12 }}>
      <Text style={{ color: ink.secondary }}>{text('compare_every_hostaway_home_s_calendar_including_homes_absent_from_this_export')}</Text>
      {!draft.columns.source_listing ? <Text style={{ color: ink.accent }}>{text('choose_the_hostaway_property_column_before_matching_your_homes')}</Text>
        : preview && !preview.source_listings.length ? <Text style={{ color: ink.secondary }}>{text('no_properties_have_current_or_future_reservation_rows_select_any_homes_with')}</Text> : null}
      {(preview?.source_listings ?? []).map(source => field(source, <View>{pick(text('blawby_home_for_value_1', source), draft.homes[source] ?? '', homes.map(home => ({ label: home.name, value: home.product_id })),
        value => prune({ homes: { ...draft.homes, [source]: value }, additional_homes: draft.additional_homes.filter(id => id !== value) }), text('choose_the_matching_blawby_home'))}
        {homes.find(home => home.product_id === draft.homes[source]) ? <Text style={{ color: ink.secondary }}>{homes.find(home => home.product_id === draft.homes[source])!.timezone} · {homes.find(home => home.product_id === draft.homes[source])!.currency}</Text> : null}</View>))}
      {heading(text('other_homes_with_manual_blocked_dates'))}<Text style={{ color: ink.secondary }}>{text('include_homes_missing_from_the_reservation_export_if_their_hostaway_calendars_have')}</Text>
      {homes.filter(home => !Object.values(draft.homes).includes(home.product_id)).map(home => <View key={home.product_id}>{check(home.name, draft.additional_homes.includes(home.product_id),
        value => prune({ additional_homes: value ? [...draft.additional_homes, home.product_id] : draft.additional_homes.filter(id => id !== home.product_id) }))}</View>)}
      {mapped.map(home => <View key={home.product_id} style={{ gap: 8, padding: 12, borderRadius: 12, backgroundColor: ink.card }}>
        {heading(text('value_1_manual_blocked_dates', home.name))}<Text style={{ color: ink.secondary }}>{text('check_this_home_s_hostaway_calendar_for_maintenance_owner_stays_and_other')}</Text>
        {draft.blocks.map((block, index) => block.product_id === home.product_id ? <View key={index} style={{ gap: 8 }}>
          {field(text('blocked_from'), input_(text('blocked_from'), block.from, value => setBlock(index, { from: value }), 'YYYY-MM-DD'))}
          {field(text('first_available_date'), input_(text('first_available_date'), block.to, value => setBlock(index, { to: value }), 'YYYY-MM-DD'))}
          {field(text('reason'), input_(text('block_reason'), block.note ?? '', value => setBlock(index, { note: value })))}
          {button(text('remove_blocked_dates'), () => edit({ blocks: draft.blocks.filter((_, at) => at !== index), blocks_reviewed: draft.blocks_reviewed.filter(id => id !== home.product_id) }))}</View> : null)}
        {button(text('add_blocked_dates'), () => edit({ blocks: [...draft.blocks, { product_id: home.product_id, from: '', to: '', note: '' }], blocks_reviewed: draft.blocks_reviewed.filter(id => id !== home.product_id) }))}
        {check(text('i_checked_value_1_s_manual_blocks_and_included_every_missing_closure', home.name), draft.blocks_reviewed.includes(home.product_id),
          value => edit({ blocks_reviewed: [...draft.blocks_reviewed.filter(id => id !== home.product_id), ...value ? [home.product_id] : []] }))}</View>)}
      {context && !context.homes.length ? button(text('open_airbnb_sync'), () => void host.openRoute({ to: control.airbnb_to, presentation: 'page' })) : null}
    </View> : null}
    {step === 'review' ? <View style={{ gap: 12 }}>
      {preview ? <>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{[[text('ready_to_import'), preview.counts.ready], [text('already_in_blawby'), preview.counts.existing], [text('need_attention'), preview.counts.needs_attention], [text('skipped_with_a_reason'), preview.counts.skipped]]
          .map(([label, count]) => <View key={String(label)} style={{ minWidth: 140, padding: 12, borderRadius: 12, backgroundColor: ink.card }}><Text style={{ color: ink.text, fontSize: 24, fontWeight: '600' }}>{count}</Text><Text style={{ color: ink.secondary }}>{label}</Text></View>)}</View>
        {dirty ? <Text style={{ color: ink.accent }}>{text('you_changed_the_source_details_update_the_preview_before_importing')}</Text> : null}
        {preview.issues.map(issue => <Text key={issue} style={{ color: ink.accent }}>{issue}</Text>)}
        <Text style={{ color: ink.secondary }}>{text('confirmed_unpaid_stays_still_occupy_their_nights_existing_channel_bookings_are_checked')}</Text>
        {draft.blocks.length ? <View style={{ gap: 4 }}>{heading(text('manual_blocked_dates_to_move'))}{draft.blocks.map((block, index) => <Text key={index} style={{ color: ink.secondary }}>{text('value_1_value_2_value_3_first_available', targetName(block.product_id), block.from, block.to)}{block.note ? ` · ${block.note}` : ''}</Text>)}</View> : null}
        {preview.rows.map(row => <View key={row.row_number} style={{ gap: 4, padding: 12, borderRadius: 12, backgroundColor: ink.card }}>
          <Text style={{ color: ink.text, fontWeight: '500' }}>{row.stay?.guest_name || row.source.guest_name || text('row_value_1', row.row_number)}</Text>
          <Text style={{ color: ink.secondary }}>{row.source_listing} → {targetName(row.product_id)} · {row.source_id || text('missing_reservation_id')}</Text>
          {row.stay ? <Text style={{ color: ink.secondary }}>{row.stay.check_in_date} → {row.stay.check_out_date} · {row.stay.currency} {formatMinorAmount(row.stay.total_minor, row.stay.currency)} · {row.stay.payment_status}</Text> : null}
          <Text style={{ color: row.state === 'needs_attention' ? ink.accent : ink.secondary }}>{text({ ready: 'ready', existing: 'already_here', skipped: 'skipped', needs_attention: 'needs_attention' }[row.state])}</Text>
          {row.skip_reason ? <Text style={{ color: ink.secondary }}>{row.skip_reason}</Text> : null}
          {row.issues.map(issue => <Text key={issue} style={{ color: ink.accent }}>• {issue}</Text>)}
          {row.existing_booking_id ? button(text('view_existing_stay'), () => void host.openRoute({ to: `${control.bookings_to}/${row.existing_booking_id}`, presentation: 'page' })) : null}
          {row.state === 'needs_attention' && row.source_id ? <View style={{ gap: 8 }}>{heading(text('correct_this_reservation_s_source_details'))}<Text style={{ color: ink.secondary }}>{text('enter_only_values_you_can_confirm_from_the_original_record_property_and')}</Text>
            {CORRECTION_FIELDS.map(key => field(MIGRATION_FIELD_LABELS[key], key === 'payment_method'
              ? pick(MIGRATION_FIELD_LABELS[key], draft.overrides?.[row.source_id]?.[key] || 'source', [{ label: text('use_the_export_value'), value: 'source' }, { label: text('cash'), value: 'cash' }, { label: text('bank_transfer'), value: 'bank_transfer' }, { label: text('card_received_elsewhere'), value: 'card_external' }, { label: text('other'), value: 'other' }], value => override(row.source_id, key, value === 'source' ? '' : value))
              : input_(MIGRATION_FIELD_LABELS[key], draft.overrides?.[row.source_id]?.[key] ?? '', value => override(row.source_id, key, value), row.source[key] || undefined)))}</View> : null}
        </View>)}
      </> : <Text style={{ color: ink.secondary }}>{text('upload_an_export_and_match_its_columns_and_homes_to_build_your')}</Text>}
      {receipt ? <View style={{ gap: 8 }}>{heading(text('import_results'))}<Text style={{ color: ink.secondary }}>{text('value_1_imported_value_2_already_here_value_3_remaining_value_4', receipt.imported, receipt.existing, receipt.remaining, receipt.failed)}</Text>
        {receipt.outcomes.map(outcome => <View key={outcome.source_id} style={{ padding: 12, borderRadius: 12, backgroundColor: ink.card, gap: 4 }}>
          <Text style={{ color: outcome.state === 'failed' ? ink.accent : ink.text, fontWeight: '500' }}>{outcome.source_id} · {outcome.state === 'failed' && outcome.committed ? text('saved_needs_attention') : text({ imported: 'imported', existing: 'already_here', skipped: 'skipped', failed: 'not_saved', pending: 'waiting_to_import' }[outcome.state])}</Text>
          {outcome.detail ? <Text style={{ color: ink.secondary }}>{outcome.detail}</Text> : null}{outcome.booking_id ? stayLink(outcome.booking_id) : null}</View>)}
        {receipt.blocks.map(block => <Text key={`${block.product_id}:${block.from}`} style={{ color: block.state === 'failed' ? ink.accent : ink.secondary }}>{block.from}–{block.to} · {block.state === 'saved' ? text('closed_dates_saved') : block.state === 'pending' ? text('waiting_to_save') : block.committed ? text('saved_needs_attention') : text('not_saved')}{block.detail ? `: ${block.detail}` : ''}</Text>)}</View> : null}
    </View> : null}
    {step === 'verify' ? <View style={{ gap: 12 }}>
      {!receipt ? <Text style={{ color: ink.accent }}>{text('import_your_reviewed_stays_before_checking_the_handover_upload_the_same_export')}</Text>
        : dirty ? <Text style={{ color: ink.accent }}>{text('your_source_details_changed_return_to_review_your_move_and_update_the')}</Text>
          : !importComplete ? <Text style={{ color: ink.accent }}>{text('some_records_are_unfinished_or_still_need_delivery_return_to_review_your')}</Text> : <>
            <Text style={{ color: ink.text }}>{text('value_1_stays_imported_value_2_already_here_value_3_remaining_value_4', receipt.imported, receipt.existing, receipt.remaining, receipt.failed)}</Text>
            {!verification ? <View style={{ gap: 4 }}>{heading(text('calendar_checks_are_still_required'))}<Text style={{ color: ink.secondary }}>{text('saved_stays_and_closures_must_be_checked_against_connected_calendars_before_you')}</Text></View> : <>
              {heading(verification.state === 'verified' ? text('occupied_dates_are_protected') : text('the_handover_needs_attention'))}
              <Text style={{ color: ink.secondary }}>{verification.state === 'verified' ? text('blawby_read_the_imported_stays_and_checked_the_covered_dates_on_connected') : text('keep_affected_listings_paused_while_you_resolve_the_items_below')}</Text>
              {verification.issues.map(issue => <Text key={issue} style={{ color: ink.accent }}>• {issue}</Text>)}
              {verification.homes.map(home => <View key={home.product_id} style={{ gap: 4, padding: 12, borderRadius: 12, backgroundColor: ink.card }}>
                <Text style={{ color: ink.text, fontWeight: '500' }}>{home.name}</Text>
                <Text style={{ color: ink.secondary }}>{text('value_1_dates_checked_value_2_dates_not_verified', home.checked_dates.length, home.unverified_dates.length)}</Text>
                {home.detail ? <Text style={{ color: ink.secondary }}>{home.detail}</Text> : null}
                {home.unverified_dates.length ? <Text style={{ color: ink.secondary }}>{text('dates_still_needing_verification')}: {home.unverified_dates.join(', ')}</Text> : null}
                {home.mismatches.map(mismatch => <Text key={mismatch} style={{ color: ink.accent }}>• {mismatch}</Text>)}</View>)}
              {verification.state === 'verified' ? <>
                <Text style={{ color: ink.secondary }}>{text('review_your_arrival_instructions_and_any_overlapping_reservations_when_you_are_ready')}</Text>
                {button(text('open_airbnb_listings'), () => void host.openRoute({ to: 'https://www.airbnb.com/hosting/listings', presentation: 'external' }))}
                {check(text('i_ve_reviewed_the_handover_and_reopened_the_listings_i_want_to'), unpaused, setUnpaused)}
                {unpaused ? <View style={{ gap: 4 }}>{heading(text('checks_complete_for_these_homes_and_records'))}<Text style={{ color: ink.secondary }}>{text('blawby_now_holds_these_stays_and_blocked_dates_keep_the_source_export')}</Text></View> : null}</> : null}</>}</>}
    </View> : null}
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
    <View style={{ flexDirection: 'row', gap: 12 }}>
      {step !== 'upload' ? button(text('back'), () => setStep(STEPS[STEPS.indexOf(step) - 1]!)) : null}
      {button(nextLabel, () => void advance(), true, disabled)}
    </View>
    {context?.recent_import ? <View style={{ gap: 4 }}>{heading(text('previous_import'))}<Text style={{ color: ink.secondary }}>{text('value_1_imported_value_2_already_here_value_3_need_attention', context.recent_import.receipt.imported, context.recent_import.receipt.existing, context.recent_import.receipt.failed)}</Text>
      <Text style={{ color: ink.secondary }}>{text('upload_the_same_export_to_resume_existing_stays_are_checked_before_anything')}</Text></View> : null}
  </View>
}
