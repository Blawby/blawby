import React, { useMemo } from 'react'
import { Animated, Image, Platform, Pressable, StyleSheet, View } from 'react-native'
import { Text } from '../Typography'
import { TriangleAlert } from '../ScreenGlyphs'
import type { ImageSourcePropType } from 'react-native'
import { STAY_CHANNEL_COLORS, STAY_CHANNEL_LABELS } from '../../../../shared/stay-channels'
import { allHomesVisual, reservationCorners, type VisibleStay, type BarPart } from '../../../../shared/all-homes-layout'
import { useTextWidth } from '../catalog/DateGrid'
import type { DashboardPresentation } from '../../../../shared/dashboard-presentation'

const marks: Record<'airbnb' | 'vrbo' | 'direct', ImageSourcePropType> = {
  airbnb: require('../../../../public/images/channels/calendar-airbnb.png'),
  vrbo: require('../../../../public/images/channels/calendar-vrbo.png'),
  direct: require('../../../../public/platform/blawby-192.png'),
}

type KeyHandler = NonNullable<React.ComponentProps<typeof Pressable>['onKeyDown']>
export function ReservationBar({ bar, parts, offset, start, cellWidth, home, overbooked, colors, open, onKeyDown, onBlur }: {
  bar: VisibleStay; parts: readonly BarPart[]; offset: Animated.Value; start: number; cellWidth: number
  home: string; overbooked?: string; colors: DashboardPresentation['light']; open: () => void; onKeyDown: KeyHandler; onBlur: () => void
}) {
  const { stay, key: barKey, day, left } = bar
  const channel = stay.channel
  const name = stay.label
  const labels = [name, ...(stay.overbooked && overbooked ? [overbooked] : []), ...(stay.total_label ? [stay.total_label] : []), ...(stay.status_label ? [stay.status_label] : [])]
  // A channel's bar is its own colour with white words; a direct stay is the palette's text colour, and a held night its secondary, each with the background's words on it.
  const fill = channel && channel !== 'direct' ? STAY_CHANNEL_COLORS[channel] : channel ? colors.text : colors.secondary
  const foreground = channel && channel !== 'direct' ? colors.on_scrim : colors.background
  // The name is written once, on the bar's widest stretch.
  const named = parts.reduce((widest, part) => part.right - part.left > widest.right - widest.left ? part : widest)
  // The caption follows the pinned home edge on the UI thread until one date before its stretch ends.
  const width = named.right - named.left
  const travel = Math.max(0, width - cellWidth)
  const from = start + named.left - left
  const inset = useMemo(() => travel > 0 ? offset.interpolate({
    inputRange: [from, from + travel], outputRange: [0, travel], extrapolate: 'clamp',
  }) : undefined, [offset, from, travel])
  // The guest's first name shows whenever the stretch has room for it; a shorter stay shows the initial in a circle, never a clipped name.
  const [probe, nameWidth] = useTextWidth(name, styles.name)
  const marked = Boolean(stay.overbooked) || Boolean(channel)
  const room = width - 2 * allHomesVisual.reservationCaption.paddingHorizontal
  const fits = nameWidth === undefined || nameWidth <= room
  const withMarks = nameWidth === undefined || nameWidth + (marked ? (12 + allHomesVisual.reservationCaption.gap) * (Number(Boolean(stay.overbooked)) + Number(Boolean(channel))) : 0) <= room
  const initial = Array.from(name)[0]?.toLocaleUpperCase()
  return <>{parts.map((part, index) => {
    const { start: startRadius, end: endRadius } = reservationCorners(bar, part)
    // The stay is one control to a keyboard and a screen reader, its first stretch; every stretch opens it.
    // A visible column entering or leaving changes the relative offset of an existing stay.
    // Use its track position so React keeps the DOM and its caption.
    return <Pressable key={Math.round(start + part.left - left)} testID={index ? `stay-${barKey}-${index}` : 'stay-' + barKey}
      {...(index ? { accessible: false, focusable: false, importantForAccessibility: 'no' as const } : { nativeID: 'stay-' + barKey, accessibilityRole: 'button' as const,
        accessibilityLabel: [home, day.label, stay.accessibility_label, stay.overbooked && overbooked].filter(Boolean).join(', '),
        accessibilityHint: [stay.overbooked && overbooked, channel && STAY_CHANNEL_LABELS[channel], stay.total_label, stay.status_label].filter(Boolean).join(', '),
        ...(Platform.OS === 'web' ? { onKeyDown, onBlur } : {}) })}
      onPress={open}
      style={[styles.bar, { left: part.left, width: part.right - part.left, top: part.top, height: part.height, backgroundColor: fill,
        borderTopLeftRadius: startRadius, borderBottomLeftRadius: startRadius,
        borderTopRightRadius: endRadius, borderBottomRightRadius: endRadius }]}>
      {part === named ? <Animated.View pointerEvents="none" style={[styles.caption, { width }, !fits && styles.initialCaption, inset && { transform: [{ translateX: inset }] }]}>
        {probe}
        {withMarks && stay.overbooked ? <View testID={`stay-overbooked-${stay.booking_id}`}><TriangleAlert size={12} color={foreground} /></View> : null}
        {!withMarks ? null : channel === 'booking_com' ? <Text style={[styles.initial, { color: foreground }]}>B.</Text>
          : channel ? <Image accessible={false} source={marks[channel]} resizeMode="contain" style={styles.logo} /> : null}
        {fits ? <Text testID="calendar-reservation-caption" aria-hidden numberOfLines={1} ellipsizeMode="tail" style={[styles.name, { color: foreground, flexShrink: 1, minWidth: 0 }]}><Text>{name}</Text>{labels.slice(1).map(label => <Text key={label}>{` · ${label}`}</Text>)}</Text>
          : <View testID="calendar-reservation-initial" aria-hidden style={[styles.avatar, { backgroundColor: foreground }]}>
            <Text style={[styles.avatarInitial, { color: fill }]}>{initial}</Text></View>}
      </Animated.View> : null}
      {!!stay.owed_minor && index === parts.length - 1 && <View pointerEvents="none" style={[styles.overdue, { backgroundColor: colors.accent, borderColor: foreground }]} />}
    </Pressable>
  })}</>
}

const styles = StyleSheet.create({
  bar: { position: 'absolute', overflow: 'hidden', justifyContent: 'center' },
  caption: allHomesVisual.reservationCaption,
  initialCaption: { justifyContent: 'center', paddingHorizontal: 0 },
  avatar: { width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  avatarInitial: { fontSize: 11, fontWeight: '700' },
  name: allHomesVisual.reservationName,
  logo: { width: 12, height: 12 },
  initial: allHomesVisual.reservationInitial,
  overdue: allHomesVisual.reservationOverdue,
})
