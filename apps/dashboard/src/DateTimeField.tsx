import React, { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Pressable, ScrollView, View, useWindowDimensions } from 'react-native'
import { Text, TextInput } from './Typography'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import { dateTimeParts } from '../../../utils/timezone'
import { isValidCalendarDate } from '../../../shared/calendar-date'
import { EmptyDateLabel, FieldFocus, Popover, type Problem, fieldFrame, problemProps } from './FormControls'
import { CalendarDays, ChevronRight, X } from './Glyphs'
import { ChevronLeft, ChevronsLeft, ChevronsRight, Clock } from './ScreenGlyphs'

type Ink = DashboardPresentation['light']
const DAY = 40
const STEP_MINUTES = 15
const ROW = 40
const MONTH_WIDTH = DAY * 7 + 32
const TIMES_WIDTH = 176
const pad = (n: number) => String(n).padStart(2, '0')
const utc = (date: string) => new Date(date + 'T00:00:00Z')
const iso = (at: Date) => at.toISOString().slice(0, 10)
// A date that names a real day: 2026-13-01 and 2026-02-30 are shown as unreadable, never formatted.
const isDate = (value: string) => isValidCalendarDate(value)
const isTime = (value: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
/** Whether a date, time or date-and-time value is complete and readable: the form saves only such values. */
export const dateTimeValid = (kind: 'date' | 'time' | 'datetime', value: string) =>
  kind === 'date' ? isDate(value) : kind === 'time' ? isTime(value) : value.length === 16 && value[10] === 'T' && isDate(value.slice(0, 10)) && isTime(value.slice(11))

/** The device's words for dates and times, as the browser's own date and time inputs used them. */
function formats() {
  return {
    date: new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }),
    month: new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    weekday: new Intl.DateTimeFormat(undefined, { weekday: 'narrow', timeZone: 'UTC' }),
    day: new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }),
    time: new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }),
  }
}
/** An empty time's hint in the device's own order, as the browser's time input showed it: --:-- --. */
const blank = (format: Intl.DateTimeFormat) => dateTimeParts(format, new Date(Date.UTC(2000, 0, 1, 9))).map(part => part.type === 'literal' ? part.value : '--').join('')
let timeHint: string | undefined
const emptyTime = () => timeHint ??= blank(format().time)
let shared: ReturnType<typeof formats> | undefined
const format = () => shared ??= formats()
/** A typed time, any minute, as 9:10, 9:10 pm or 21:10; undefined when it is not one. */
function typedTime(text: string) {
  const match = /^\s*(\d{1,2})(?:[:.h](\d{2}))?\s*(?:([ap])\.?\s*m?\.?)?\s*$/i.exec(text)
  if (!match) return undefined
  const [hour, minute] = [Number(match[1]), Number(match[2] ?? 0)]
  const meridiem = match[3]?.toLowerCase()
  if (minute > 59 || (meridiem ? hour < 1 || hour > 12 : hour > 23)) return undefined
  return `${pad(meridiem ? hour % 12 + (meridiem === 'p' ? 12 : 0) : hour)}:${pad(minute)}`
}
const clock = (time: string) => { const [h, m] = time.split(':').map(Number); return format().time.format(new Date(Date.UTC(1970, 0, 1, h, m))) }

/** A field's kind and today as the control takes them. A document's schema refuses a date without its today, so one missing here is a defect that fails. */
export function dateKind(kind: 'date' | 'time' | 'datetime', today: string | undefined): { kind: 'time' } | { kind: 'date' | 'datetime'; today: string } {
  if (kind === 'time') return { kind }
  if (today === undefined) throw new Error('A date field names its today')
  return { kind, today }
}

/**
 * A document's date, time or date-and-time field: the value it saves (YYYY-MM-DD, HH:MM or YYYY-MM-DDTHH:MM) shown in the reader's own words, and
 * a month to pick a day from and a list of times to pick one from, floating over the form from the field. The same control on web, iOS and Android.
 */
