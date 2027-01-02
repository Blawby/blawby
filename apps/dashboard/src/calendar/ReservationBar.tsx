import React, { useMemo } from 'react'
import { Animated, Image, Platform, Pressable, StyleSheet, View } from 'react-native'
import { Text } from '../Typography'
import { AirbnbMark, CircleAlert, Clock, DirectMark, TriangleAlert, Users } from '../ScreenGlyphs'
import { STAY_CHANNEL_LABELS, STAY_CHANNEL_MARKS, type StayChannel } from '../../../../shared/stay-channels'
import { allHomesVisual, barStretches, reservationCorners, stayPaymentWords, type BarStretch, type VisibleStay } from '../../../../shared/all-homes-layout'
import type { DashboardPresentation } from '../../../../shared/dashboard-presentation'
import type { HomeCalendarViewport } from '../../../../shared/home-calendar-viewport'

const visual = allHomesVisual.reservation

type Colors = DashboardPresentation['light']
/** The dates on screen, on the scrolled track: how far it is scrolled, a date's width and the dates' width. */
type Viewport = { offset: Animated.Value; cellWidth: number; bodyWidth: number }
type KeyHandler = NonNullable<React.ComponentProps<typeof Pressable>['onKeyDown']>
export function ReservationBar({ bar, viewport, start, scale, home, labels, dayLabel, colors, open, onKeyDown, onBlur }: {
  bar: VisibleStay; viewport: Viewport; start: number; scale: number
  home: string; labels: HomeCalendarViewport['labels']; dayLabel: (date: string) => string; colors: Colors; open: () => void; onKeyDown: KeyHandler; onBlur: () => void
}) {
  const { stay, key: barKey, day } = bar
  const overbooked = stay.overbooked && labels.overbooked
  const stretches = useMemo(() => barStretches(bar, scale, viewport.bodyWidth), [bar, scale, viewport.bodyWidth])
  const hintId = 'stay-hint-' + barKey
  const hint = [overbooked, stay.channel && STAY_CHANNEL_LABELS[stay.channel], stay.guest_count_label, stay.total_label,
    ...stayPaymentWords(stay, labels.payment_states, dayLabel), ...(stay.dues ?? []).map(due => due.label), stay.status_label].filter(Boolean).join(', ')
  return <>{bar.parts.map((part, index) => {
    const { start: startRadius, end: endRadius } = reservationCorners(bar, part)
    // The stay is one control to a keyboard and a screen reader, its first part; every part opens it.
    return <Pressable key={index} testID={index ? `stay-${barKey}-${index}` : 'stay-' + barKey}
      {...(index ? { accessible: false, focusable: false, importantForAccessibility: 'no' as const } : { nativeID: 'stay-' + barKey, accessibilityRole: 'button' as const,
        accessibilityLabel: [home, day.label, stay.accessibility_label, overbooked].filter(Boolean).join(', '),
        // The browser reads a description from an element; React Native Web has no hint of its own.
        ...(Platform.OS === 'web' ? { 'aria-describedby': hintId, onKeyDown, onBlur } : { accessibilityHint: hint }) })}
      onPress={open}
      style={[styles.bar, { left: part.left, width: part.right - part.left, top: part.top, height: part.height,
        borderTopLeftRadius: startRadius, borderBottomLeftRadius: startRadius,
        borderTopRightRadius: endRadius, borderBottomRightRadius: endRadius }]}>
      {stretches[index]!.map((stretch, at) => <Stretch key={at} stretch={stretch} stay={stay} left={stretch.left - part.left} start={start + stretch.left - bar.left}
        viewport={viewport} colors={colors} />)}
      {!index && Platform.OS === 'web' ? <Text nativeID={hintId} style={styles.hint}>{hint}</Text> : null}
    </Pressable>
  })}</>
}

