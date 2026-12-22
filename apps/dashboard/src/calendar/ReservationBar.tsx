import React, { useMemo } from 'react'
import { Animated, Image, Platform, Pressable, StyleSheet, View } from 'react-native'
import { Text } from '../Typography'
import { AirbnbMark, Clock, TriangleAlert, Users } from '../ScreenGlyphs'
import type { ImageSourcePropType } from 'react-native'
import { STAY_CHANNEL_LABELS, type StayChannel } from '../../../../shared/stay-channels'
import { allHomesVisual, barStretches, reservationCorners, stayPaymentStates, type BarStretch, type VisibleStay } from '../../../../shared/all-homes-layout'
import type { DashboardPresentation } from '../../../../shared/dashboard-presentation'
import type { HomeCalendarViewport } from '../../../../shared/home-calendar-viewport'

const marks: Record<'vrbo' | 'direct', ImageSourcePropType> = {
  vrbo: require('../../../../public/images/channels/calendar-vrbo.png'),
  direct: require('../../../../public/platform/blawby-192.png'),
}
const visual = allHomesVisual.reservation

type Colors = DashboardPresentation['light']
/** The dates on screen, on the scrolled track: how far it is scrolled, a date's width, the dates' width, and where the last drawn date ends in the row. */
type Viewport = { offset: Animated.Value; cellWidth: number; bodyWidth: number; end: number }
type KeyHandler = NonNullable<React.ComponentProps<typeof Pressable>['onKeyDown']>
export function ReservationBar({ bar, viewport, start, scale, home, labels, colors, open, onKeyDown, onBlur }: {
  bar: VisibleStay; viewport: Viewport; start: number; scale: number
  home: string; labels: HomeCalendarViewport['labels']; colors: Colors; open: () => void; onKeyDown: KeyHandler; onBlur: () => void
}) {
  const { stay, key: barKey, day } = bar
  const overbooked = stay.overbooked && labels.overbooked
  const stretches = useMemo(() => barStretches(bar, scale), [bar, scale])
  const hintId = 'stay-hint-' + barKey
  const hint = [overbooked, stay.channel && STAY_CHANNEL_LABELS[stay.channel], stay.guest_count_label, stay.total_label,
    ...stayPaymentStates(stay).map(state => labels.payment_states[state]), ...(stay.dues ?? []).map(due => due.label), stay.status_label].filter(Boolean).join(', ')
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

function Stretch({ stretch, stay, left, start, viewport: { offset, cellWidth, bodyWidth, end }, colors }: {
  stretch: BarStretch; stay: VisibleStay['stay']; left: number; start: number; viewport: Viewport; colors: Colors
}) {
  const { state, amount, anatomy, travel } = stretch
  const width = stretch.right - stretch.left
  const fill = colors[`bar_${state}_fill`], ink = colors[`bar_${state}_ink`]
  // The caption follows the pinned home edge on the UI thread until one date before its stretch ends.
  const run = anatomy.name && !anatomy.alone ? Math.max(0, width - cellWidth) : 0
  const caption = useMemo(() => run > 0 ? offset.interpolate({
    inputRange: [start, start + run], outputRange: [0, run], extrapolate: 'clamp',
  }) : undefined, [offset, start, run])
  // The payment follows the last date on screen the same way. Only a stretch that reaches the last drawn date can end past it.
  const back = stretch.right > end - cellWidth ? travel : 0
  const last = start + width - bodyWidth
  const payment = useMemo(() => back > 0 ? offset.interpolate({
    inputRange: [last - back, last], outputRange: [-back, 0], extrapolate: 'clamp',
  }) : undefined, [offset, last, back])
  return <View pointerEvents="none" style={[styles.stretch, { left, width, backgroundColor: fill }, anatomy.alone && styles.alone]}>
    {anatomy.name || anatomy.alert ? <Animated.View style={[styles.caption, anatomy.alone ? undefined : styles.leading, caption && { transform: [{ translateX: caption }] }]}>
      {anatomy.alert ? <View testID={`stay-overbooked-${stay.booking_id}`}><TriangleAlert size={visual.icon} color={ink} /></View> : null}
      {anatomy.mark ? <ChannelMark channel={stay.channel!} ink={ink} /> : null}
      {anatomy.name === 'name' ? <Text testID="calendar-reservation-caption" aria-hidden numberOfLines={1} ellipsizeMode="tail" style={[styles.name, { color: ink }]}>{stay.label}</Text>
        : anatomy.name ? <View testID="calendar-reservation-initial" aria-hidden style={[styles.avatar, { backgroundColor: ink }]}>
          <Text style={[styles.avatarInitial, { color: fill }]}>{Array.from(stay.label)[0]?.toLocaleUpperCase()}</Text></View> : null}
      {anatomy.guests ? <View testID={`stay-guests-${stay.booking_id}`} aria-hidden style={styles.pair}><Users size={visual.icon} color={ink} />
        <Text style={[styles.figure, { color: ink }]}>{stay.adults + stay.children}</Text></View> : null}
    </Animated.View> : null}
    {/* The payment has its bar's ground, so a caption scrolled as far as it goes under it. */}
    {anatomy.status ? <Animated.View testID={`stay-due-${stay.booking_id}`} aria-hidden style={[styles.pair, !anatomy.alone && [styles.payment, { backgroundColor: fill }], payment && { transform: [{ translateX: payment }] }]}>
      {state === 'overdue' ? <TriangleAlert size={visual.icon} color={ink} /> : <Clock size={visual.icon} color={ink} />}
      {anatomy.amount ? <Text numberOfLines={1} style={[styles.figure, { color: ink }]}>{amount}</Text> : null}
    </Animated.View> : null}
  </View>
}

function ChannelMark({ channel, ink }: { channel: StayChannel; ink: string }) {
  if (channel === 'booking_com') return <Text style={[styles.letter, { color: ink }]}>B.</Text>
  if (channel === 'airbnb') return <AirbnbMark size={visual.mark} color={ink} fill={ink} strokeWidth={0} />
  return <Image accessible={false} source={marks[channel]} resizeMode="contain" style={styles.mark} />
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