export function DateTimeField(props: {
  label: string; value: string; setValue(next: string): void; placeholder?: string; disabled?: boolean; optional?: boolean; clearable?: boolean
  /** The form cannot save this value: a required field left empty, or the server refused it. */
  problem?: Problem
  /** The first and last days that can be chosen. */
  min?: string; max?: string
  /** The day a date-and-time takes when only its time is picked: the form's own date. */
  dateFrom?: string
  /** The only times that can be picked, as HH:MM, where the value is held to them (Airbnb's whole hours); the list offers them and nothing can be typed. */
  times?: readonly string[]; ink: Ink
} & (
  /** Today where the field's dates are, from the server: the month the calendar opens on and the day it rings. A time alone has none. */
  { kind: 'date' | 'datetime'; today: string } | { kind: 'time'; today?: undefined }
)) {
  const { kind, label, value, setValue, placeholder, disabled, optional, clearable = optional, problem, min, max, dateFrom, times, ink } = props
  const emptyDate = useContext(EmptyDateLabel)
  const trackFocus = useContext(FieldFocus)
  if (kind !== 'time' && !emptyDate) throw new Error('A date field is drawn inside a workspace that names its empty date')
  const [open, setOpen] = useState(false)
  const [day, setDay] = useState('')
  const anchor = useRef<React.ComponentRef<typeof View>>(null)
  const screen = useWindowDimensions()
  const valueDay = kind === 'datetime' ? value.slice(0, 10) : kind === 'date' ? value : ''
  const valueTime = kind === 'datetime' ? value.slice(11, 16) : kind === 'time' ? value : ''
  const valid = dateTimeValid(kind, value)
  const shown = !valid ? '' : kind === 'date' ? format().date.format(utc(value)) : kind === 'time' ? clock(value) : `${format().date.format(utc(valueDay))}, ${clock(valueTime)}`
  const Icon = kind === 'time' ? Clock : CalendarDays
  const close = () => { setOpen(false); setDay(''); trackFocus?.(false) }
  // A date-and-time with no day of its own yet shows the form's date as its day.
  const chosenDay = day || (isDate(valueDay) ? valueDay : kind === 'datetime' && dateFrom && isDate(dateFrom) ? dateFrom : '')
  const pickDay = (next: string) => {
    if (kind === 'date') { setValue(next); close(); return }
    if (isTime(valueTime)) setValue(`${next}T${valueTime}`)
    setDay(next)
  }
  // A time typed and left as the box loses focus is kept with the list still open: the press that took the focus may be on a listed time.
  const pickTime = (next: string, done = true) => {
    if (kind !== 'time' && !chosenDay) return
    setValue(kind === 'time' ? next : `${chosenDay}T${next}`)
    if (done) close()
  }
  const both = kind === 'datetime'
  const side = both && screen.width >= MONTH_WIDTH + TIMES_WIDTH + 64
  const width = kind === 'time' ? undefined : both ? side ? MONTH_WIDTH + TIMES_WIDTH + 16 : MONTH_WIDTH : MONTH_WIDTH
  return <View ref={anchor}>
    <View style={{ flexDirection: 'row', alignItems: 'center', ...fieldFrame(ink, open, Boolean(problem) || Boolean(value && !valid)), ...disabled && { borderColor: ink.disabled_fill } }}>
      <Pressable accessibilityRole="button" accessibilityLabel={label} {...problemProps(problem)} aria-invalid={Boolean(problem) || Boolean(value && !valid)} accessibilityValue={{ text: shown }} accessibilityState={{ disabled: Boolean(disabled), expanded: open }}
        disabled={disabled} onPress={() => { if (open) close(); else { setOpen(true); trackFocus?.(true) } }}
        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 42, paddingHorizontal: 12 }}>
        <Text numberOfLines={1} style={{ flex: 1, fontSize: 16, color: disabled ? ink.disabled : shown ? ink.text : ink.secondary }}>{shown || placeholder || (value && !valid ? value : kind === 'time' ? emptyTime() : emptyDate)}</Text>
        <Icon size={20} color={disabled ? ink.disabled : ink.text} />
      </Pressable>
      {clearable && value && !disabled ? <Pressable accessibilityRole="button" accessibilityLabel={`${label} ×`} onPress={() => { setValue(''); close() }} hitSlop={8}
        style={{ paddingHorizontal: 12, minHeight: 42, justifyContent: 'center' }}><X size={18} color={ink.secondary} /></Pressable> : null}
    </View>
    <Popover anchor={anchor} open={open && !disabled} close={close} width={width} ink={ink}>
      <View style={{ flexDirection: side ? 'row' : 'column', gap: 16 }}>
        {props.kind !== 'time' ? <Month value={chosenDay} today={props.today} choose={pickDay} min={min} max={max} ink={ink} /> : null}
        {kind !== 'date' ? <View style={{ width: both && side ? TIMES_WIDTH : undefined }}>
          <Times label={label} value={isTime(valueTime) ? valueTime : ''} only={times} choose={pickTime} ink={ink} />
        </View> : null}
      </View>
    </Popover>
  </View>
}

