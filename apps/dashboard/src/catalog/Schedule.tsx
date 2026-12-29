import React, { useEffect, useState } from 'react'
import { ActivityIndicator, Image, Pressable, View } from 'react-native'
import { Text } from '../Typography'
import { memberSchedulingResponseSchema, type MemberSchedulingSettings, type WorkingHours } from '../../../../shared/member-scheduling'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { dateTimeFormat, localDateTimeToInstant, localPartsAt } from '../../../../utils/timezone'
import type { DashboardHost } from '../host'
import { Said, useMessage, type CatalogInk } from './ink'
import { LibraryButton } from './MediaLibrary'
import { FieldError, IconButton, OutlineButton, SelectField, TextField, ToggleRow } from '../FormControls'
import { DateTimeField } from '../DateTimeField'
import { Plus } from '../Glyphs'
import { Trash2 } from '../ScreenGlyphs'
import { SaveBar, SurfaceInset, TextStep } from '../SaveBar'
import { Button } from '../agreement/ui'

type Control = NonNullable<CatalogScreenDocument['schedule_control']>
type Context = NonNullable<CatalogScreenDocument['availability_context']>
interface Props { doc: CatalogScreenDocument; control: Control; context: Context; host: DashboardHost; ink: CatalogInk; route?: string; saveAndRead(): Promise<boolean>; unread: string; close(): void; readSchedule(record: Context['scheduling']): void }
type SchedulePatch = Partial<Pick<MemberSchedulingSettings, 'timezone' | 'weekly' | 'time_off' | 'public_name' | 'public_bio' | 'public_photo_url'>> & { public_approved?: boolean }

/** A member's schedule written through its own scheduling endpoint, one concern at a time, as the server's document names it. */
function label(control: Props['control'], key: string): string {
  const value = control.labels[key]
  if (!value?.trim()) throw new Error(`The schedule control is missing its ${key} label`)
  return value
}

