import React, { useMemo } from 'react'
import { Animated, Image, Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import type { ImageSourcePropType } from 'react-native'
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
    const existing = rows.get(stay.product_id)
    if (existing) existing.push(bar)
    else rows.set(stay.product_id, [bar])
  }
  return rows
}

type KeyHandler = NonNullable<React.ComponentProps<typeof Pressable>['onKeyDown']>
export function ReservationBar({ bar, height, lane, offset, start, cellWidth, home, reserved, overbooked, neutral, neutralText, open, onKeyDown, onBlur }: {
  bar: VisibleStay; height: number; offset: Animated.Value; start: number; cellWidth: number
  /** While a home's row shows an overbooked stay, the stays holding its nights take its upper half and the overbooked stays its lower half. */
  lane?: 'upper' | 'lower'
  home: string; reserved: string; overbooked?: string; neutral: string; neutralText: string; open: () => void; onKeyDown: KeyHandler; onBlur: () => void
}) {
  const { stay, day, left, right, startsHere, endsHere } = bar
  const channel = stay.channel
  const name = stay.guest_name || (channel ? STAY_CHANNEL_LABELS[channel] : reserved)
  const foreground = channel ? '#FFFFFF' : neutralText
  // The caption follows the pinned home edge on the UI thread until one date before the bar ends.
  const travel = Math.max(0, right - left - cellWidth)
  const inset = useMemo(() => travel > 0 ? offset.interpolate({
    inputRange: [start, start + travel], outputRange: [0, travel], extrapolate: 'clamp',
  }) : undefined, [offset, start, travel])
  return <Pressable nativeID={'stay-' + stay.booking_id} testID={'stay-' + stay.booking_id}
    accessibilityRole="button" accessibilityLabel={[home, day.label, name].join(', ')}
    accessibilityHint={[stay.overbooked && overbooked, channel && STAY_CHANNEL_LABELS[channel], stay.guest_count_label].filter(Boolean).join(', ')}
    onPress={open} {...(Platform.OS === 'web' ? { onKeyDown, onBlur } : {})}
    style={[styles.bar, { left, width: right - left, ...barSpan(height, lane), backgroundColor: channel ? STAY_CHANNEL_COLORS[channel] : neutral,
      borderTopLeftRadius: startsHere ? 16 : 0, borderBottomLeftRadius: startsHere ? 16 : 0,
      borderTopRightRadius: endsHere ? 16 : 0, borderBottomRightRadius: endsHere ? 16 : 0 }]}>
    {/* A stay that left on the first visible morning is only its last third of a day: too narrow for a name. */}
    {right - left >= cellWidth / 2 ? <Animated.View pointerEvents="none" style={[styles.caption, inset && { transform: [{ translateX: inset }] }]}>
      {channel === 'booking_com' ? <Text style={styles.initial}>B.</Text>
        : channel ? <Image accessible={false} source={marks[channel]} resizeMode="contain" style={styles.logo} /> : null}
      <Text numberOfLines={1} style={[styles.name, { color: foreground }]}>{name} · {stay.guest_count_label}</Text>
    </Animated.View> : null}
    {!!stay.owed_minor && <View pointerEvents="none" style={styles.overdue} />}
  </Pressable>
}

// Two lanes share the row's height with a 2pt gap around each, so no row is measured or grows; at the 48pt row each lane is 21pt.
const barSpan = (height: number, lane?: 'upper' | 'lower') => {
  if (!lane) return { top: 4, height: height - 8 }
  const half = (height - 6) / 2
  return { top: lane === 'upper' ? 2 : 4 + half, height: half }
}

const styles = StyleSheet.create({
  bar: { position: 'absolute', overflow: 'hidden', justifyContent: 'center' },
  caption: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8 },
  name: { fontSize: 12, fontWeight: '600', flexShrink: 1 },
  logo: { width: 14, height: 14 },
  initial: { color: '#FFFFFF', fontWeight: 'bold', fontSize: 13 },
  overdue: { position: 'absolute', top: 2, right: 3, width: 7, height: 7, borderRadius: 4, backgroundColor: '#D92533' },
})
