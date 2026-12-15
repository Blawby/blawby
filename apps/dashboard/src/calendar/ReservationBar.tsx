import React, { useMemo, useState } from 'react'
import { Animated, Image, Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import type { ImageSourcePropType } from 'react-native'
import { STAY_CHANNEL_COLORS, STAY_CHANNEL_LABELS } from '../../../../shared/stay-channels'
import { stayGuestFirstName } from '../../../../shared/bookings'
import { fontStyle } from '../fonts'
import type { CalendarStay } from './data'
import type { DashboardPresentation } from '../../../../shared/dashboard-presentation'

const marks: Record<'airbnb' | 'vrbo' | 'direct', ImageSourcePropType> = {
  airbnb: require('./marks/airbnb.png'),
  vrbo: require('./marks/vrbo.png'),
  direct: require('../../../../public/platform/blawby-192.png'),
}

/** A stay drawn on a home's row: the whole stay, or one home's part of a stay the host moved partway through. */
export type CalendarBarStay = CalendarStay & { segment_key?: string; continues_from?: boolean; continues_to?: boolean }

export type VisibleStay = {
  stay: CalendarBarStay
  /** The bar's own key: its stay's, or its part's when the stay went on at another home. */
  key: string
  day: { date: string; label: string }
  left: number; right: number; startsHere: boolean; endsHere: boolean
}

// Arrivals and departures meet one third of the way through the turnover day.
export function staysInView(bookings: Iterable<CalendarBarStay>, columns: VisibleStay['day'][], dayWidth: number) {
  const rows = new Map<string, VisibleStay[]>()
  const indices = new Map(columns.map((column, index) => [column.date, index]))
  const first = columns[0]!.date
  const last = columns[columns.length - 1]!.date
  for (const stay of bookings) {
    if (stay.check_out_date < first || stay.check_in_date > last) continue
    const start = indices.get(stay.check_in_date)
    const end = indices.get(stay.check_out_date)
    // A part that goes on at another home has a straight edge there, not a check-in or checkout end.
    const bar = { stay, key: stay.segment_key ?? stay.booking_id, day: columns[start ?? 0]!, startsHere: start !== undefined && !stay.continues_from, endsHere: end !== undefined && !stay.continues_to,
      left: start === undefined ? 0 : (start + 1 / 3) * dayWidth + 2,
      right: end === undefined ? columns.length * dayWidth : (end + 1 / 3) * dayWidth - 2 }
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
    const share = drawn.length === 1 ? height - 8 : (height - 4 - 2 * (drawn.length - 1)) / drawn.length
    const counted = fits ? 0 : Math.min(CROWD_WIDTH, (right - left) / 2)
    drawn.forEach((bar, slot) => {
      const part = { left, right: slot === drawn.length - 1 ? right - counted : right, top: drawn.length === 1 ? 4 : 2 + slot * (share + 2), height: share }
      const own = parts.get(bar.key)
      const before = own?.[own.length - 1]
      if (before && before.right === part.left && before.top === part.top && before.height === part.height) before.right = part.right
      else if (own) own.push(part)
      else parts.set(bar.key, [part])
    })
    if (!fits) crowds.push({ left: right - counted, right, top: 2 + share + 2, height: share, count: here.length - 2, at: left })
  }
  return { parts, crowds }
}

type KeyHandler = NonNullable<React.ComponentProps<typeof Pressable>['onKeyDown']>
export function ReservationBar({ bar, parts, offset, start, cellWidth, home, reserved, overbooked, colors, open, onKeyDown, onBlur }: {
  bar: VisibleStay; parts: readonly BarPart[]; offset: Animated.Value; start: number; cellWidth: number
  home: string; reserved: string; overbooked?: string; colors: DashboardPresentation['light']; open: () => void; onKeyDown: KeyHandler; onBlur: () => void
}) {
  const { stay, key: barKey, day, left, right, startsHere, endsHere } = bar
  const channel = stay.channel
  const name = stayGuestFirstName(stay.guest_name) || (channel ? STAY_CHANNEL_LABELS[channel] : reserved)
  const labels = [name, ...(stay.total_label ? [stay.total_label] : []), ...(stay.status_label ? [stay.status_label] : [])]
  const [widths, measure] = useState<Record<string, number>>({})
  // A channel's bar is its own colour with white words; a direct stay is the palette's text colour, and a held night its secondary, each with the background's words on it.
  const fill = channel && channel !== 'direct' ? STAY_CHANNEL_COLORS[channel] : channel ? colors.text : colors.secondary
  const foreground = channel && channel !== 'direct' ? colors.on_scrim : colors.background
  // The name is written once, on the bar's widest stretch.
  const named = parts.reduce((widest, part) => part.right - part.left > widest.right - widest.left ? part : widest)
  // The caption follows the pinned home edge on the UI thread until one date before its stretch ends.
  const width = named.right - named.left
  const lead = channel ? 18 : 0
  let used = 16 + lead
  const caption = labels.map((label, index) => {
    const key = `${index}:${label}`
    used += (widths[key] ?? Infinity) + (index ? 6 : 0)
    return { key, label, fits: used <= width, used }
  })
  const shown = caption.findLast(item => item.fits)?.used ?? 16 + lead
  const travel = Math.max(0, width - Math.max(cellWidth, shown))
  const from = start + named.left - left
  const inset = useMemo(() => travel > 0 ? offset.interpolate({
    inputRange: [from, from + travel], outputRange: [0, travel], extrapolate: 'clamp',
  }) : undefined, [offset, from, travel])
  return <>{parts.map((part, index) => {
    const round = Math.min(16, part.height / 2)
    const starts = startsHere && part.left === left, ends = endsHere && part.right === right
    // The stay is one control to a keyboard and a screen reader, its first stretch; every stretch opens it.
    // A visible column entering or leaving changes the relative offset of an existing stay.
    // Use its track position so React keeps the DOM and its measured caption.
    return <Pressable key={Math.round(start + part.left - left)} testID={index ? `stay-${barKey}-${index}` : 'stay-' + barKey}
      {...(index ? { accessible: false, focusable: false, importantForAccessibility: 'no' as const } : { nativeID: 'stay-' + barKey, accessibilityRole: 'button' as const,
        accessibilityLabel: [home, day.label, stay.guest_name || name].join(', '),
        accessibilityHint: [stay.overbooked && overbooked, channel && STAY_CHANNEL_LABELS[channel], stay.total_label, stay.status_label].filter(Boolean).join(', '),
        ...(Platform.OS === 'web' ? { onKeyDown, onBlur } : {}) })}
      onPress={open}
      style={[styles.bar, { left: part.left, width: part.right - part.left, top: part.top, height: part.height, backgroundColor: fill,
        borderTopLeftRadius: starts ? round : 0, borderBottomLeftRadius: starts ? round : 0,
        borderTopRightRadius: ends ? round : 0, borderBottomRightRadius: ends ? round : 0 }]}>
      {/* A stay that left on the first visible morning is only its last third of a day: too narrow for a name. */}
      {part === named && width >= 16 + (channel ? 12 : 0) ? <Animated.View pointerEvents="none" style={[styles.caption, inset && { transform: [{ translateX: inset }] }]}>
        {channel === 'booking_com' ? <Text style={[styles.initial, { color: foreground }]}>B.</Text>
          : channel ? <Image accessible={false} source={marks[channel]} resizeMode="contain" style={styles.logo} /> : null}
        {caption.map(({ key, label, fits }, at) => <Text key={key} aria-hidden onLayout={({ nativeEvent }) => {
          const measured = Math.ceil(nativeEvent.layout.width)
          measure(current => current[key] === measured ? current : { ...current, [key]: measured })
        }} numberOfLines={1} style={[styles.name, { color: foreground, opacity: fits ? 1 : 0 }]}>{at ? `· ${label}` : label}</Text>)}
      </Animated.View> : null}
      {!!stay.owed_minor && index === parts.length - 1 && <View pointerEvents="none" style={[styles.overdue, { backgroundColor: colors.accent, borderColor: foreground }]} />}
    </Pressable>
  })}</>
}

const styles = StyleSheet.create({
  bar: { position: 'absolute', overflow: 'hidden', justifyContent: 'center' },
  caption: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8 },
  name: { fontSize: 12, ...fontStyle('Poppins', 600), flexShrink: 0 },
  logo: { width: 12, height: 12 },
  initial: { fontWeight: 'bold', fontSize: 13 },
  overdue: { position: 'absolute', top: 2, right: 3, width: 9, height: 9, borderRadius: 5, borderWidth: 1 },
})