export function Schedule(props: Props) {
  const { control, context, host, ink, readSchedule } = props
  const say = useMessage(undefined, host)
  const [baseline, setBaseline] = useState<Context['scheduling']>()
  const record = baseline === undefined ? context.scheduling : baseline
  const [busy, setBusy] = useState(false)
  const [failure, setError] = useState('')
  const setFailure = (failure?: { cause: unknown }) => setError(failure ? say(failure.cause) : '')
  const [conflict, setConflict] = useState<{ cause: unknown }>()
  const begin = () => setBaseline(record)
  async function act(action: () => Promise<unknown>) {
    if (busy) return false
    setBusy(true)
    setFailure(undefined)
    try {
      return await action() !== false
    } catch (cause) {
      setFailure({ cause })
      return false
    } finally { setBusy(false) }
  }
  const put = (patch: SchedulePatch) => act(async () => {
    try {
      const { scheduling } = memberSchedulingResponseSchema.parse(await host.request(control.scheduling_path, 'PUT', { updated_at: record?.updated_at ?? null, ...patch }))
      readSchedule(scheduling)
      setBaseline(undefined)
      setConflict(undefined)
      host.changed?.()
    } catch (cause) {
      if (!(cause instanceof Error && 'statusCode' in cause && cause.statusCode === 409) || ('worded' in cause && cause.worded === false)) throw cause
      setConflict({ cause })
      return false
    }
  })
  const loadSaved = () => act(async () => {
    let response: unknown
    try { response = await host.request(control.scheduling_path + '?view=settings') }
    catch (cause) { setFailure({ cause: new Said(say(cause, 'read')) }); return false }
    const { scheduling } = memberSchedulingResponseSchema.parse(response)
    readSchedule(scheduling)
    setBaseline(undefined)
    setConflict(undefined)
  })
  // Each concern saves from the form's commit bar: Cancel at its start, Save filled at its end.
  const save = (text: string, onPress: () => void, enabled = true) => <SaveBar ink={ink} sticky
    save={<Button testID="catalog-save" ink={ink} primary commit disabled={!enabled || Boolean(conflict)} busy={busy} label={text} onPress={onPress} />}>
    <TextStep ink={ink} disabled={busy} label={control.cancel_label} onPress={props.close} /></SaveBar>
  const editor = { ...props, record, save, put, begin }
  const body = control.kind === 'timezone' ? <Timezone {...editor} />
    : control.kind === 'weekly' ? (record?.timezone ? <Weekly {...editor} record={record} /> : <Text style={{ color: ink.secondary }}>{label(control, 'not_set')}</Text>)
    : control.kind === 'time_off' ? <TimeOff {...editor} busy={busy || Boolean(conflict)} setFailure={setFailure} discard={() => { setBaseline(undefined); setFailure(undefined) }} />
    : control.kind === 'name' || control.kind === 'bio' ? <Text_ {...editor} />
    : control.kind === 'profile' ? <Profile {...editor} />
    : control.kind === 'photo' ? <Photo {...editor} />
    : control.kind === 'published' ? <Published {...editor} />
    : control.kind === 'google_calendar' ? <GoogleCalendar {...props} record={record} act={act} busy={busy} setFailure={setFailure} />
    : null
  return <View style={{ gap: doc_gap(props) }}>
    {control.lead ? <Text style={{ color: ink.secondary }}>{control.lead}</Text> : null}
    <React.Fragment key={control.kind === 'google_calendar' ? control.kind : record?.updated_at ?? 'unset'}>{body}</React.Fragment>
    {conflict && <View style={{ gap: 8 }}>
      <Text accessibilityRole="alert" style={{ color: ink.accent }}>{say(conflict.cause)}</Text>
      <OutlineButton label={label(control, 'load_saved')} ink={ink} disabled={busy} onPress={() => void loadSaved()} />
    </View>}
    {failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
  </View>
}
const doc_gap = (props: Props) => props.doc.presentation.gap
type Base = Props & { record: MemberSchedulingSettings | null }
type Part = Base & { save(text: string, onPress: () => void, enabled?: boolean): React.ReactElement; put(body: SchedulePatch): Promise<boolean>; begin(): void }

function Timezone({ control, record, ink, save, put, begin }: Part) {
  const [value, setValue] = useState(record?.timezone ?? '')
  return <View style={{ gap: 12 }}>
    <SelectField label={label(control, 'input')} value={value} choices={control.options ?? []} placeholder={label(control, 'input')} searchLabel={label(control, 'search')} setValue={value => { begin(); setValue(value) }} ink={ink} />
    {save(control.save_label, () => void put({ timezone: value, ...(record?.timezone ? {} : { weekly: [], time_off: [] }) }), Boolean(value) && value !== record?.timezone)}
  </View>
}

function Weekly({ control, record, ink, save, put, begin }: Part & { record: MemberSchedulingSettings }) {
  const weekday = control.weekday!
  const [slots, setSlots] = useState<WorkingHours[]>(() => (record.weekly ?? []).filter(slot => slot.weekday === weekday).map(slot => ({ ...slot })))
  const changed = JSON.stringify(slots) !== JSON.stringify((record.weekly ?? []).filter(slot => slot.weekday === weekday))
  const change = (update: React.SetStateAction<WorkingHours[]>) => { begin(); setSlots(update) }
  const add = () => change(current => [...current, { weekday, start: control.default_start ?? '09:00', end: control.default_end ?? '17:00' }])
  return <View style={{ gap: 12 }}>
    <ToggleRow label={label(control, 'available')} value={slots.length > 0} setValue={on => on ? add() : change([])} last ink={ink} />
    {slots.map((slot, index) => <View key={index} style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 12 }}>
      {(['start', 'end'] as const).map(edge => <View key={edge} style={{ flex: 1, gap: 4 }}>
        <Text style={{ color: ink.text }}>{label(control, edge)}</Text>
        <DateTimeField kind="time" label={label(control, edge)} value={slot[edge]} setValue={text => change(current => current.map((item, at) => at === index ? { ...item, [edge]: text } : item))} ink={ink} />
      </View>)}
      <IconButton icon={Trash2} label={label(control, 'remove')} onPress={() => change(current => current.filter((_, at) => at !== index))} ink={ink} />
    </View>)}
    {slots.length ? <OutlineButton icon={Plus} label={label(control, 'add')} onPress={add} ink={ink} /> : null}
    {save(control.save_label, () => void put({ weekly: [...(record.weekly ?? []).filter(slot => slot.weekday !== weekday), ...slots] }), changed)}
  </View>
}

