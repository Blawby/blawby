import React, { useState } from 'react'
import { ActivityIndicator, Pressable, Switch, Text, TextInput, View } from 'react-native'
import { Picker } from '@react-native-picker/picker'
import { isFullDayOpeningPeriod, parseOpeningHours, TIME_PATTERN, toMinutes, toTimeString, type OpeningHours, type WeekPoint } from '../../../../shared/reservation-hours'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { message, type CatalogInk } from './ink'

type Control = NonNullable<CatalogScreenDocument['location_hours']>
interface Props { doc: CatalogScreenDocument; control: Control; host: DashboardHost; ink: CatalogInk; saved(): Promise<void>; close(): void }

const pointTime = (point: WeekPoint) => toTimeString(point.hour * 60 + point.minute)

/** A location's regular hours written through its own update, one concern at a time: its time zone, or one weekday's opening periods. */
export function Hours({ doc, control, host, ink, saved, close }: Props) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [timezone, setTimezone] = useState(control.timezone)
  const [hours, setHours] = useState<OpeningHours>(() => structuredClone(control.opening_hours))
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const weekday = control.weekday
  const periods = (hours?.periods ?? []).map((value, index) => ({ value, index })).filter(entry => entry.value.open.day === weekday)
  const [closed, setClosed] = useState(control.opening_hours !== null && !periods.length)
  const allDay = periods.some(entry => isFullDayOpeningPeriod(entry.value))
  const overnight = periods.some(entry => entry.value.close && entry.value.close.day !== entry.value.open.day && !isFullDayOpeningPeriod(entry.value))
  const invalid = Object.values(drafts).some(text => !TIME_PATTERN.test(text))
  const changed = control.kind === 'timezone' ? timezone !== control.timezone : JSON.stringify(hours) !== JSON.stringify(control.opening_hours) || closed !== (control.opening_hours !== null && !periods.length)
  const label = (key: string) => control.labels[key] ?? ''
  const field = { color: ink.text, borderColor: ink.border, borderWidth: 1, borderRadius: 8, padding: 12 }

  const edit = (change: (next: NonNullable<OpeningHours>) => void) => setHours(current => { const next = structuredClone(current ?? { periods: [] }); change(next); return next })
  const point = (day: number, time: string) => ({ day, hour: Math.floor(toMinutes(time) / 60), minute: toMinutes(time) % 60 })
  const add = () => edit(next => {
    const day = weekday!
    const later = next.periods.some(period => period.open.day === day)
    const open = point(day, later ? control.second_start ?? '18:00' : control.default_start ?? '09:00')
    const close = point(day, later ? control.second_end ?? '22:00' : control.default_end ?? '17:00')
    if (close.hour * 60 + close.minute <= open.hour * 60 + open.minute) close.day = (day + 1) % 7
    next.periods.push({ open, close })
  })
  const setOpen = (open: boolean) => {
    setClosed(!open)
    if (!open) edit(next => { next.periods = next.periods.filter(period => period.open.day !== weekday) })
    else if (!periods.length) add()
  }
  const remove = (index: number) => { edit(next => { next.periods.splice(index, 1) }); if (periods.length === 1) setClosed(true) }
  // A bar that opens at 18:00 and closes at 01:00 closes the next day: the stored close day follows the times.
  const setTime = (index: number, edge: 'open' | 'close', text: string) => {
    const key = `${index}:${edge}`
    if (!TIME_PATTERN.test(text)) { setDrafts(current => ({ ...current, [key]: text })); return }
    setDrafts(current => Object.fromEntries(Object.entries(current).filter(([name]) => name !== key)))
    edit(next => {
      const period = next.periods[index]!
      const target = period[edge]!
      const minutes = toMinutes(text)
      target.hour = Math.floor(minutes / 60)
      target.minute = minutes % 60
      const opens = period.open.hour * 60 + period.open.minute
      const closes = period.close!.hour * 60 + period.close!.minute
      period.close!.day = closes <= opens ? (period.open.day + 1) % 7 : period.open.day
    })
  }

  async function save() {
    if (busy) return
    setBusy(true)
    setFailure('')
    try {
      await host.request(control.path, 'PATCH', { opening_hours: parseOpeningHours(hours), special_hours: control.special_hours, timezone, updated_at: control.updated_at })
      await saved()
      close()
    } catch (cause) { setFailure(message(cause)) } finally { setBusy(false) }
  }

  const body = control.kind === 'timezone'
    ? <Picker accessibilityLabel={label('input')} selectedValue={timezone} style={{ color: ink.text }} onValueChange={next => setTimezone(String(next))}>
      {!timezone && <Picker.Item label={label('placeholder')} value="" />}
      {control.options?.map(option => <Picker.Item key={option.value} label={option.label} value={option.value} />)}
    </Picker>
    : <View style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
        <Text style={{ flex: 1, color: ink.text }}>{closed ? label('closed') : label('open')}</Text>
        <Switch accessibilityLabel={closed ? label('closed') : label('open')} value={!closed} onValueChange={setOpen} />
      </View>
      {!closed ? periods.map(({ value, index }) => isFullDayOpeningPeriod(value)
        ? <View key={index} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Text style={{ flex: 1, color: ink.text }}>{label('all_day')}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={label('remove_all_day')} onPress={() => remove(index)} style={{ padding: 12 }}><Text style={{ color: ink.accent }}>{label('remove_all_day')}</Text></Pressable>
        </View>
        : <View key={index} style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 12 }}>
          {([['open', 'start'], ['close', 'end']] as const).map(([edge, name]) => <View key={edge} style={{ flex: 1, gap: 4 }}>
            <Text style={{ color: ink.text }}>{label(name)}</Text>
            <TextInput accessibilityLabel={label(name)} placeholder="HH:MM" value={drafts[`${index}:${edge}`] ?? pointTime(value[edge]!)} onChangeText={text => setTime(index, edge, text)} style={field} />
          </View>)}
          <Pressable accessibilityRole="button" accessibilityLabel={label('remove')} onPress={() => remove(index)} style={{ padding: 12 }}><Text style={{ color: ink.accent }}>{label('remove')}</Text></Pressable>
        </View>) : null}
      {!closed && overnight ? <Text style={{ color: ink.secondary }}>{label('overnight')}</Text> : null}
      {!closed && !allDay ? <Pressable accessibilityRole="button" onPress={add}><Text style={{ color: ink.text, textDecorationLine: 'underline' }}>{label('add')}</Text></Pressable> : null}
    </View>
  return <View style={{ gap: doc.presentation.gap }}>
    {body}
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
    <View style={{ flexDirection: 'row', gap: 12 }}>
      <Pressable testID="catalog-save" accessibilityRole="button" aria-disabled={!changed || invalid || busy} disabled={!changed || invalid || busy} onPress={() => void save()}
        style={{ padding: 12, borderRadius: 8, backgroundColor: ink.text, opacity: changed && !invalid ? 1 : 0.4 }}>
        {busy ? <ActivityIndicator /> : <Text style={{ color: ink.background }}>{doc.save_label}</Text>}</Pressable>
      {doc.cancel_label ? <Pressable accessibilityRole="button" onPress={close} style={{ padding: 12 }}><Text style={{ color: ink.text }}>{doc.cancel_label}</Text></Pressable> : null}
    </View>
  </View>
}