function Month({ value, today, choose, min, max, ink }: { value: string; today: string; choose(next: string): void; min?: string; max?: string; ink: Ink }) {
  // It opens on its own day; with none, on today, or on the first day that can be chosen when that is later.
  const [month, setMonth] = useState(() => (value || (min && min > today ? min : today)).slice(0, 7) + '-01')
  const days = useMemo(() => {
    const first = utc(month)
    const start = new Date(first.getTime() - first.getUTCDay() * 86_400_000)
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0))
    const weeks = Math.ceil((first.getUTCDay() + last.getUTCDate()) / 7)
    return Array.from({ length: weeks * 7 }, (_, index) => iso(new Date(start.getTime() + index * 86_400_000)))
  }, [month])
  const shift = (months: number) => { const at = utc(month); return iso(new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + months, 1))) }
  // A month can be reached while it holds a day that can be chosen; a year away lands on the nearest such month.
  const reach = (to: string) => min && to.slice(0, 7) < min.slice(0, 7) ? min.slice(0, 7) + '-01' : max && to.slice(0, 7) > max.slice(0, 7) ? max.slice(0, 7) + '-01' : to
  const f = format()
  const arrow = (months: number, Glyph: typeof ChevronLeft) => { const to = reach(shift(months)), enabled = to !== month; return <Pressable accessibilityRole="button" accessibilityLabel={f.month.format(utc(to))}
    disabled={!enabled} onPress={() => setMonth(to)} style={({ hovered }: { hovered?: boolean }) => ({ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center',
      backgroundColor: hovered && enabled ? ink.border : undefined })}><Glyph size={18} color={enabled ? ink.text : ink.disabled} /></Pressable> }
  return <View style={{ gap: 8, width: DAY * 7 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      {arrow(-12, ChevronsLeft)}{arrow(-1, ChevronLeft)}
      <Text accessibilityRole="header" style={{ flex: 1, textAlign: 'center', fontSize: 16, fontWeight: '600', color: ink.text }}>{f.month.format(utc(month))}</Text>
      {arrow(1, ChevronRight)}{arrow(12, ChevronsRight)}
    </View>
    <View style={{ flexDirection: 'row' }}>
      {days.slice(0, 7).map(day => <Text key={day} style={{ width: DAY, textAlign: 'center', fontSize: 12, fontWeight: '600', color: ink.secondary }}>{f.weekday.format(utc(day))}</Text>)}
    </View>
    <View accessibilityRole="grid" style={{ flexDirection: 'row', flexWrap: 'wrap', width: DAY * 7 }}>
      {days.map(day => {
        if (day.slice(0, 7) !== month.slice(0, 7)) return <View key={day} style={{ width: DAY, height: DAY }} />
        const out = Boolean(min && day < min || max && day > max)
        const chosen = day === value
        return <Pressable key={day} testID={`date-${day}`} accessibilityRole="button" accessibilityLabel={f.day.format(utc(day))} accessibilityState={{ selected: chosen, disabled: out }}
          disabled={out} onPress={() => choose(day)}
          style={({ hovered }: { hovered?: boolean }) => ({ width: DAY, height: DAY, borderRadius: DAY / 2, alignItems: 'center', justifyContent: 'center',
            backgroundColor: chosen ? ink.text : hovered && !out ? ink.border : undefined, borderWidth: day === today && !chosen ? 1 : 0, borderColor: ink.text })}>
          <Text style={{ fontSize: 14, fontWeight: chosen || day === today ? '600' : '400', color: chosen ? ink.background : out ? ink.disabled : ink.text,
            textDecorationLine: out ? 'line-through' : 'none' }}>{Number(day.slice(8))}</Text>
        </Pressable>
      })}
    </View>
  </View>
}

/** The quarter hours to pick from, and above them a field to type any minute; or only the times the field takes. A saved time off the list is listed too. */
function Times({ label, value, only, choose, ink }: { label: string; value: string; only?: readonly string[]; choose(next: string, done?: boolean): void; ink: Ink }) {
  const [typed, setTyped] = useState('')
  // What was typed becomes the value as it stands: a time it cannot read is kept, shown in error and refused when the form is saved, never swapped for the last one.
  const enter = (done: boolean) => { if (typed.trim()) choose(typedTime(typed) ?? typed.trim(), done) }
  const times = useMemo(() => {
    const steps = only ? [...only] : Array.from({ length: 24 * 60 / STEP_MINUTES }, (_, index) => `${pad(Math.floor(index * STEP_MINUTES / 60))}:${pad(index * STEP_MINUTES % 60)}`)
    return value && !steps.includes(value) ? [...steps, value].sort() : steps
  }, [value, only])
  // Opens on the chosen time, or on the morning when nothing is chosen yet, and stays put after: a time typed and entered as the box loses focus to a press on the list must not move that list under the press.
  const [at] = useState(() => Math.max(0, times.indexOf(value || '09:00') - 2))
  // The browser's scroll view takes no starting offset, so the list scrolls there once it is drawn.
  const list = useRef<React.ComponentRef<typeof ScrollView>>(null)
  useLayoutEffect(() => { list.current?.scrollTo({ y: at * ROW, animated: false }) }, [at])
  return <View style={{ gap: 8 }}>
    {only ? null : <TextInput accessibilityLabel={label} placeholder={emptyTime()} placeholderTextColor={ink.secondary} value={typed} returnKeyType="done"
      onChangeText={setTyped} onSubmitEditing={() => enter(true)} onBlur={() => enter(false)}
      style={{ ...fieldFrame(ink), minHeight: ROW, paddingHorizontal: 12, fontSize: 15, color: ink.text }} />}
    <ScrollView ref={list} accessibilityRole="list" style={{ maxHeight: ROW * 6 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
      {times.map(time => {
        const chosen = time === value
        return <Pressable key={time} testID={`time-${time}`} accessibilityRole="button" accessibilityLabel={clock(time)} accessibilityState={{ selected: chosen }}
          onPress={() => { setTyped(''); choose(time) }}
          style={({ hovered }: { hovered?: boolean }) => ({ height: ROW, borderRadius: 8, paddingHorizontal: 12, justifyContent: 'center', backgroundColor: chosen ? ink.text : hovered ? ink.border : undefined })}>
          <Text style={{ fontSize: 15, fontWeight: chosen ? '600' : '400', color: chosen ? ink.background : ink.text }}>{clock(time)}</Text>
        </Pressable>
      })}
    </ScrollView>
  </View>
}
