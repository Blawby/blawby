import React, { useState } from 'react'
import { ActivityIndicator, Image, Pressable, Switch, Text, TextInput, View } from 'react-native'
import { Picker } from '@react-native-picker/picker'
import { memberSchedulingResponseSchema, type MemberSchedulingSettings, type WorkingHours } from '../../../../shared/member-scheduling'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { localDateTimeToInstant, localPartsAt } from '../../../../utils/timezone'
import type { DashboardHost } from '../host'
import { message, type CatalogInk } from './ink'
import { LibraryButton } from './MediaLibrary'

type Control = NonNullable<CatalogScreenDocument['schedule_control']>
type Context = NonNullable<CatalogScreenDocument['availability_context']>
interface Props { doc: CatalogScreenDocument; control: Control; context: Context; host: DashboardHost; ink: CatalogInk; route?: string; saved(): Promise<void>; close(): void }

/** A member's schedule written through its own scheduling endpoint, one concern at a time, as the server's document names it. */
export function Schedule(props: Props) {
  const { control, context, host, ink, saved } = props
  const record = context.scheduling
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const label = (key: string) => control.labels[key] ?? ''
  async function write(path: string, method: 'PUT' | 'POST', body: Record<string, unknown>) {
    if (busy) return
    setBusy(true)
    setFailure('')
    try {
      memberSchedulingResponseSchema.parse(await host.request(path, method, body))
      await saved()
    } catch (cause) { setFailure(message(cause)); throw cause } finally { setBusy(false) }
  }
  const put = (body: Record<string, unknown>) => write(control.scheduling_path, 'PUT', { updated_at: record?.updated_at ?? null, ...body })
  const field = { color: ink.text, borderColor: ink.border, borderWidth: 1, borderRadius: 8, padding: 12 }
  const save = (text: string, onPress: () => void, enabled = true) => <Pressable testID="catalog-save" accessibilityRole="button" aria-disabled={!enabled || busy}
    disabled={!enabled || busy} onPress={onPress} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.text, opacity: enabled ? 1 : 0.4, alignSelf: 'flex-start' }}>
    {busy ? <ActivityIndicator /> : <Text style={{ color: ink.background }}>{text}</Text>}</Pressable>
  const body = control.kind === 'timezone' ? <Timezone {...props} record={record} save={save} put={put} field={field} />
    : control.kind === 'weekly' ? (record?.timezone ? <Weekly {...props} record={record} save={save} put={put} field={field} /> : <Text style={{ color: ink.secondary }}>{label('not_set')}</Text>)
    : control.kind === 'time_off' ? <TimeOff {...props} record={record} put={put} field={field} busy={busy} setFailure={setFailure} />
    : control.kind === 'name' || control.kind === 'bio' ? <Text_ {...props} record={record} save={save} put={put} field={field} />
    : control.kind === 'photo' ? <Photo {...props} record={record} save={save} put={put} field={field} />
    : control.kind === 'published' ? <Published {...props} record={record} save={save} put={put} field={field} />
    : control.kind === 'google_calendar' ? <GoogleCalendar {...props} record={record} write={write} busy={busy} setFailure={setFailure} />
    : null
  return <View style={{ gap: doc_gap(props) }}>
    {control.lead ? <Text style={{ color: ink.secondary }}>{control.lead}</Text> : null}
    {body}
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
  </View>
}
const doc_gap = (props: Props) => props.doc.presentation.gap
type Base = Props & { record: MemberSchedulingSettings | null }
type Part = Base & { save(text: string, onPress: () => void, enabled?: boolean): React.ReactElement; put(body: Record<string, unknown>): Promise<void>; field: object }
const run = (work: Promise<void>) => { work.catch(() => undefined) }

function Timezone({ control, record, ink, save, put }: Part) {
  const [value, setValue] = useState(record?.timezone ?? '')
  return <View style={{ gap: 12 }}>
    <Picker accessibilityLabel={control.labels.input} selectedValue={value} style={{ color: ink.text }} onValueChange={next => setValue(String(next))}>
      {!value && <Picker.Item label={control.labels.input ?? ''} value="" />}
      {control.options?.map(option => <Picker.Item key={option.value} label={option.label} value={option.value} />)}
    </Picker>
    {save(control.save_label, () => run(put({ timezone: value, ...(record?.timezone ? {} : { weekly: [], time_off: [] }) })), Boolean(value) && value !== record?.timezone)}
  </View>
}