function Text_({ control, record, ink, save, put, begin }: Part) {
  const key = control.kind === 'name' ? 'public_name' : 'public_bio'
  const saved = record?.[key] ?? (control.kind === 'name' ? control.account_name : undefined) ?? ''
  const [value, setValue] = useState(saved)
  const limit = control.max_length ?? 2000
  const problem = control.kind === 'bio' && value.length > limit ? { id: 'profile-introduction-error', message: label(control, 'too_long') } : undefined
  const counter = <Text style={{ color: ink.secondary }}>{label(control, 'characters_available').replace('{value_1}', String(limit - value.length))}</Text>
  return <View style={{ gap: 8 }}>
    {control.kind === 'name' ? counter : null}
    <TextField accessibilityLabel={label(control, 'input')} multiline={control.kind === 'bio'} rows={6} problem={problem} maxLength={control.kind === 'name' ? limit : undefined} value={value} onChangeText={value => { begin(); setValue(value) }} ink={ink} />
    {control.kind === 'bio' ? <Text style={{ color: ink.secondary }}>{value.length} / {limit}</Text> : null}
    {problem ? <View accessibilityRole="alert"><FieldError problem={problem} ink={ink} /></View> : null}
    {save(control.save_label, () => void put({ [key]: (control.kind === 'name' ? value.trim() : value) || null }), !problem && value !== saved)}
  </View>
}

function Photo({ control, record, host, ink, doc, save, put, begin }: Part) {
  const account = host.account?.image() ?? null
  const [photo, setPhoto] = useState(record?.public_photo_url ?? null)
  const change = (value: string | null) => { begin(); setPhoto(value) }
  const size = doc.image_size ?? 64
  return <View style={{ gap: 12 }}>
    {photo ? <Image accessibilityLabel={label(control, 'change')} source={{ uri: photo }} style={{ width: size, height: size, borderRadius: size / 2 }} /> : null}
    <View style={{ flexDirection: 'row', gap: 12 }}>
      {control.account_photo ? <Pressable accessibilityRole="button" disabled={!account} onPress={() => change(account)} style={{ padding: 12 }}><Text style={{ color: !account ? ink.disabled : ink.text }}>{label(control, 'use_account')}</Text></Pressable> : null}
      {control.media_upload ? <LibraryButton host={host} uploadPath={control.media_upload.path} accept="image" disabled={false} ink={ink} pick={choice => change(choice.public_url)}
        upload={{ ...control.media_upload, label: label(control, 'add'), unavailable: label(control, 'unavailable'), failed: label(control, 'failed'), notReady: label(control, 'not_ready') }} /> : null}
      {photo ? <Pressable accessibilityRole="button" onPress={() => change(null)} style={{ padding: 12 }}><Text style={{ color: ink.accent }}>{label(control, 'remove')}</Text></Pressable> : null}
    </View>
    {save(control.save_label, () => void put({ public_photo_url: photo }), photo !== (record?.public_photo_url ?? null))}
  </View>
}

