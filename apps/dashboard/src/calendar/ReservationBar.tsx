import React, { useMemo } from 'react'
import { Animated, Image, Platform, Pressable, StyleSheet, View } from 'react-native'
import { Text } from '../Typography'
import { TriangleAlert } from '../ScreenGlyphs'
import type { ImageSourcePropType } from 'react-native'
import Svg, { Defs, Pattern, Rect } from 'react-native-svg'
import { STAY_CHANNEL_COLORS, STAY_CHANNEL_LABELS } from '../../../../shared/stay-channels'
import { allHomesVisual, dueLabelPlace, reservationCorners, stayCaption, type VisibleStay, type BarPart } from '../../../../shared/all-homes-layout'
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
  // Money still to pay is written on the bar's bubbles, so the caption leaves out the total then.
  // A channel's bar is its own colour with white words; a direct stay is the palette's text colour, and a held night its secondary, each with the background's words on it.
  const fill = channel && channel !== 'direct' ? STAY_CHANNEL_COLORS[channel] : channel ? colors.text : colors.secondary
  const foreground = channel && channel !== 'direct' ? colors.on_scrim : colors.background
  // The name is written once, on the bar's widest stretch.
  const named = parts.reduce((widest, part) => part.right - part.left > widest.right - widest.left ? part : widest)
  // An amount written after the caption stands in for the stay's total and status there.
  const inline = (bar.dues ?? []).some(due => { const place = dueLabelPlace(due, parts, named, named, cellWidth); return place && 'right' in place })
  const labels = [name, ...(stay.overbooked && overbooked ? [overbooked] : []), ...(stay.total_label && !stay.dues?.length ? [stay.total_label] : []), ...(stay.status_label && !inline ? [stay.status_label] : [])]
  // The caption follows the pinned home edge on the UI thread until one date before its stretch ends.
  const width = named.right - named.left
  const travel = Math.max(0, width - cellWidth)
  const from = start + named.left - left
  const inset = useMemo(() => travel > 0 ? offset.interpolate({
    inputRange: [from, from + travel], outputRange: [0, travel], extrapolate: 'clamp',
  }) : undefined, [offset, from, travel])
  // A short stretch shows the guest's initial in a circle, never a clipped name; an overbooked stay is marked at every span.
  const { name: fits, mark: withMarks } = stayCaption(width / cellWidth)
  const initial = Array.from(name)[0]?.toLocaleUpperCase()
  return <>{parts.map((part, index) => {
    const { start: startRadius, end: endRadius } = reservationCorners(bar, part)
    const mark = Math.max(12, part.height - 8)
    // Each unpaid stretch is striped where it crosses this part: grey while not yet due, the accent once owed.
    const dues = (bar.dues ?? []).flatMap((due, at) => {
      const from = Math.max(due.left, part.left), to = Math.min(due.right, part.right)
      return to > from ? [{ due, from, to, id: `due-${barKey}-${index}-${at}`, place: dueLabelPlace(due, parts, named, part, cellWidth) }] : []
    })
    // The stay is one control to a keyboard and a screen reader, its first stretch; every stretch opens it.
    // A visible column entering or leaving changes the relative offset of an existing stay.
    // Use its track position so React keeps the DOM and its caption.
    return <Pressable key={Math.round(start + part.left - left)} testID={index ? `stay-${barKey}-${index}` : 'stay-' + barKey}
      {...(index ? { accessible: false, focusable: false, importantForAccessibility: 'no' as const } : { nativeID: 'stay-' + barKey, accessibilityRole: 'button' as const,
        accessibilityLabel: [home, day.label, stay.accessibility_label, stay.overbooked && overbooked].filter(Boolean).join(', '),
        accessibilityHint: [stay.overbooked && overbooked, channel && STAY_CHANNEL_LABELS[channel], stay.total_label, ...(stay.dues ?? []).map(due => due.label), stay.status_label].filter(Boolean).join(', '),
        ...(Platform.OS === 'web' ? { onKeyDown, onBlur } : {}) })}
      onPress={open}
      style={[styles.bar, { left: part.left, width: part.right - part.left, top: part.top, height: part.height, backgroundColor: fill,
        borderTopLeftRadius: startRadius, borderBottomLeftRadius: startRadius,
        borderTopRightRadius: endRadius, borderBottomRightRadius: endRadius }]}>
      {dues.map(({ due, from, to, id }) => <Svg key={id} pointerEvents="none" style={[styles.stripes, { left: from - part.left, width: to - from }]} width={to - from} height={part.height}>
        <Defs><Pattern id={id} patternUnits="userSpaceOnUse" width={stripe.band + stripe.gap} height={stripe.band + stripe.gap} patternTransform="rotate(45)">
          <Rect width={stripe.band} height={stripe.band + stripe.gap} fill={due.owed ? colors.accent : foreground} fillOpacity={due.owed ? stripe.owed : stripe.upcoming} /></Pattern></Defs>
        <Rect width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>)}
      {part === named ? <Animated.View pointerEvents="none" style={[styles.caption, { width }, !fits && styles.initialCaption, inset && { transform: [{ translateX: inset }] }]}>
        {stay.overbooked ? <View testID={`stay-overbooked-${stay.booking_id}`}><TriangleAlert size={12} color={foreground} /></View> : null}
        {!withMarks ? null : channel === 'booking_com' ? <Text style={[styles.initial, { color: foreground }]}>B.</Text>
          : channel ? <Image accessible={false} source={marks[channel]} resizeMode="contain" style={{ width: mark, height: mark, borderRadius: mark / 2 }} /> : null}
        {fits ? <Text testID="calendar-reservation-caption" aria-hidden numberOfLines={1} ellipsizeMode="tail" style={[styles.name, { color: foreground, flexShrink: 1, minWidth: 0 }]}><Text>{name}</Text>{labels.slice(1).map(label => <Text key={label}>{` · ${label}`}</Text>)}</Text>
          : <View testID="calendar-reservation-initial" aria-hidden style={[styles.avatar, { backgroundColor: foreground }]}>
            <Text style={[styles.avatarInitial, { color: fill }]}>{initial}</Text></View>}
        {/* A due from the first night is written after the caption, and moves with it, so the guest's name is shortened rather than covered. */}
        {dues.map(({ due, id, place }) => place && 'right' in place ? <Text key={id} testID={`stay-due-${stay.booking_id}`} numberOfLines={1}
          style={[styles.dueLabel, styles.dueInline, due.owed ? { backgroundColor: colors.accent, color: colors.on_accent } : { backgroundColor: colors.closed_fill, color: colors.text }]}>{due.label}</Text> : null)}
      </Animated.View> : null}
      {dues.map(({ due, id, place }) => place && 'left' in place ? <View key={id} pointerEvents="none" testID={`stay-due-${stay.booking_id}`} style={[styles.due, { left: place.left - part.left }]}>
        <Text numberOfLines={1} style={[styles.dueLabel, due.owed ? { backgroundColor: colors.accent, color: colors.on_accent } : { backgroundColor: colors.closed_fill, color: colors.text }]}>{due.label}</Text>
      </View> : null)}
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
  initial: allHomesVisual.reservationInitial,
  stripes: { position: 'absolute', top: 0 },
  due: allHomesVisual.reservationDue,
  dueLabel: allHomesVisual.reservationDueLabel,
  dueInline: { flexShrink: 0 },
})
const stripe = allHomesVisual.dueStripe