function Weekly({ control, record, ink, save, put, field }: Part & { record: MemberSchedulingSettings }) {
  const weekday = control.weekday!
  const [slots, setSlots] = useState<WorkingHours[]>(() => (record.weekly ?? []).filter(slot => slot.weekday === weekday).map(slot => ({ ...slot })))
  const changed = JSON.stringify(slots) !== JSON.stringify((record.weekly ?? []).filter(slot => slot.weekday === weekday))
  const add = () => setSlots(current => [...current, { weekday, start: control.default_start ?? '09:00', end: control.default_end ?? '17:00' }])
  return <View style={{ gap: 12 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
      <Text style={{ flex: 1, color: ink.text }}>{control.labels.available}</Text>
      <Switch accessibilityLabel={control.labels.available} value={slots.length > 0} onValueChange={on => on ? add() : setSlots([])} />
    </View>
    {slots.map((slot, index) => <View key={index} style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 12 }}>
      {(['start', 'end'] as const).map(edge => <View key={edge} style={{ flex: 1, gap: 4 }}>
        <Text style={{ color: ink.text }}>{control.labels[edge]}</Text>
        <TextInput accessibilityLabel={control.labels[edge]} value={slot[edge]} placeholder="HH:MM" onChangeText={text => setSlots(current => current.map((item, at) => at === index ? { ...item, [edge]: text } : item))} style={field} />
      </View>)}
      <Pressable accessibilityRole="button" accessibilityLabel={control.labels.remove} onPress={() => setSlots(current => current.filter((_, at) => at !== index))} style={{ padding: 12 }}>
        <Text style={{ color: ink.accent }}>{control.labels.remove}</Text></Pressable>
    </View>)}
    {slots.length ? <Pressable accessibilityRole="button" onPress={add}><Text style={{ color: ink.text, textDecorationLine: 'underline' }}>{control.labels.add}</Text></Pressable> : null}
    {save(control.save_label, () => run(put({ weekly: [...(record.weekly ?? []).filter(slot => slot.weekday !== weekday), ...slots] })), changed)}
  </View>
}

function Text_({ control, record, ink, save, put, field }: Part) {
  const key = control.kind === 'name' ? 'public_name' : 'public_bio'
  const [value, setValue] = useState(record?.[key] ?? '')
  const limit = control.max_length ?? 2000
  return <View style={{ gap: 8 }}>
    <Text style={{ color: ink.secondary }}>{`${limit - value.length}/${limit} ${control.labels.available}`}</Text>
    <TextInput accessibilityLabel={control.labels.input} multiline={control.kind === 'bio'} maxLength={limit} value={value} onChangeText={setValue} style={field} />
    {save(control.save_label, () => run(put({ [key]: (control.kind === 'name' ? value.trim() : value) || null })), value !== (record?.[key] ?? ''))}
  </View>
}

function Photo({ control, record, host, ink, doc, save, put }: Part) {
  const account = host.account?.image() ?? null
  const [photo, setPhoto] = useState(record?.public_photo_url ?? null)
  const size = doc.image_size ?? 64
  return <View style={{ gap: 12 }}>
    {photo ? <Image accessibilityLabel={control.labels.change} source={{ uri: photo }} style={{ width: size, height: size, borderRadius: size / 2 }} /> : null}
    <View style={{ flexDirection: 'row', gap: 12 }}>
      {control.account_photo ? <Pressable accessibilityRole="button" disabled={!account} onPress={() => setPhoto(account)} style={{ padding: 12, opacity: account ? 1 : 0.4 }}><Text style={{ color: ink.text }}>{control.labels.use_account}</Text></Pressable> : null}
      {control.media_upload_path ? <LibraryButton host={host} uploadPath={control.media_upload_path} accept="image" disabled={false} ink={ink} pick={choice => setPhoto(choice.url)} /> : null}
      {photo ? <Pressable accessibilityRole="button" onPress={() => setPhoto(null)} style={{ padding: 12 }}><Text style={{ color: ink.accent }}>{control.labels.remove}</Text></Pressable> : null}
    </View>
    {save(control.save_label, () => run(put({ public_photo_url: photo })), photo !== (record?.public_photo_url ?? null))}
  </View>
}