function Profile({ control, context, record, host, ink, save, put, begin }: Part) {
  const shownName = record?.public_name ?? control.account_name ?? ''
  const [name, setName] = useState(shownName)
  const [bio, setBio] = useState(record?.public_bio ?? '')
  const [photo, setPhoto] = useState(record?.public_photo_url ?? null)
  const wasPublished = Boolean(record?.public_approved)
  const [published, setPublished] = useState(wasPublished)
  const changePhoto = (value: string | null) => { begin(); setPhoto(value) }
  const nameChanged = name !== shownName
  const publishing = context.can_manage && published && !wasPublished
  const changed = nameChanged || bio !== (record?.public_bio ?? '') || photo !== (record?.public_photo_url ?? null) || published !== wasPublished
  return <View style={{ gap: 20 }}>
    {photo ? <Image accessibilityLabel={label(control, 'photo')} source={{ uri: photo }} style={{ width: 120, height: 120, borderRadius: 60, alignSelf: 'center' }} /> : null}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
      {control.account_photo && host.account?.image() ? <OutlineButton label={label(control, 'use_account')} ink={ink} onPress={() => changePhoto(host.account!.image())} /> : null}
      {control.media_upload ? <LibraryButton host={host} uploadPath={control.media_upload.path} accept="image" disabled={false} ink={ink} pick={choice => changePhoto(choice.public_url)}
        upload={{ ...control.media_upload, label: label(control, 'add'), unavailable: label(control, 'unavailable'), failed: label(control, 'failed'), notReady: label(control, 'not_ready') }} /> : null}
      {photo ? <OutlineButton label={label(control, 'remove')} ink={ink} onPress={() => changePhoto(null)} /> : null}
    </View>
    <TextField accessibilityLabel={label(control, 'name')} placeholder={label(control, 'name')} maxLength={100} value={name} onChangeText={value => { begin(); setName(value) }} ink={ink} />
    <View style={{ gap: 8 }}>
      <TextField accessibilityLabel={label(control, 'bio')} placeholder={label(control, 'bio')} multiline frame="plain" maxLength={2000} value={bio} onChangeText={value => { begin(); setBio(value) }} ink={ink} />
      <Text style={{ color: ink.secondary }}>{bio.length} / 2000</Text>
    </View>
    {context.can_manage ? <ToggleRow label={label(control, 'published')} value={published} setValue={value => { begin(); setPublished(value) }} last ink={ink} /> : null}
    {save(control.save_label, () => void put({
      ...(nameChanged || (publishing && record?.public_name == null) ? { public_name: name.trim() || null } : {}),
      public_bio: bio || null,
      public_photo_url: photo,
      ...(context.can_manage ? { public_approved: published } : {}),
    }), changed)}
  </View>
}

function Published({ control, record, ink, save, put, begin }: Part) {
  const [on, setOn] = useState(Boolean(record?.public_approved))
  return <View style={{ gap: 12 }}>
    <ToggleRow label={label(control, 'input')} value={on} setValue={value => { begin(); setOn(value) }} last ink={ink} />
    {save(control.save_label, () => void put({ public_approved: on }), on !== Boolean(record?.public_approved))}
  </View>
}

