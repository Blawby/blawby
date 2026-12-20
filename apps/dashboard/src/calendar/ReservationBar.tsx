import React, { useMemo } from 'react'
import { Animated, Image, Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import type { ImageSourcePropType } from 'react-native'
import Svg, { Defs, Pattern, Rect } from 'react-native-svg'
import { STAY_CHANNEL_COLORS, STAY_CHANNEL_LABELS } from '../../../../shared/stay-channels'
import type { CalendarStay } from './data'

const marks: Record<'airbnb' | 'vrbo' | 'direct', ImageSourcePropType> = {
  airbnb: require('./marks/airbnb.png'),
  vrbo: require('./marks/vrbo.png'),
  direct: require('../../../../public/platform/blawby-192.png'),
}

export type VisibleStay = {
  stay: CalendarStay
  day: { date: string; label: string }
  left: number; right: number; startsHere: boolean; endsHere: boolean
  /** Its unpaid stretches, striped: grey while not yet due, red once owed. Each is labelled with its amount where it begins. */
  dues?: BarDue[]
}
export type BarDue = { left: number; right: number; owed: boolean; label: string }

function duesInView(stay: CalendarStay, bar: { left: number; right: number }, indices: Map<string, number>, first: string, count: number, dayWidth: number): BarDue[] {
  const at = (date: string) => { const index = indices.get(date); return index === undefined ? date < first ? 0 : count * dayWidth : (index + 1 / 3) * dayWidth }
  return (stay.dues ?? []).flatMap(due => {
    const left = due.from <= stay.check_in_date ? bar.left : Math.max(bar.left, at(due.from))
    const right = due.to >= stay.check_out_date ? bar.right : Math.min(bar.right, at(due.to))
    return left < right ? [{ left, right, owed: due.owed, label: due.label }] : []
  })
}

/** Where a due's amount is written on a part of its bar, if it is: once, where its stripes begin, or at their end when they begin under the bar's caption; never on under two dates of the part it begins in, where it would cover the guest's name or be clipped. */
function dueLabelPlace(bar: VisibleStay, due: BarDue, part: BarPart, cellWidth: number): { left: number } | { right: number } | undefined {
  if (due.left < part.left || due.left >= part.right || Math.min(due.right, part.right) - due.left < 2 * cellWidth) return undefined
  return due.left === bar.left ? { right: Math.min(due.right, part.right) } : { left: due.left }
}

// Arrivals and departures meet one third of the way through the turnover day.
export function staysInView(bookings: ReadonlyMap<string, CalendarStay>, columns: VisibleStay['day'][], dayWidth: number) {
  const rows = new Map<string, VisibleStay[]>()
  const indices = new Map(columns.map((column, index) => [column.date, index]))
  const first = columns[0]!.date
  const last = columns[columns.length - 1]!.date
  for (const stay of bookings.values()) {
    if (stay.check_out_date < first || stay.check_in_date > last) continue
    const start = indices.get(stay.check_in_date)
    const end = indices.get(stay.check_out_date)
    const bar = { stay, day: columns[start ?? 0]!, startsHere: start !== undefined, endsHere: end !== undefined,
      left: start === undefined ? 0 : (start + 1 / 3) * dayWidth + 2,
      right: end === undefined ? columns.length * dayWidth : (end + 1 / 3) * dayWidth - 2 }
    const dues = duesInView(stay, bar, indices, first, columns.length, dayWidth)
    if (dues.length) Object.assign(bar, { dues })
    const existing = rows.get(stay.product_id)
    if (existing) existing.push(bar)
    else rows.set(stay.product_id, [bar])
  }
  return rows
}

/** A stretch of a stay's bar: where two stays hold the same nights of a home they share its row's height, the holder above. */
export type BarPart = { left: number; right: number; top: number; height: number }
export type BarCrowd = BarPart & { count: number; at: number }

const SHARE_MINIMUM = 16
const CROWD_WIDTH = 34

/**
 * How a home's stays share its row. A stay alone on its nights is the row's height, as ever. Stays on the same nights split the height
 * equally over that stretch, the holder first, each still its own bar to read and open; the row itself is never measured and never grows.
 * When a share would be under 16pt the first two stays are drawn and the rest are counted at the end of the stretch.
 */
export function barParts(bars: readonly VisibleStay[], height: number) {
  const parts = new Map<string, BarPart[]>()
  const crowds: BarCrowd[] = []
  const edges = [...new Set(bars.flatMap(bar => [bar.left, bar.right]))].sort((a, b) => a - b)
  const order = [...bars].sort((a, b) => Number(Boolean(a.stay.overbooked)) - Number(Boolean(b.stay.overbooked))
    || a.stay.check_in_date.localeCompare(b.stay.check_in_date) || a.stay.booking_id.localeCompare(b.stay.booking_id))
  for (let index = 0; index + 1 < edges.length; index++) {
    const left = edges[index]!, right = edges[index + 1]!
    const here = order.filter(bar => bar.left <= left && bar.right >= right)
    if (!here.length) continue
    const fits = here.length === 1 || (height - 4 - 2 * (here.length - 1)) / here.length >= SHARE_MINIMUM
    const drawn = fits ? here : here.slice(0, 2)
    const share = drawn.length === 1 ? height - 4 : (height - 4 - 2 * (drawn.length - 1)) / drawn.length
    const counted = fits ? 0 : Math.min(CROWD_WIDTH, (right - left) / 2)
    drawn.forEach((bar, slot) => {
      const part = { left, right: slot === drawn.length - 1 ? right - counted : right, top: 2 + slot * (share + 2), height: share }
      const own = parts.get(bar.stay.booking_id)
      const before = own?.[own.length - 1]
      if (before && before.right === part.left && before.top === part.top && before.height === part.height) before.right = part.right
      else if (own) own.push(part)
      else parts.set(bar.stay.booking_id, [part])
    })
    if (!fits) crowds.push({ left: right - counted, right, top: 2 + share + 2, height: share, count: here.length - 2, at: left })
  }
  return { parts, crowds }
}

type KeyHandler = NonNullable<React.ComponentProps<typeof Pressable>['onKeyDown']>
export function ReservationBar({ bar, parts, offset, start, cellWidth, home, reserved, overbooked, neutral, neutralText, open, onKeyDown, onBlur }: {
  bar: VisibleStay; parts: readonly BarPart[]; offset: Animated.Value; start: number; cellWidth: number
  home: string; reserved: string; overbooked?: string; neutral: string; neutralText: string; open: () => void; onKeyDown: KeyHandler; onBlur: () => void
}) {
  const { stay, day, left, right, startsHere, endsHere } = bar
  const channel = stay.channel
  const name = stay.guest_name || (channel ? STAY_CHANNEL_LABELS[channel] : reserved)
  const foreground = channel ? '#FFFFFF' : neutralText
  // The name is written once, on the bar's widest stretch.
  const named = parts.reduce((widest, part) => part.right - part.left > widest.right - widest.left ? part : widest)
  // The caption follows the pinned home edge on the UI thread until one date before its stretch ends.
  const travel = Math.max(0, named.right - named.left - cellWidth)
  const from = start + named.left - left
  const inset = useMemo(() => travel > 0 ? offset.interpolate({
    inputRange: [from, from + travel], outputRange: [0, travel], extrapolate: 'clamp',
  }) : undefined, [offset, from, travel])
  return <>{parts.map((part, index) => {
    const round = part.height / 2
    const mark = Math.max(12, part.height - 8)
    // Each unpaid stretch is striped where it crosses this part: grey while not yet due, red once owed.
    const dues = (bar.dues ?? []).flatMap((due, at) => {
      const from = Math.max(due.left, part.left), to = Math.min(due.right, part.right)
      return to > from ? [{ due, from, to, id: `due-${stay.booking_id}-${index}-${at}`, place: dueLabelPlace(bar, due, part, cellWidth) }] : []
    })
    const starts = startsHere && part.left === left, ends = endsHere && part.right === right
    // The stay is one control to a keyboard and a screen reader, its first stretch; every stretch opens it.
    return <Pressable key={part.left} testID={index ? `stay-${stay.booking_id}-${index}` : 'stay-' + stay.booking_id}
      {...(index ? { accessible: false, focusable: false, importantForAccessibility: 'no' as const } : { nativeID: 'stay-' + stay.booking_id, accessibilityRole: 'button' as const,
        accessibilityLabel: [home, day.label, name].join(', '),
        accessibilityHint: [stay.overbooked && overbooked, channel && STAY_CHANNEL_LABELS[channel], stay.guest_count_label, ...(stay.dues ?? []).map(due => due.label)].filter(Boolean).join(', '),
        ...(Platform.OS === 'web' ? { onKeyDown, onBlur } : {}) })}
      onPress={open}
      style={[styles.bar, { left: part.left, width: part.right - part.left, top: part.top, height: part.height, backgroundColor: channel ? STAY_CHANNEL_COLORS[channel] : neutral,
        borderTopLeftRadius: starts ? round : 0, borderBottomLeftRadius: starts ? round : 0,
        borderTopRightRadius: ends ? round : 0, borderBottomRightRadius: ends ? round : 0 }]}>
      {dues.map(({ due, from, to, id }) => <Svg key={id} pointerEvents="none" style={[styles.stripes, { left: from - part.left, width: to - from }]} width={to - from} height={part.height}>
        <Defs><Pattern id={id} patternUnits="userSpaceOnUse" width={STRIPE.band + STRIPE.gap} height={STRIPE.band + STRIPE.gap} patternTransform="rotate(45)">
          <Rect width={STRIPE.band} height={STRIPE.band + STRIPE.gap} fill={due.owed ? OWED : foreground} fillOpacity={due.owed ? STRIPE.owed : STRIPE.upcoming} /></Pattern></Defs>
        <Rect width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>)}
      {/* A stay that left on the first visible morning is only its last third of a day: too narrow for a name. */}
      {part === named && part.right - part.left >= cellWidth / 2 ? <Animated.View pointerEvents="none" style={[styles.caption, inset && { transform: [{ translateX: inset }] }]}>
        {channel === 'booking_com' ? <Text style={styles.initial}>B.</Text>
          : channel ? <Image accessible={false} source={marks[channel]} resizeMode="contain" style={{ width: mark, height: mark, borderRadius: mark / 2 }} /> : null}
        <Text numberOfLines={1} style={[styles.name, { color: foreground }]}>{name} · {stay.guest_count_label}</Text>
      </Animated.View> : null}
      {dues.map(({ due, id, place }) => place ? <View key={id} pointerEvents="none" testID={`stay-due-${stay.booking_id}`} style={[styles.due, 'left' in place ? { left: place.left - part.left } : { right: part.right - place.right }]}>
        <Text numberOfLines={1} style={[styles.dueLabel, due.owed ? styles.dueOwed : styles.dueUpcoming]}>{due.label}</Text>
      </View> : null)}
    </Pressable>
  })}</>
}

const styles = StyleSheet.create({
  bar: { position: 'absolute', overflow: 'hidden', justifyContent: 'center' },
  caption: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 4, paddingRight: 8 },
  name: { fontSize: 12, fontWeight: '600', flexShrink: 1 },

  initial: { color: '#FFFFFF', fontWeight: 'bold', fontSize: 13 },
  stripes: { position: 'absolute', top: 0 },
  due: { position: 'absolute', top: 0, bottom: 0, justifyContent: 'center', paddingHorizontal: 4 },
  dueLabel: { fontSize: 12, fontWeight: '700', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, overflow: 'hidden' },
  dueOwed: { backgroundColor: '#D92533', color: '#FFFFFF' },
  dueUpcoming: { backgroundColor: '#E2E3E9', color: '#1F2547' },
})
const OWED = '#D92533'
/** Stripes across an unpaid stretch: 6pt bands every 12pt at 45 degrees, the bar's words at 30% while not yet due, red once owed. */
const STRIPE = { band: 6, gap: 6, upcoming: 0.3, owed: 0.85 }