function Published({ control, record, ink, save, put }: Part) {
  const [on, setOn] = useState(Boolean(record?.public_approved))
  return <View style={{ gap: 12 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
      <Text style={{ flex: 1, color: ink.text }}>{control.labels.input}</Text>
      <Switch accessibilityLabel={control.labels.input} value={on} onValueChange={setOn} />
    </View>
    {save(control.save_label, () => run(put({ public_approved: on })), on !== Boolean(record?.public_approved))}
  </View>
}

function TimeOff({ control, record, ink, put, field, busy, setFailure }: Base & { put(body: Record<string, unknown>): Promise<void>; field: object; busy: boolean; setFailure(value: string): void }) {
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
  const list = record.time_off
  function open(index: number | null) {
    if (busy) return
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
    <Pressable accessibilityRole="button" onPress={() => open(null)} style={{ alignSelf: 'flex-start', padding: 12 }}><Text style={{ color: ink.text, textDecorationLine: 'underline' }}>{control.labels.add}</Text></Pressable>
    {editing !== undefined && <View accessibilityLabel={control.labels.add} role="group" style={{ gap: 12, padding: 16, borderWidth: 1, borderColor: ink.border, borderRadius: 12 }}>
      {([['start', start, setStart], ['end', end, setEnd]] as const).map(([edge, value, set]) => <View key={edge} style={{ gap: 4 }}>
        <Text style={{ color: ink.text }}>{control.labels[edge]}</Text>
        <TextInput accessibilityLabel={control.labels[edge]} value={value} placeholder="YYYY-MM-DDTHH:MM" onChangeText={set} style={field} />
      </View>)}
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <Pressable accessibilityRole="button" disabled={busy} onPress={() => setEditing(undefined)} style={{ padding: 12 }}><Text style={{ color: ink.text }}>{control.cancel_label}</Text></Pressable>
        {editing !== null ? <Pressable accessibilityRole="button" disabled={busy} onPress={() => commit(list.filter((_, at) => at !== editing))} style={{ padding: 12 }}>
          <Text style={{ color: ink.accent }}>{control.labels.remove}</Text></Pressable> : null}
        <Pressable testID="catalog-save" accessibilityRole="button" disabled={busy || !start || !end} onPress={() => {
          try {
            const interval = { start: instant(start), end: instant(end) }
            commit(editing === null ? [...list, interval] : list.map((item, at) => at === editing ? interval : item))
          } catch (cause) { setFailure(message(cause)) }
        }} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.text, opacity: start && end ? 1 : 0.4 }}><Text style={{ color: ink.background }}>{control.save_label}</Text></Pressable>
      </View>
    </View>}
  </View>
}

function GoogleCalendar({ control, context, record, host, ink, route, write, busy, setFailure }: Base & { write(path: string, method: 'PUT' | 'POST', body: Record<string, unknown>): Promise<void>; busy: boolean; setFailure(value: string): void }) {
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
    try { await host.account!.connectCalendar(linked) } catch (cause) { setFailure(message(cause)); setLinking(false) }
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
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: ink.text }}>{control.labels.enabled}</Text>
          <Text style={{ color: ink.secondary }}>{control.labels.enabled_detail}</Text>
        </View>
        <Switch accessibilityLabel={control.labels.enabled} disabled={!entitled && !enabled} value={enabled} onValueChange={setEnabled} />
      </View>
      <Pressable accessibilityRole="button" disabled={busy || linking} onPress={() => void connect()} style={{ alignSelf: 'flex-start', padding: 12, borderWidth: 1, borderColor: ink.border, borderRadius: 8 }}>
        <Text style={{ color: ink.text }}>{control.labels.reconnect}</Text></Pressable>
      {(entitled || Boolean(record?.calendar_ids.length)) && <Pressable testID="catalog-save" accessibilityRole="button" disabled={busy || enabled === Boolean(record?.calendar_ids.length) && !callbackAccount}
        onPress={() => void commit().catch(() => undefined)} style={{ alignSelf: 'flex-start', padding: 12, borderRadius: 8, backgroundColor: ink.text }}>
        {busy ? <ActivityIndicator /> : <Text style={{ color: ink.background }}>{control.save_label}</Text>}</Pressable>}
    </> : <>
      {!record?.timezone ? <Text style={{ color: ink.secondary }}>{control.labels.timezone_required}</Text> : null}
      <Pressable accessibilityRole="button" disabled={!record?.timezone || busy || linking} onPress={() => void connect()} style={{ padding: 14, borderRadius: 8, backgroundColor: ink.text, opacity: record?.timezone ? 1 : 0.4 }}>
        {busy || linking ? <ActivityIndicator /> : <Text style={{ color: ink.background, textAlign: 'center' }}>{control.labels.connect}</Text>}</Pressable>
    </>}
    {callbackAccount ? <Pressable accessibilityRole="button" onPress={() => void commit().catch(() => undefined)}><Text style={{ color: ink.secondary }}>{control.labels.retry}</Text></Pressable> : null}
  </View>
}
