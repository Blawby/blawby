import React, { useState } from 'react'
import { Image, Pressable, View } from 'react-native'
import { Text } from '../Typography'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { CatalogInk } from './ink'
import { useLink } from './link'

type Grid = NonNullable<CatalogScreenDocument['date_grid']>

export function DateGrid({ grid, ink, go, activeDay, selection, selectedNights, aside, hideTitle }: {
  grid: Grid; ink: CatalogInk; go(to: string): void; activeDay?: string
  selection?: { selecting: boolean; range: { from: string; to: string } | null; choose(day: string): void }
  selectedNights?: { from: string; to: string }
  aside?: React.ReactNode; hideTitle?: boolean
}) {
  const link = useLink()
  const [captionWidths, setCaptionWidths] = useState<Record<string, number>>({})
  const [nameWidths, setNameWidths] = useState<Record<string, number>>({})
  const [width, setWidth] = useState(0)
  const [availableWidth, setAvailableWidth] = useState(0)
  const hasRail = aside && availableWidth >= 840
  const compact = grid.months.length > 1
  const columns = compact ? width >= 768 ? 3 : width >= 500 ? 2 : 1 : 1
  const narrow = width < 500
  const stays = new Map(grid.stays?.map(stay => [stay.id, stay]))
  const spoken = new Set<string>()
  return <View onLayout={aside ? event => setAvailableWidth(event.nativeEvent.layout.width) : undefined}
    style={{ gap: 24, flexDirection: hasRail ? 'row' : 'column', alignItems: hasRail ? 'flex-start' : 'stretch' }}>
    <View accessibilityLabel={grid.title} role="group" style={{ gap: 16, minWidth: 0, ...(hasRail ? { flex: 1 } : {}) }} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      {!hideTitle ? <Text accessibilityRole="header" style={{ color: ink.body, fontSize: 20, lineHeight: 28, fontWeight: '600' as const }}>{grid.title}</Text> : null}
      <View style={{ gap: 16, ...(columns > 1 ? { flexDirection: 'row', flexWrap: 'wrap' } : {}) }}>
        {grid.months.map(month => <View key={month.key} testID={`month-${month.key}`} style={{ gap: 3, ...(columns > 1 ? { width: Math.floor((width - (columns - 1) * 16) / columns) } : {}) }}>
          {compact ? <Pressable {...link(month.to, () => go(month.to))} style={{ minHeight: 36, justifyContent: 'center' }}>
            <Text style={{ color: ink.text, fontSize: 14, fontWeight: '600' as const }}>{month.label}</Text>
          </Pressable> : null}
          <View style={{ flexDirection: 'row' }}>
            {grid.weekdays.map((day, index) => <Text key={index} style={{ flex: 1, minWidth: 0, paddingVertical: 4, textAlign: 'center',
              color: ink.secondary, fontSize: 11, lineHeight: 16 }}>{day}</Text>)}
          </View>
          {Array.from({ length: Math.ceil(month.days.length / 7) }, (_, week) => {
            const days = month.days.slice(week * 7, week * 7 + 7)
            const { bars = [], overflow } = month.weeks?.[week] ?? {}
            const barHeight = compact ? 4 : 24
            const secondDetail = days.some(day => day.detail?.includes('\n'))
            const noteHeight = !compact && days.some(day => day.note) ? 42 : 0
            const barTop = compact ? 21 : noteHeight + (days.some(day => day.booking_count) ? 62 : 52) + (secondDetail ? 17 : 0)
            const laneGap = compact ? 2 : 3
            const height = Math.max(compact ? 28 : 76 + noteHeight, barTop + (bars.length ? (1 + Math.max(...bars.map(bar => bar.lane))) * (barHeight + laneGap) : 0) + 1)
            return <View key={days[0]!.date}>
              <View style={{ flexDirection: 'row', minHeight: height }}>
                {days.map(day => {
                  const cancelled = new Set(day.cancelled_entry_indexes)
                  const tint = day.in_month ? ink.text : ink.secondary
                  const picked = activeDay === day.date || Boolean(
                    selectedNights && day.date >= selectedNights.from && day.date < selectedNights.to ||
                    selection?.range && day.date >= selection.range.from && day.date <= selection.range.to)
                  const selectable = Boolean(day.to && day.selectable !== false)
                  const open = day.to ? link(day.to, () => go(day.to!)) : {}
                  return <View key={day.date} testID={`day-${day.date}`} style={{ width: `${100 / 7}%`, paddingHorizontal: compact ? 1 : 2 }}>
                    <Pressable accessibilityLabel={day.accessibility_label} aria-selected={day.today || picked}
                      disabled={selection?.selecting ? !selectable : !day.to}
                      {...(selection?.selecting ? { accessibilityRole: 'button' as const, onPress: () => selection.choose(day.date) } : open)}
                      style={({ hovered }: { hovered?: boolean }) => ({ flex: 1, minHeight: height, minWidth: 0, overflow: 'hidden', alignItems: 'center',
                        paddingTop: compact ? 1 : 4, paddingHorizontal: !compact && day.booking_count ? 0 : 2, borderWidth: 1, borderRadius: 6, borderColor: picked ? ink.accent : ink.border,
                        backgroundColor: picked ? ink.today_fill : day.unavailable ? ink.closed_fill : hovered && day.to ? ink.muted : undefined })}>
                      <View style={{ minWidth: compact ? 18 : 24, height: compact ? 18 : 24, borderRadius: 12, paddingHorizontal: 2,
                        alignItems: 'center', justifyContent: 'center', backgroundColor: day.today ? ink.accent : undefined }}>
                        <Text style={{ color: day.today ? ink.on_scrim : tint, fontSize: compact ? 10 : 14, fontWeight: day.today ? '600' as const : '400' as const,
                          textDecorationLine: day.unavailable ? 'line-through' : 'none' }}>{day.label}</Text>
                      </View>
                      {!compact && day.detail ? <Text numberOfLines={day.detail.includes('\n') ? 2 : 1} adjustsFontSizeToFit minimumFontScale={0.8}
                        style={{ color: ink.secondary, fontSize: 11, lineHeight: 17, maxWidth: '100%', fontVariant: ['tabular-nums'],
                          textDecorationLine: day.unavailable ? 'line-through' : 'none' }}>{day.detail}</Text> : null}
                      {!compact && day.note ? <Text numberOfLines={3} style={{ color: ink.secondary, fontSize: narrow ? 9 : 11, lineHeight: narrow ? 12 : 14, maxWidth: '100%', textAlign: 'center' }}>{day.note}</Text> : null}
                      {!compact && day.booking_count ? <View aria-hidden style={{ alignItems: 'center', maxWidth: '100%' }}>
                        <Text style={{ color: ink.secondary, fontSize: 11, lineHeight: 14, fontVariant: ['tabular-nums'] }}>{day.booking_count.value}</Text>
                        <Text numberOfLines={2} style={{ color: ink.secondary, fontSize: narrow ? 8 : 11, letterSpacing: narrow ? -0.5 : 0,
                          lineHeight: 13, maxWidth: '100%', textAlign: 'center' }}>{day.booking_count.noun}</Text>
                      </View> : null}
                      {!compact && !day.detail && !day.booking_count && day.entries.length && !stays.size ? <Text numberOfLines={1} style={{ color: ink.secondary, fontSize: 11, lineHeight: 17, maxWidth: '100%' }}>{day.entries[0]}</Text> : null}
                      {!compact && cancelled.size ? <View aria-hidden style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 2 }}>
                        {Array.from({ length: day.entries.length + cancelled.size }, (_, index) =>
                          <View key={index} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: cancelled.has(index) ? ink.border : ink.accent }} />)}
                      </View> : null}
                      {compact && day.entries.length && !stays.size ? <View aria-hidden style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: ink.accent }} /> : null}
                    </Pressable>
                  </View>
                })}
                {bars.map(({ id, begins, ends, left, right, lane }) => {
                  const stay = stays.get(id)!
                  const captionKey = `${month.key}:${week}:${id}:${left}:${right}`
                  const firstSegment = !spoken.has(stay.id)
                  spoken.add(stay.id)
                  const barStyle = { position: 'absolute' as const, left: `${left * 100 / 7}%` as const, width: `${(right - left) * 100 / 7}%` as const,
                    top: barTop + lane * (barHeight + laneGap), height: barHeight, overflow: 'hidden' as const,
                    backgroundColor: compact ? ink.accent : ink.text, borderTopLeftRadius: begins ? 8 : 0, borderBottomLeftRadius: begins ? 8 : 0,
                    borderTopRightRadius: ends ? 8 : 0, borderBottomRightRadius: ends ? 8 : 0 }
                  if (compact || selection?.selecting) return <View key={stay.id} style={barStyle} pointerEvents="none" aria-hidden />
                  const caption = <View pointerEvents="none" style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 6 }}>
                    {stay.image ? <Image accessible={false} source={{ uri: stay.image }} style={{ width: 16, height: 16, borderRadius: 8 }} />
                      : <View style={{ width: 16, height: 16, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.background }}>
                        <Text style={{ color: ink.text, fontSize: 9, fontWeight: '600' as const }}>{Array.from(stay.label)[0]?.toLocaleUpperCase()}</Text></View>}
                    <View style={{ flex: 1, minWidth: 0, flexDirection: 'row' }} onLayout={({ nativeEvent }) => setCaptionWidths(current => current[captionKey] === nativeEvent.layout.width ? current : { ...current, [captionKey]: nativeEvent.layout.width })}><Text onLayout={({ nativeEvent }) => {
                      const measured = nativeEvent.layout.width
                      setNameWidths(current => current[stay.label] === measured ? current : { ...current, [stay.label]: measured })
                    }} numberOfLines={1} style={{ flexShrink: 0, opacity: (nameWidths[stay.label] ?? Infinity) <= (captionWidths[captionKey] ?? 0) ? 1 : 0, color: ink.background, fontSize: 11, fontWeight: '600' as const, alignSelf: 'flex-start' }}>{stay.label}</Text></View>
                  </View>
                  return stay.to ? <Pressable key={stay.id} style={barStyle} accessibilityLabel={stay.accessibility_label}
                    accessible={firstSegment} focusable={firstSegment} importantForAccessibility={firstSegment ? 'yes' : 'no'}
                    {...link(stay.to, () => go(stay.to!))}>{caption}</Pressable>
                    : <View key={stay.id} style={barStyle} accessible={firstSegment} accessibilityLabel={stay.accessibility_label}>{caption}</View>
                })}
              </View>
              {overflow ? <Pressable {...link(overflow.to, () => go(overflow.to))} accessibilityLabel={overflow.accessibility_label}
                style={({ hovered }: { hovered?: boolean }) => ({ alignSelf: 'flex-start', minHeight: 36, justifyContent: 'center', paddingHorizontal: 10,
                  borderRadius: 8, backgroundColor: hovered ? ink.muted : undefined })}>
                <Text style={{ color: ink.text, fontSize: 12, fontWeight: '600' as const }}>{overflow.label}</Text>
              </Pressable> : null}
            </View>
          })}
        </View>)}
      </View>
    </View>
    {aside && <View style={hasRail ? { width: 240 } : undefined}>{aside}</View>}
  </View>
}
