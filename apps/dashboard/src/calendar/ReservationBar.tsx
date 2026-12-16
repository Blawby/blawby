import React, { useMemo, useState } from 'react'
import { Animated, Image, Platform, Pressable, StyleSheet, View } from 'react-native'
import { Text } from '../Typography'
import { TriangleAlert } from '../ScreenGlyphs'
import type { ImageSourcePropType } from 'react-native'
import { STAY_CHANNEL_COLORS, STAY_CHANNEL_LABELS } from '../../../../shared/stay-channels'
import { stayGuestFirstName } from '../../../../shared/bookings'
import { allHomesVisual, reservationCorners, type VisibleStay, type BarPart } from '../../../../shared/all-homes-layout'
import type { DashboardPresentation } from '../../../../shared/dashboard-presentation'

const marks: Record<'airbnb' | 'vrbo' | 'direct', ImageSourcePropType> = {
  airbnb: require('../../../../public/images/channels/calendar-airbnb.png'),
  vrbo: require('../../../../public/images/channels/calendar-vrbo.png'),
  direct: require('../../../../public/platform/blawby-192.png'),
}

type KeyHandler = NonNullable<React.ComponentProps<typeof Pressable>['onKeyDown']>
export function ReservationBar({ bar, parts, offset, start, cellWidth, home, reserved, overbooked, colors, open, onKeyDown, onBlur }: {
  bar: VisibleStay; parts: readonly BarPart[]; offset: Animated.Value; start: number; cellWidth: number
  home: string; reserved: string; overbooked?: string; colors: DashboardPresentation['light']; open: () => void; onKeyDown: KeyHandler; onBlur: () => void
}) {
  const { stay, key: barKey, day, left } = bar
  const channel = stay.channel
  const name = stayGuestFirstName(stay.guest_name) || (channel ? STAY_CHANNEL_LABELS[channel] : reserved)
  const labels = [...(stay.overbooked && overbooked ? [overbooked] : []), name, ...(stay.total_label ? [stay.total_label] : []), ...(stay.status_label ? [stay.status_label] : [])]
  const [widths, measure] = useState<Record<string, number>>({})
  const measuring = Platform.OS === 'web' && labels.some((label, index) => widths[`${index}:${label}`] === undefined)
  // A channel's bar is its own colour with white words; a direct stay is the palette's text colour, and a held night its secondary, each with the background's words on it.
  const fill = channel && channel !== 'direct' ? STAY_CHANNEL_COLORS[channel] : channel ? colors.text : colors.secondary
  const foreground = channel && channel !== 'direct' ? colors.on_scrim : colors.background
  // The name is written once, on the bar's widest stretch.
  const named = parts.reduce((widest, part) => part.right - part.left > widest.right - widest.left ? part : widest)
  // The caption follows the pinned home edge on the UI thread until one date before its stretch ends.
  const width = named.right - named.left
  const lead = (channel ? 18 : 0) + (stay.overbooked ? 16 : 0)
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
    const { start: startRadius, end: endRadius } = reservationCorners(bar, part)
    // The stay is one control to a keyboard and a screen reader, its first stretch; every stretch opens it.
    // A visible column entering or leaving changes the relative offset of an existing stay.
    // Use its track position so React keeps the DOM and its measured caption.
    return <Pressable key={Math.round(start + part.left - left)} testID={index ? `stay-${barKey}-${index}` : 'stay-' + barKey}
      {...(index ? { accessible: false, focusable: false, importantForAccessibility: 'no' as const } : { nativeID: 'stay-' + barKey, accessibilityRole: 'button' as const,
        accessibilityLabel: [home, day.label, stay.guest_name || name, stay.overbooked && overbooked].filter(Boolean).join(', '),
        accessibilityHint: [stay.overbooked && overbooked, channel && STAY_CHANNEL_LABELS[channel], stay.total_label, stay.status_label].filter(Boolean).join(', '),
        ...(Platform.OS === 'web' ? { onKeyDown, onBlur } : {}) })}
      onPress={open}
      style={[styles.bar, { left: part.left, width: part.right - part.left, top: part.top, height: part.height, backgroundColor: fill,
        borderTopLeftRadius: startRadius, borderBottomLeftRadius: startRadius,
        borderTopRightRadius: endRadius, borderBottomRightRadius: endRadius }]}>
      {/* A stay that left on the first visible morning is only its last third of a day: too narrow for a name. */}
      {part === named && width >= 16 + (channel ? 12 : 0) ? <Animated.View pointerEvents="none" style={[styles.caption,
        measuring && styles.openingCaption, inset && { transform: [{ translateX: inset }] }]}>
        {stay.overbooked ? <View testID={`stay-overbooked-${stay.booking_id}`}><TriangleAlert size={12} color={foreground} /></View> : null}
        {channel === 'booking_com' ? <Text style={[styles.initial, { color: foreground }]}>B.</Text>
          : channel ? <Image accessible={false} source={marks[channel]} resizeMode="contain" style={styles.logo} /> : null}
        {caption.map(({ key, label, fits }, at) => <Text key={key} aria-hidden onLayout={({ nativeEvent }) => {
          const measured = Math.ceil(nativeEvent.layout.width)
          measure(current => current[key] === measured ? current : { ...current, [key]: measured })
        }} numberOfLines={1} style={[styles.name, { color: foreground, opacity: measuring || fits ? 1 : 0 }]}>{at ? `· ${label}` : label}</Text>)}
      </Animated.View> : null}
      {!!stay.owed_minor && index === parts.length - 1 && <View pointerEvents="none" style={[styles.overdue, { backgroundColor: colors.accent, borderColor: foreground }]} />}
    </Pressable>
  })}</>
}

const styles = StyleSheet.create({
  bar: { position: 'absolute', overflow: 'hidden', justifyContent: 'center' },
  caption: allHomesVisual.reservationCaption,
  // Use the opening frame's one-line fit until the browser reports the text widths for pinned scrolling.
  openingCaption: allHomesVisual.reservationOpeningCaption,
  name: allHomesVisual.reservationName,
  logo: { width: 12, height: 12 },
  initial: allHomesVisual.reservationInitial,
  overdue: allHomesVisual.reservationOverdue,
})