function Stretch({ stretch, stay, left, start, viewport: { offset, cellWidth, bodyWidth }, colors }: {
  stretch: BarStretch; stay: VisibleStay['stay']; left: number; start: number; viewport: Viewport; colors: Colors
}) {
  const { state, amount, anatomy, room, amountWidth } = stretch
  const width = stretch.right - stretch.left
  const fill = colors[`bar_${state}_fill`], ink = colors[`bar_${state}_ink`]
  const end = start + width
  // An item with `needed` on screen, from the scroll that brings that much of its stretch in at the right to the one that leaves no more at the left.
  const whileRoom = (needed: number, shown: number, hidden: number) => offset.interpolate({
    inputRange: [start + needed - bodyWidth - 1, start + needed - bodyWidth, end - needed, end - needed + 1], outputRange: [hidden, shown, shown, hidden], extrapolate: 'clamp',
  })
  // The caption follows the pinned home edge on the UI thread until one date before its stretch ends, or until it meets the status icon there.
  const run = anatomy.name && !anatomy.alone ? Math.max(0, width - Math.max(cellWidth, anatomy.status ? room.status : 0)) : 0
  const caption = useMemo(() => run > 0 ? offset.interpolate({
    inputRange: [start, start + run], outputRange: [0, run], extrapolate: 'clamp',
  }) : undefined, [offset, start, run])
  // The payment follows the last date on screen the same way until it meets the caption. With no room on screen for both, the name stays, the amount
  // goes and the status icon takes its place.
  const travel = anatomy.status && !anatomy.alone ? width - room.status : 0
  const payment = useMemo(() => travel > 0 ? Animated.add(offset.interpolate({
    inputRange: [end - bodyWidth - travel, end - bodyWidth], outputRange: [-travel, 0], extrapolate: 'clamp',
  }), amountWidth ? whileRoom(room.amount, 0, amountWidth) : 0) : undefined, [offset, start, end, bodyWidth, travel, room.amount, amountWidth])
  const priced = useMemo(() => anatomy.amount ? whileRoom(room.amount, 1, 0) : undefined, [offset, start, end, bodyWidth, room.amount, anatomy.amount])
  const counted = useMemo(() => anatomy.guests ? whileRoom(room.guests, 1, 0) : undefined, [offset, start, end, bodyWidth, room.guests, anatomy.guests])
  return <View pointerEvents="none" style={[styles.stretch, { left, width, backgroundColor: fill }, anatomy.alone && styles.alone]}>
    {anatomy.name || anatomy.alert ? <Animated.View style={[styles.caption, anatomy.alone ? undefined : styles.leading, caption && { transform: [{ translateX: caption }] }]}>
      {anatomy.alert ? <View testID={`stay-overbooked-${stay.booking_id}`}><TriangleAlert size={visual.icon} color={ink} /></View> : null}
      {anatomy.mark ? <ChannelMark channel={stay.channel!} ink={ink} /> : null}
      {anatomy.name === 'name' ? <Text testID="calendar-reservation-caption" aria-hidden numberOfLines={1} ellipsizeMode="tail" style={[styles.name, { color: ink }]}>{stay.label}</Text>
        : anatomy.name ? <View testID="calendar-reservation-initial" aria-hidden style={[styles.avatar, { backgroundColor: ink }]}>
          <Text style={[styles.avatarInitial, { color: fill }]}>{Array.from(stay.label)[0]?.toLocaleUpperCase()}</Text></View> : null}
      {anatomy.guests ? <Animated.View testID={`stay-guests-${stay.booking_id}`} aria-hidden style={[styles.pair, { opacity: counted }]}><Users size={visual.icon} color={ink} />
        <Text style={[styles.figure, { color: ink }]}>{stay.adults + stay.children}</Text></Animated.View> : null}
    </Animated.View> : null}
    {/* The payment has its bar's ground: the end of a longer name goes under it. */}
    {anatomy.status ? <Animated.View testID={`stay-due-${stay.booking_id}`} aria-hidden style={[styles.pair, !anatomy.alone && [styles.payment, { backgroundColor: fill }], payment && { transform: [{ translateX: payment }] }]}>
      {state === 'overdue' ? <CircleAlert size={visual.icon} color={ink} /> : <Clock size={visual.icon} color={ink} />}
      {anatomy.amount ? <Animated.View style={{ opacity: priced }}><Text numberOfLines={1} style={[styles.figure, { color: ink }]}>{amount}</Text></Animated.View> : null}
    </Animated.View> : null}
  </View>
}

function ChannelMark({ channel, ink }: { channel: StayChannel; ink: string }) {
  const mark = STAY_CHANNEL_MARKS[channel]
  if ('letters' in mark) return <Text style={[styles.letter, { color: ink }]}>{mark.letters}</Text>
  // The app bundles the one channel picture, so it draws without a request; the opening frame names the same file by its path.
  if ('picture' in mark) return <Image accessible={false} source={require('../../../../public/images/channels/calendar-vrbo.png')} resizeMode="contain" style={styles.mark} />
  const Mark = channel === 'airbnb' ? AirbnbMark : DirectMark
  return <Mark size={visual.mark} color={ink} fill={ink} strokeWidth={0} />
}

const styles = StyleSheet.create({
  bar: { position: 'absolute', overflow: 'hidden' },
  stretch: { position: 'absolute', top: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', overflow: 'hidden' },
  alone: { justifyContent: 'center' },
  caption: { flexDirection: 'row', alignItems: 'center', gap: visual.gap },
  leading: { flexShrink: 1, minWidth: 0, paddingLeft: visual.padding },
  pair: { flexDirection: 'row', alignItems: 'center', gap: visual.gap, flexShrink: 0 },
  payment: { alignSelf: 'stretch', marginLeft: 'auto', paddingLeft: visual.gap, paddingRight: visual.padding },
  mark: { width: visual.mark, height: visual.mark, borderRadius: visual.mark / 2 },
  letter: { width: visual.mark, textAlign: 'center', fontSize: 13, fontWeight: '700' },
  avatar: { width: visual.initial, height: visual.initial, borderRadius: visual.initial / 2, alignItems: 'center', justifyContent: 'center' },
  avatarInitial: { fontSize: 11, fontWeight: '700' },
  name: { ...visual.name, flexShrink: 1, minWidth: 0 },
  figure: visual.figure,
  hint: { display: 'none' },
})
