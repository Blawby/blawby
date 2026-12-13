import React, { useState } from 'react'
import { ActivityIndicator, Image, Pressable, Text, View } from 'react-native'
import { memberSchedulingResponseSchema, type MemberSchedulingSettings, type WorkingHours } from '../../../../shared/member-scheduling'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { localDateTimeToInstant, localPartsAt } from '../../../../utils/timezone'
import type { DashboardHost } from '../host'
import { message, useUnreachable, type CatalogInk } from './ink'
import { LibraryButton } from './MediaLibrary'
import { IconButton, OutlineButton, SelectField, TextField, ToggleRow } from '../FormControls'
import { DateTimeField } from '../DateTimeField'
import { Plus, Trash2 } from '../Glyphs'
import { SaveBar, SurfaceInset, TextStep } from '../SaveBar'
import { Button } from '../agreement/ui'

type Control = NonNullable<CatalogScreenDocument['schedule_control']>
type Context = NonNullable<CatalogScreenDocument['availability_context']>
interface Props { doc: CatalogScreenDocument; control: Control; context: Context; host: DashboardHost; ink: CatalogInk; route?: string; saved(): Promise<void>; close(): void; readSchedule(record: Context['scheduling']): void }
type SchedulePatch = Partial<Pick<MemberSchedulingSettings, 'timezone' | 'weekly' | 'time_off' | 'public_name' | 'public_bio' | 'public_photo_url'>> & { public_approved?: boolean }
type Attempt = SchedulePatch & { updated_at: string | null }
type Recovery = { attempt: Attempt } | { conflict: true }

