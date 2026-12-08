import React, { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import { CalendarDays, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Clock, X } from './Glyphs'

type Ink = DashboardPresentation['light']
const DAY = 40
const STEP_MINUTES = 15
const ROW = 40
const pad = (n: number) => String(n).padStart(2, '0')
const utc = (date: string) => new Date(date + 'T00:00:00Z')
const iso = (at: Date) => at.toISOString().slice(0, 10)
const deviceToday = () => { const now = new Date(); return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` }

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
let shared: ReturnType<typeof formats> | undefined
const format = () => shared ??= formats()
const clock = (time: string) => { const [h, m] = time.split(':').map(Number); return format().time.format(new Date(Date.UTC(1970, 0, 1, h, m))) }

/**
 * A document's date or time field: the value it saves (YYYY-MM-DD, or HH:MM) shown in the reader's own words, and a month to pick a day from or a
 * list of times to pick one from. The same control on web, iOS and Android.
 */
export function DateTimeField({ kind, label, value, setValue, placeholder, disabled, optional, min, max, ink }: {
  kind: 'date' | 'time'; label: string; value: string; setValue(next: string): void; placeholder?: string; disabled?: boolean; optional?: boolean
  /** The first and last days that can be chosen. */
  min?: string; max?: string; ink: Ink
}) {
  const [open, setOpen] = useState(false)
  const valid = kind === 'date' ? /^\d{4}-\d{2}-\d{2}$/.test(value) : /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
  const shown = valid ? kind === 'date' ? format().date.format(utc(value)) : clock(value) : ''
  const Icon = kind === 'date' ? CalendarDays : Clock
  const choose = (next: string) => { setValue(next); setOpen(false) }
  return <View style={{ gap: 8 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 8, borderColor: open ? ink.text : ink.border, opacity: disabled ? 0.5 : 1 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityValue={{ text: shown }} accessibilityState={{ disabled: Boolean(disabled), expanded: open }}
        disabled={disabled} onPress={() => setOpen(current => !current)}
        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 12 }}>
        <Text numberOfLines={1} style={{ flex: 1, fontSize: 16, color: shown ? ink.text : ink.secondary }}>{shown || placeholder || (value && !valid ? value : '')}</Text>
        <Icon size={20} color={ink.text} />
      </Pressable>
      {optional && value && !disabled ? <Pressable accessibilityRole="button" accessibilityLabel={`${label} ×`} onPress={() => choose('')} hitSlop={8}
        style={{ paddingHorizontal: 12, minHeight: 48, justifyContent: 'center' }}><X size={18} color={ink.secondary} /></Pressable> : null}
    </View>
    {open && !disabled ? kind === 'date'
      ? <Month value={valid ? value : ''} choose={choose} min={min} max={max} ink={ink} />
      : <Times value={valid ? value : ''} choose={choose} ink={ink} /> : null}
  </View>
}

function Panel({ children, ink }: { children: React.ReactNode; ink: Ink }) {
  return <View style={{ alignSelf: 'flex-start', width: '100%', maxWidth: DAY * 7 + 34, padding: 16, gap: 8, borderRadius: 16, borderWidth: 1, borderColor: ink.border, backgroundColor: ink.card,
    shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 4 }}>{children}</View>
}

function Month({ value, choose, min, max, ink }: { value: string; choose(next: string): void; min?: string; max?: string; ink: Ink }) {
  const today = deviceToday()
  const [month, setMonth] = useState(() => (value || today).slice(0, 7) + '-01')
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
      backgroundColor: hovered && enabled ? ink.border : undefined, opacity: enabled ? 1 : 0.3 })}><Glyph size={18} color={ink.text} /></Pressable> }
  return <Panel ink={ink}>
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
          <Text style={{ fontSize: 14, fontWeight: chosen || day === today ? '600' : '400', color: chosen ? ink.background : out ? ink.secondary : ink.text,
            textDecorationLine: out ? 'line-through' : 'none', opacity: out ? 0.6 : 1 }}>{Number(day.slice(8))}</Text>
        </Pressable>
      })}
    </View>
  </Panel>
}

function Times({ value, choose, ink }: { value: string; choose(next: string): void; ink: Ink }) {
  const times = useMemo(() => {
    const steps = Array.from({ length: 24 * 60 / STEP_MINUTES }, (_, index) => `${pad(Math.floor(index * STEP_MINUTES / 60))}:${pad(index * STEP_MINUTES % 60)}`)
    return value && !steps.includes(value) ? [...steps, value].sort() : steps
  }, [value])
  // Opens on the chosen time, or on the morning when nothing is chosen yet.
  const at = Math.max(0, times.indexOf(value || '09:00') - 2)
  // The browser's scroll view takes no starting offset, so the list scrolls there once it is drawn.
  const list = useRef<ScrollView>(null)
  useLayoutEffect(() => { list.current?.scrollTo({ y: at * ROW, animated: false }) }, [at])
  return <Panel ink={ink}>
    <ScrollView ref={list} accessibilityRole="list" style={{ maxHeight: ROW * 6 }} contentOffset={{ x: 0, y: at * ROW }} nestedScrollEnabled>
      {times.map(time => {
        const chosen = time === value
        return <Pressable key={time} testID={`time-${time}`} accessibilityRole="button" accessibilityLabel={clock(time)} accessibilityState={{ selected: chosen }} onPress={() => choose(time)}
          style={({ hovered }: { hovered?: boolean }) => ({ height: ROW, borderRadius: 8, paddingHorizontal: 12, justifyContent: 'center', backgroundColor: chosen ? ink.text : hovered ? ink.border : undefined })}>
          <Text style={{ fontSize: 15, fontWeight: chosen ? '600' : '400', color: chosen ? ink.background : ink.text }}>{clock(time)}</Text>
        </Pressable>
      })}
    </ScrollView>
  </Panel>
}