function TimeOff({ control, record, ink, put, begin, busy, setFailure, discard }: Part & { busy: boolean; setFailure(value?: { cause: unknown }): void; discard(): void }) {
  const zone = record?.timezone
  const [editing, setEditing] = useState<number | null | undefined>()
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const local = (value: string) => {
    const p = localPartsAt(new Date(value), zone!)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`
  }
  const show = (value: string) => dateTimeFormat(undefined, { calendar: 'gregory', dateStyle: 'medium', timeStyle: 'short', timeZone: zone! }).format(new Date(value))
  const instant = (value: string) => { const [date, time] = value.split('T'); return localDateTimeToInstant(date!, time!, zone!, 'reject').toISOString() }
  if (!zone || !record?.time_off) return <Text style={{ color: ink.secondary }}>{label(control, 'not_set')}</Text>
  // The server names today wherever the schedule has a zone; time off's calendar opens on it.
  const today = control.today
  if (!today) throw new Error('Time off names its today')
  const list = record.time_off
  function open(index: number | null) {
    if (busy) return
    begin()
    const interval = index === null ? undefined : list[index]
    setStart(interval ? local(interval.start) : control.default_start ? local(control.default_start) : '')
    setEnd(interval ? local(interval.end) : control.default_end ? local(control.default_end) : '')
    setFailure(undefined)
    setEditing(index)
  }
  async function commit(next: { start: string; end: string }[]) { if (await put({ time_off: next })) setEditing(undefined) }
  return <View style={{ gap: 12 }}>
    {list.map((interval, index) => <Pressable key={index} accessibilityRole="button" onPress={() => open(index)} style={{ paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: ink.border }}>
      <Text style={{ color: ink.text }}>{show(interval.start)} – {show(interval.end)}</Text></Pressable>)}
    <OutlineButton icon={Plus} label={label(control, 'add')} onPress={() => open(null)} ink={ink} />
    {editing !== undefined && <View accessibilityLabel={label(control, 'add')} role="group" style={{ gap: 12, padding: 16, borderWidth: 1, borderColor: ink.border, borderRadius: 12 }}>
      {([['start', start, setStart], ['end', end, setEnd]] as const).map(([edge, value, set]) => <View key={edge} style={{ gap: 4 }}>
        <Text style={{ color: ink.text }}>{label(control, edge)}</Text>
        <DateTimeField kind="datetime" today={today} label={label(control, edge)} value={value} setValue={value => { begin(); set(value) }} dateFrom={edge === 'end' ? start.slice(0, 10) : undefined} ink={ink} />
      </View>)}
      <SurfaceInset.Provider value={0}><SaveBar ink={ink} save={<Button testID="catalog-save" ink={ink} primary commit disabled={!start || !end} busy={busy} label={control.save_label} onPress={() => {
        try {
          const interval = { start: instant(start), end: instant(end) }
          commit(editing === null ? [...list, interval] : list.map((item, at) => at === editing ? interval : item))
        } catch (cause) { setFailure({ cause }) }
      }} />}>
        <TextStep ink={ink} disabled={busy} label={control.cancel_label} onPress={() => { setEditing(undefined); discard() }} />
        {editing !== null ? <TextStep ink={ink} disabled={busy} label={label(control, 'remove')} onPress={() => commit(list.filter((_, at) => at !== editing))} /> : null}
      </SaveBar></SurfaceInset.Provider>
    </View>}
  </View>
}

function GoogleCalendar({ control, context, record, host, ink, route, close, act, saveAndRead, unread, busy, setFailure }: Base & { act(action: () => Promise<unknown>): Promise<boolean>; busy: boolean; setFailure(value?: { cause: unknown }): void }) {
  const query = new URLSearchParams((route ?? '').split('?')[1] ?? '')
  const callbackAccount = query.has('error') ? undefined : query.get('account_id') ?? undefined
  const linked = record?.calendar_account_id ?? undefined
  const differentAccount = Boolean(linked && callbackAccount && linked !== callbackAccount)
  const savedEnabled = Boolean(record?.calendar_ids.length)
  const [selectedEnabled, setEnabled] = useState<boolean>()
  const [submitted, setSubmitted] = useState<{ account: string; enabled: boolean }>()
  const defaultEnabled = savedEnabled || Boolean(callbackAccount && !linked)
  const enabled = selectedEnabled ?? defaultEnabled
  // The document refresh can finish before React renders it. Keep the selection until the displayed value catches up.
  if (selectedEnabled === defaultEnabled) setEnabled(undefined)
  const entitled = context.calendar_sync
  const [linking, setLinking] = useState(false)
  const path = control.calendar_path!
  const connect = async () => {
    if (!record?.timezone) { setFailure({ cause: new Said(label(control, 'timezone_required')) }); return }
    setLinking(true)
    setFailure(undefined)
    try {
      await host.account!.connectCalendar({ integration: 'personal-calendar', authorizationPath: control.authorization_path!, accountId: linked })
    } catch (cause) { setFailure({ cause }) } finally { setLinking(false) }
  }
  const clear = () => host.openRoute({ to: (route ?? '').split('?')[0]! + (query.get('calendar_return') ? `?calendar_return=${encodeURIComponent(query.get('calendar_return')!)}` : ''), presentation: 'page', replace: true })
  useEffect(() => {
    if (!submitted || busy || unread || submitted.account !== callbackAccount) return
    if (submitted.enabled ? linked !== submitted.account || !savedEnabled : Boolean(linked) || savedEnabled) return
    setSubmitted(undefined)
    void clear().catch((cause: unknown) => setFailure({ cause }))
  }, [submitted, busy, unread, callbackAccount, linked, savedEnabled])
  const commit = () => act(async () => {
    if (callbackAccount && linked && enabled === savedEnabled) return clear()
    memberSchedulingResponseSchema.parse(await host.request(path, 'POST', { enabled, account_id: linked ?? callbackAccount }))
    if (callbackAccount) setSubmitted({ account: callbackAccount, enabled })
    return saveAndRead()
  })
  const disabled = busy || linking || Boolean(unread)
  return <View style={{ gap: 16 }}>
    {differentAccount ? <Text accessibilityRole="alert" style={{ color: ink.accent }}>{label(control, 'different_account')}</Text> : null}
    {!entitled && !savedEnabled ? <View style={{ gap: 8, padding: 16, borderRadius: 12, backgroundColor: ink.card }}>
      <Text style={{ color: ink.secondary }}>{control.billing_to ? label(control, 'locked') : label(control, 'locked_detail')}</Text>
      {control.billing_to ? <Pressable accessibilityRole="button" onPress={() => void host.openRoute({ to: control.billing_to!, presentation: 'page' })}>
        <Text style={{ color: ink.accent, textDecorationLine: 'underline' }}>{label(control, 'billing')}</Text></Pressable> : null}
    </View> : linked || callbackAccount ? <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Text style={{ flex: 1, color: ink.text, fontWeight: '500' }}>{label(control, 'provider')}</Text>
        {linked && !differentAccount ? <Text style={{ color: ink.accent }}>{label(control, 'linked')}</Text> : null}
      </View>
      {!differentAccount ? <ToggleRow label={label(control, 'enabled')} hint={label(control, 'enabled_detail')} disabled={disabled || (!entitled && !enabled)} value={enabled} setValue={setEnabled} last ink={ink} /> : null}
      {linked ? <Pressable accessibilityRole="button" disabled={disabled} onPress={() => void connect()} style={{ alignSelf: 'flex-start', padding: 12, borderWidth: 1, borderColor: ink.border, borderRadius: 8 }}>
        <Text style={{ color: ink.text }}>{label(control, 'reconnect')}</Text></Pressable> : null}
      {!differentAccount ? <SaveBar ink={ink} sticky save={<Button testID="catalog-save" ink={ink} primary commit disabled={disabled || (enabled === savedEnabled && !(linked && callbackAccount))}
        busy={busy} label={control.save_label} onPress={() => void commit()} />}>
        <TextStep ink={ink} disabled={busy} label={control.cancel_label} onPress={close} /></SaveBar> : null}
    </> : <>
      {!record?.timezone ? <Text style={{ color: ink.secondary }}>{label(control, 'timezone_required')}</Text> : null}
      <Pressable accessibilityRole="button" disabled={!record?.timezone || disabled} onPress={() => void connect()} style={{ padding: 14, borderRadius: 8, backgroundColor: !record?.timezone ? ink.disabled_fill : ink.text }}>
        {busy || linking ? <ActivityIndicator /> : <Text style={{ color: !record?.timezone ? ink.disabled : ink.background, textAlign: 'center' }}>{label(control, 'connect')}</Text>}</Pressable>
    </>}
  </View>
}