/** A member's schedule written through its own scheduling endpoint, one concern at a time, as the server's document names it. */
export function Schedule(props: Props) {
  const unreachable = useUnreachable()
  const { control, context, host, ink, saved, readSchedule } = props
  const [baseline, setBaseline] = useState<Context['scheduling']>()
  const record = baseline === undefined ? context.scheduling : baseline
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [recovery, setRecovery] = useState<Recovery>()
  const label = (key: string) => control.labels[key] ?? ''
  const begin = () => {
    setBaseline(record)
    if (recovery && 'attempt' in recovery) { setRecovery(undefined); setFailure('') }
  }
  async function act(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setFailure('')
    try { await action() } catch (cause) { setFailure(message(cause, unreachable)); throw cause } finally { setBusy(false) }
  }
  function received(schedule: Context['scheduling']) {
    readSchedule(schedule)
    setBaseline(undefined)
    setRecovery(undefined)
  }
  async function submit(attempt: Attempt) {
    let schedule: Context['scheduling']
    try {
      schedule = memberSchedulingResponseSchema.parse(await host.request(control.scheduling_path, 'PUT', attempt)).scheduling
    } catch (cause) {
      const status = cause instanceof Error && 'statusCode' in cause ? cause.statusCode : undefined
      if (status === 409) setRecovery({ conflict: true })
      else if (typeof status !== 'number' || status >= 500) setRecovery({ attempt })
      throw cause
    }
    received(schedule)
    await saved()
  }
  const read = async () => memberSchedulingResponseSchema.parse(await host.request(`${control.scheduling_path}?view=settings`)).scheduling
  const put = (patch: SchedulePatch) => act(() => submit({ updated_at: record?.updated_at ?? null, ...patch }))
  const retry = (attempt: Attempt) => act(async () => {
    const { updated_at, public_approved, ...patch } = attempt
    const schedule = await read()
    if ((schedule?.updated_at ?? null) === updated_at) { await submit(attempt); return }
    if (schedule && (public_approved === undefined || Boolean(schedule.public_approved) === public_approved)
      && Object.entries(patch).every(([key, value]) => JSON.stringify(schedule[key as keyof typeof patch]) === JSON.stringify(value))) {
      received(schedule)
      await saved()
      return
    }
    setRecovery({ conflict: true })
    setFailure(label('changed'))
  })
  const write = (path: string, method: 'POST', body: Record<string, unknown>) => act(async () => {
    memberSchedulingResponseSchema.parse(await host.request(path, method, body))
    await saved()
  })
  // Each concern saves from the form's commit bar: Cancel at its start, Save filled at its end.
  const save = (text: string, onPress: () => void, enabled = true) => <SaveBar ink={ink} sticky
    save={<Button testID="catalog-save" ink={ink} primary commit disabled={!enabled || Boolean(recovery)} busy={busy} label={text} onPress={onPress} />}>
    <TextStep ink={ink} disabled={busy} label={control.cancel_label} onPress={props.close} /></SaveBar>
  const editor = { ...props, record, save, put, begin }
  const body = control.kind === 'timezone' ? <Timezone {...editor} />
    : control.kind === 'weekly' ? (record?.timezone ? <Weekly {...editor} record={record} /> : <Text style={{ color: ink.secondary }}>{label('not_set')}</Text>)
    : control.kind === 'time_off' ? <TimeOff {...editor} busy={busy} recovering={Boolean(recovery)} setFailure={setFailure} discard={() => { setBaseline(undefined); setRecovery(undefined); setFailure('') }} />
    : control.kind === 'name' || control.kind === 'bio' ? <Text_ {...editor} />
    : control.kind === 'photo' ? <Photo {...editor} />
    : control.kind === 'published' ? <Published {...editor} />
    : control.kind === 'google_calendar' ? <GoogleCalendar {...props} record={record} write={write} busy={busy} setFailure={setFailure} />
    : null
  return <View style={{ gap: doc_gap(props) }}>
    {control.lead ? <Text style={{ color: ink.secondary }}>{control.lead}</Text> : null}
    <React.Fragment key={control.kind === 'google_calendar' ? control.kind : record?.updated_at ?? 'unset'}>{body}</React.Fragment>
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
    {recovery && ('conflict' in recovery
      ? <OutlineButton ink={ink} disabled={busy} label={label('use_saved')} onPress={() => run(act(async () => received(await read())))} />
      : <OutlineButton ink={ink} disabled={busy} label={label('retry')} onPress={() => run(retry(recovery.attempt))} />)}
  </View>
}
const doc_gap = (props: Props) => props.doc.presentation.gap
type Base = Props & { record: MemberSchedulingSettings | null }
type Part = Base & { save(text: string, onPress: () => void, enabled?: boolean): React.ReactElement; put(body: SchedulePatch): Promise<void>; begin(): void }
const run = (work: Promise<void>) => { work.catch(() => undefined) }

function Timezone({ control, record, ink, save, put, begin }: Part) {
  const [value, setValue] = useState(record?.timezone ?? '')
  return <View style={{ gap: 12 }}>
    <SelectField label={control.labels.input!} value={value} choices={control.options ?? []} placeholder={control.labels.input} searchLabel={control.labels.search} setValue={value => { begin(); setValue(value) }} ink={ink} />
    {save(control.save_label, () => run(put({ timezone: value, ...(record?.timezone ? {} : { weekly: [], time_off: [] }) })), Boolean(value) && value !== record?.timezone)}
  </View>
}

function Weekly({ control, record, ink, save, put, begin }: Part & { record: MemberSchedulingSettings }) {
  const weekday = control.weekday!
  const [slots, setSlots] = useState<WorkingHours[]>(() => (record.weekly ?? []).filter(slot => slot.weekday === weekday).map(slot => ({ ...slot })))
  const changed = JSON.stringify(slots) !== JSON.stringify((record.weekly ?? []).filter(slot => slot.weekday === weekday))
  const change = (update: React.SetStateAction<WorkingHours[]>) => { begin(); setSlots(update) }
  const add = () => change(current => [...current, { weekday, start: control.default_start ?? '09:00', end: control.default_end ?? '17:00' }])
  return <View style={{ gap: 12 }}>
    <ToggleRow label={control.labels.available} value={slots.length > 0} setValue={on => on ? add() : change([])} last ink={ink} />
    {slots.map((slot, index) => <View key={index} style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 12 }}>
      {(['start', 'end'] as const).map(edge => <View key={edge} style={{ flex: 1, gap: 4 }}>
        <Text style={{ color: ink.text }}>{control.labels[edge]}</Text>
        <DateTimeField kind="time" label={control.labels[edge]!} value={slot[edge]} setValue={text => change(current => current.map((item, at) => at === index ? { ...item, [edge]: text } : item))} ink={ink} />
      </View>)}
      <IconButton icon={Trash2} label={control.labels.remove!} onPress={() => change(current => current.filter((_, at) => at !== index))} ink={ink} />
    </View>)}
    {slots.length ? <OutlineButton icon={Plus} label={control.labels.add!} onPress={add} ink={ink} /> : null}
    {save(control.save_label, () => run(put({ weekly: [...(record.weekly ?? []).filter(slot => slot.weekday !== weekday), ...slots] })), changed)}
  </View>
}

function Text_({ control, record, ink, save, put, begin }: Part) {
  const key = control.kind === 'name' ? 'public_name' : 'public_bio'
  const [value, setValue] = useState(record?.[key] ?? '')
  const limit = control.max_length ?? 2000
  return <View style={{ gap: 8 }}>
    <Text style={{ color: ink.secondary }}>{`${limit - value.length}/${limit} ${control.labels.available}`}</Text>
    <TextField accessibilityLabel={control.labels.input} multiline={control.kind === 'bio'} maxLength={limit} value={value} onChangeText={value => { begin(); setValue(value) }} ink={ink} />
    {save(control.save_label, () => run(put({ [key]: (control.kind === 'name' ? value.trim() : value) || null })), value !== (record?.[key] ?? ''))}
  </View>
}

function Photo({ control, record, host, ink, doc, save, put, begin }: Part) {
  const account = host.account?.image() ?? null
  const [photo, setPhoto] = useState(record?.public_photo_url ?? null)
  const change = (value: string | null) => { begin(); setPhoto(value) }
  const size = doc.image_size ?? 64
  return <View style={{ gap: 12 }}>
    {photo ? <Image accessibilityLabel={control.labels.change} source={{ uri: photo }} style={{ width: size, height: size, borderRadius: size / 2 }} /> : null}
    <View style={{ flexDirection: 'row', gap: 12 }}>
      {control.account_photo ? <Pressable accessibilityRole="button" disabled={!account} onPress={() => change(account)} style={{ padding: 12 }}><Text style={{ color: !account ? ink.disabled : ink.text }}>{control.labels.use_account}</Text></Pressable> : null}
      {control.media_upload ? <LibraryButton host={host} uploadPath={control.media_upload.path} accept="image" disabled={false} ink={ink} pick={choice => change(choice.public_url)}
        upload={{ maxBytes: control.media_upload.max_bytes, label: control.labels.add!, unavailable: control.labels.unavailable!, failed: control.labels.failed!, notReady: control.labels.not_ready! }} /> : null}
      {photo ? <Pressable accessibilityRole="button" onPress={() => change(null)} style={{ padding: 12 }}><Text style={{ color: ink.accent }}>{control.labels.remove}</Text></Pressable> : null}
    </View>
    {save(control.save_label, () => run(put({ public_photo_url: photo })), photo !== (record?.public_photo_url ?? null))}
  </View>
}

function Published({ control, record, ink, save, put, begin }: Part) {
  const [on, setOn] = useState(Boolean(record?.public_approved))
  return <View style={{ gap: 12 }}>
    <ToggleRow label={control.labels.input} value={on} setValue={value => { begin(); setOn(value) }} last ink={ink} />
    {save(control.save_label, () => run(put({ public_approved: on })), on !== Boolean(record?.public_approved))}
  </View>
}

function TimeOff({ control, record, ink, put, begin, busy, recovering, setFailure, discard }: Part & { busy: boolean; recovering: boolean; setFailure(value: string): void; discard(): void }) {
  const unreachable = useUnreachable()
  const zone = record?.timezone
  const [editing, setEditing] = useState<number | null | undefined>()
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const local = (value: string) => {
    const p = localPartsAt(new Date(value), zone!)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`
  }
  const show = (value: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: zone! }).format(new Date(value))
  const instant = (value: string) => { const [date, time] = value.split('T'); return localDateTimeToInstant(date!, time!, zone!, 'reject').toISOString() }
  if (!zone || !record?.time_off) return <Text style={{ color: ink.secondary }}>{control.labels.not_set}</Text>
  // The server names today wherever the schedule has a zone; time off's calendar opens on it.
  const today = control.today
  if (!today) throw new Error('Time off names its today')
  const list = record.time_off
  function open(index: number | null) {
    if (busy || recovering) return
    begin()
    const interval = index === null ? undefined : list[index]
    setStart(interval ? local(interval.start) : control.default_start ? local(control.default_start) : '')
    setEnd(interval ? local(interval.end) : control.default_end ? local(control.default_end) : '')
    setFailure('')
    setEditing(index)
  }
  function commit(next: { start: string; end: string }[]) { put({ time_off: next }).then(() => setEditing(undefined), () => undefined) }
  return <View style={{ gap: 12 }}>
    {list.map((interval, index) => <Pressable key={index} accessibilityRole="button" onPress={() => open(index)} style={{ paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: ink.border }}>
      <Text style={{ color: ink.text }}>{show(interval.start)} – {show(interval.end)}</Text></Pressable>)}
    <OutlineButton icon={Plus} label={control.labels.add!} onPress={() => open(null)} ink={ink} />
    {editing !== undefined && <View accessibilityLabel={control.labels.add} role="group" style={{ gap: 12, padding: 16, borderWidth: 1, borderColor: ink.border, borderRadius: 12 }}>
      {([['start', start, setStart], ['end', end, setEnd]] as const).map(([edge, value, set]) => <View key={edge} style={{ gap: 4 }}>
        <Text style={{ color: ink.text }}>{control.labels[edge]}</Text>
        <DateTimeField kind="datetime" today={today} label={control.labels[edge]!} value={value} setValue={value => { begin(); set(value) }} dateFrom={edge === 'end' ? start.slice(0, 10) : undefined} ink={ink} />
      </View>)}
      <SurfaceInset.Provider value={0}><SaveBar ink={ink} save={<Button testID="catalog-save" ink={ink} primary commit disabled={!start || !end || recovering} busy={busy} label={control.save_label} onPress={() => {
        try {
          const interval = { start: instant(start), end: instant(end) }
          commit(editing === null ? [...list, interval] : list.map((item, at) => at === editing ? interval : item))
        } catch (cause) { setFailure(message(cause, unreachable)) }
      }} />}>
        <TextStep ink={ink} disabled={busy} label={control.cancel_label} onPress={() => { setEditing(undefined); discard() }} />
        {editing !== null ? <TextStep ink={ink} disabled={busy || recovering} label={control.labels.remove!} onPress={() => commit(list.filter((_, at) => at !== editing))} /> : null}
      </SaveBar></SurfaceInset.Provider>
    </View>}
  </View>
}

function GoogleCalendar({ control, context, record, host, ink, route, close, write, busy, setFailure }: Base & { write(path: string, method: 'POST', body: Record<string, unknown>): Promise<void>; busy: boolean; setFailure(value: string): void }) {
  const unreachable = useUnreachable()
  const query = new URLSearchParams((route ?? '').split('?')[1] ?? '')
  const callbackAccount = query.get('account_id') ?? undefined
  const [enabled, setEnabled] = useState(Boolean(record?.calendar_ids.length) || Boolean(callbackAccount && !record?.calendar_account_id))
  const linked = record?.calendar_account_id ?? undefined
  const entitled = context.calendar_sync
  const [linking, setLinking] = useState(false)
  const path = control.calendar_path!
  const connect = async () => {
    if (!record?.timezone) { setFailure(control.labels.timezone_required ?? ''); return }
    setLinking(true)
    try { await host.account!.connectCalendar(linked) } catch (cause) { setFailure(message(cause, unreachable)); setLinking(false) }
  }
  const clear = () => host.openRoute({ to: (route ?? '').split('?')[0]! + (query.get('calendar_return') ? `?calendar_return=${encodeURIComponent(query.get('calendar_return')!)}` : ''), presentation: 'page', replace: true })
  const commit = async () => {
    if (callbackAccount && linked) {
      if (callbackAccount !== linked) { setFailure(control.labels.different_account ?? ''); return }
      if (enabled === Boolean(record?.calendar_ids.length)) { await clear(); return }
    }
    await write(path, 'POST', { enabled: enabled || Boolean(callbackAccount), account_id: callbackAccount ?? linked })
    if (callbackAccount) await clear()
  }
  return <View style={{ gap: 16 }}>
    {!entitled && !record?.calendar_ids.length ? <View style={{ gap: 8, padding: 16, borderRadius: 12, backgroundColor: ink.card }}>
      <Text style={{ color: ink.secondary }}>{control.billing_to ? control.labels.locked : control.labels.locked_detail}</Text>
      {control.billing_to ? <Pressable accessibilityRole="button" onPress={() => void host.openRoute({ to: control.billing_to!, presentation: 'page' })}>
        <Text style={{ color: ink.accent, textDecorationLine: 'underline' }}>{control.labels.billing}</Text></Pressable> : null}
    </View> : linked ? <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Text style={{ flex: 1, color: ink.text, fontWeight: '500' }}>{control.labels.provider}</Text>
        <Text style={{ color: ink.rating_accent }}>{control.labels.linked}</Text>
      </View>
      <ToggleRow label={control.labels.enabled} hint={control.labels.enabled_detail} disabled={!entitled && !enabled} value={enabled} setValue={setEnabled} last ink={ink} />
      <Pressable accessibilityRole="button" disabled={busy || linking} onPress={() => void connect()} style={{ alignSelf: 'flex-start', padding: 12, borderWidth: 1, borderColor: ink.border, borderRadius: 8 }}>
        <Text style={{ color: ink.text }}>{control.labels.reconnect}</Text></Pressable>
      {(entitled || Boolean(record?.calendar_ids.length)) && <SaveBar ink={ink} sticky save={<Button testID="catalog-save" ink={ink} primary commit disabled={enabled === Boolean(record?.calendar_ids.length) && !callbackAccount}
        busy={busy} label={control.save_label} onPress={() => void commit().catch(() => undefined)} />}>
        <TextStep ink={ink} disabled={busy} label={control.cancel_label} onPress={close} /></SaveBar>}
    </> : <>
      {!record?.timezone ? <Text style={{ color: ink.secondary }}>{control.labels.timezone_required}</Text> : null}
      <Pressable accessibilityRole="button" disabled={!record?.timezone || busy || linking} onPress={() => void connect()} style={{ padding: 14, borderRadius: 8, backgroundColor: !record?.timezone ? ink.disabled_fill : ink.text }}>
        {busy || linking ? <ActivityIndicator /> : <Text style={{ color: !record?.timezone ? ink.disabled : ink.background, textAlign: 'center' }}>{control.labels.connect}</Text>}</Pressable>
    </>}
    {callbackAccount ? <Pressable accessibilityRole="button" onPress={() => void commit().catch(() => undefined)}><Text style={{ color: ink.secondary }}>{control.labels.retry}</Text></Pressable> : null}
  </View>
}
