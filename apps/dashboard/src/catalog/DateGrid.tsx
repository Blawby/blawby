import React, { memo, useEffect, useRef, useState } from 'react'
import { Image, Pressable, View, type TextStyle } from 'react-native'
import { Text } from '../Typography'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { CatalogInk } from './ink'
import { useLink } from './link'

type Grid = NonNullable<CatalogScreenDocument['date_grid']>
type Stay = NonNullable<Grid['stays']>[number]

/** The width one line of text takes unclipped, measured out of sight; undefined until it has drawn. */
export function useTextWidth(text: string, style: TextStyle): [React.ReactNode, number | undefined] {
  const [measured, setMeasured] = useState<{ text: string; width: number }>()
  const probe = <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none"
    style={{ position: 'absolute', left: 0, top: 0, width: 2000, flexDirection: 'row', opacity: 0 }}>
    <Text numberOfLines={1} style={style} onLayout={event => {
      const width = event.nativeEvent.layout.width
      setMeasured(last => last?.text === text && last.width === width ? last : { text, width })
    }}>{text}</Text>
  </View>
  return [probe, measured?.text === text ? measured.width : undefined]
}

const chipName = { fontSize: 11, fontWeight: '600' as const }

/** A stay's chip: the portrait and the guest's first name where both fit, the name alone where only it fits, else the initial in a circle. */
function StayChip({ stay, ink }: { stay: Stay; ink: CatalogInk }) {
  const [room, setRoom] = useState<number>()
  const [probe, name] = useTextWidth(stay.label, chipName)
  const initial = Array.from(stay.label)[0]?.toLocaleUpperCase()
  // Unmeasured, the chip shows the name as it always has; once measured it shows what fits.
  const space = room === undefined || name === undefined ? Infinity : room - 12 - name
  const portrait = stay.image ? <Image accessible={false} source={{ uri: stay.image }} style={{ width: 16, height: 16, borderRadius: 8 }} />
    : <View style={{ width: 16, height: 16, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.background }}>
      <Text style={{ color: ink.text, fontSize: 9, fontWeight: '600' as const }}>{initial}</Text></View>
  return <View pointerEvents="none" onLayout={event => setRoom(event.nativeEvent.layout.width)}
    style={{ flex: 1, flexDirection: 'row', alignItems: 'center', columnGap: 5, paddingHorizontal: space >= 0 ? 6 : 2, justifyContent: space >= 0 ? 'flex-start' : 'center', overflow: 'hidden' }}>
    {probe}
    {space >= 21 ? portrait : null}
    {space >= 0 ? <Text numberOfLines={1} style={{ ...chipName, flexShrink: 1, lineHeight: 24, color: ink.background }}>{stay.label}</Text> : portrait}
  </View>
}

export const DateGrid = memo(function DateGrid({ grid, ink, go, activeDay, selection, selectedNights, aside, hideTitle, reveal }: {
  grid: Grid; ink: CatalogInk; go(to: string): void; activeDay?: string
  selection?: { selecting: boolean; range: { from: string; to: string } | null; choose(day: string): void }
  selectedNights?: { from: string; to: string }
  aside?: React.ReactNode; hideTitle?: boolean
  /** Scrolls the screen to one of the grid's weeks: the selected nights are kept in sight above the sheet that edits them. */
  reveal?(target: React.ComponentRef<typeof View>): void
}) {
  const link = useLink()
  const [width, setWidth] = useState(0)
  const [availableWidth, setAvailableWidth] = useState(0)
  const hasRail = aside && availableWidth >= 840
  const compact = grid.months.length > 1
  // A year is mini-months, three to a row on a phone as Airbnb's.
  const columns = compact && width > 0 ? width >= 1024 ? 4 : 3 : 1
  const narrow = width < 500
  const measuresWidth = compact || grid.months.some(month => month.days.some(day => day.booking_count))
  const stays = new Map(grid.stays?.map(stay => [stay.id, stay]))
  const spoken = new Set<string>()
  // Each stay is named once, on its widest stretch in the month, and its other stretches continue it unlabelled.
  const named = new Map<string, string>()
  for (const month of grid.months) {
    const widest = new Map<string, number>()
    for (const week of month.weeks ?? []) for (const bar of week.bars) {
      if ((widest.get(bar.id) ?? -1) < bar.right - bar.left) { widest.set(bar.id, bar.right - bar.left); named.set(`${month.key}:${bar.id}`, week.from) }
    }
  }
  const selectedWeek = useRef<React.ComponentRef<typeof View>>(null)
  const revealFrom = selectedNights?.from
  const revealWeek = useRef(reveal)
  revealWeek.current = reveal
  // Once per selection: the host scrolls freely after it.
  useEffect(() => {
    if (!revealFrom) return
    const frame = requestAnimationFrame(() => { if (selectedWeek.current) revealWeek.current?.(selectedWeek.current) })
    return () => cancelAnimationFrame(frame)
  }, [revealFrom])
  const revealed = new Set<string>()
  return <View onLayout={aside ? event => setAvailableWidth(event.nativeEvent.layout.width) : undefined}
    style={{ gap: 24, flexDirection: hasRail ? 'row' : 'column', alignItems: hasRail ? 'flex-start' : 'stretch' }}>
    <View accessibilityLabel={grid.title} role="group" style={{ gap: 16, minWidth: 0, ...(hasRail ? { flex: 1 } : {}) }} onLayout={measuresWidth ? event => setWidth(event.nativeEvent.layout.width) : undefined}>
      {!hideTitle ? <Text accessibilityRole="header" style={{ color: ink.body, fontSize: 20, lineHeight: 28, fontWeight: '600' as const }}>{grid.title}</Text> : null}
      <View style={{ gap: 16, ...(columns > 1 ? { flexDirection: 'row', flexWrap: 'wrap' } : {}) }}>
        {grid.months.map(month => <View key={month.key} testID={`month-${month.key}`} style={{ gap: 3, ...(columns > 1 ? { width: Math.floor((width - (columns - 1) * 16) / columns) } : {}) }}>
          {compact ? <Pressable {...link(month.to, () => go(month.to))} style={{ minHeight: 36, justifyContent: 'center' }}>
            <Text style={{ color: ink.text, fontSize: 14, fontWeight: '600' as const }}>{month.label}</Text>
          </Pressable> : null}
          <View style={{ flexDirection: 'row' }}>
            {grid.weekdays.map((day, index) => <Text key={index} style={{ flex: 1, minWidth: 0, paddingVertical: compact ? 2 : 4, textAlign: 'center',
              color: ink.secondary, fontSize: compact ? 9 : 11, lineHeight: compact ? 12 : 16 }}>{compact ? Array.from(day)[0] : day}</Text>)}
          </View>
          {Array.from({ length: Math.ceil(month.days.length / 7) }, (_, week) => {
            const days = month.days.slice(week * 7, week * 7 + 7)
            const { bars = [], overflow } = month.weeks?.[week] ?? {}
            const barHeight = compact ? 3 : 24
            const secondDetail = days.some(day => day.detail?.includes('\n'))
            const noteHeight = !compact && days.some(day => day.note) ? 42 : 0
            const barTop = compact ? 16 : noteHeight + (days.some(day => day.booking_count) ? 62 : 52) + (secondDetail ? 17 : 0)
            const laneGap = compact ? 2 : 3
            const height = Math.max(compact ? 20 : 76 + noteHeight, barTop + (bars.length ? (1 + Math.max(...bars.map(bar => bar.lane))) * (barHeight + laneGap) : 0) + 1)
            // The week holding the first selected night is the one the screen keeps in sight.
            const holdsSelection = Boolean(revealFrom && !revealed.has(revealFrom) && days.some(day => day.date === revealFrom && day.in_month))
            if (holdsSelection) revealed.add(revealFrom!)
            return <View key={days[0]!.date} ref={holdsSelection ? selectedWeek : undefined}>
              <View style={{ flexDirection: 'row', minHeight: height }}>
                {days.map(day => {
                  const cancelled = new Set(day.cancelled_entry_indexes)
                  const tint = day.in_month ? ink.text : ink.secondary
                  const picked = activeDay === day.date || Boolean(
                    selectedNights && day.date >= selectedNights.from && day.date < selectedNights.to ||
                    selection?.range && day.date >= selection.range.from && day.date <= selection.range.to)
                  const selectable = Boolean(day.to && day.selectable !== false)
                  const open = day.to ? link(day.to, () => go(day.to!)) : {}
                  return <View key={day.date} testID={`day-${day.date}`} style={{ width: `${100 / 7}%`, paddingHorizontal: compact ? 0 : 2 }}>
                    <Pressable accessibilityLabel={day.accessibility_label} aria-selected={day.today || picked}
                      disabled={selection?.selecting ? !selectable : !day.to}
                      {...(selection?.selecting ? { accessibilityRole: 'button' as const, onPress: () => selection.choose(day.date) } : open)}
                      style={({ hovered }: { hovered?: boolean }) => ({ flex: 1, minHeight: height, minWidth: 0, overflow: 'hidden', alignItems: 'center',
                        paddingTop: compact ? 1 : 4, paddingHorizontal: compact || day.booking_count ? 0 : 2, borderWidth: compact && !picked ? 0 : 1, borderRadius: compact ? 3 : 6, borderColor: picked ? ink.accent : ink.border,
                        backgroundColor: picked ? ink.today_fill : day.unavailable ? ink.closed_fill : hovered && day.to ? ink.muted : undefined })}>
                      <View style={{ minWidth: compact ? 14 : 24, height: compact ? 14 : 24, borderRadius: 12, paddingHorizontal: compact ? 0 : 2,
                        alignItems: 'center', justifyContent: 'center', backgroundColor: day.today ? ink.accent : undefined }}>
                        <Text style={{ color: day.today ? ink.on_scrim : tint, fontSize: compact ? 9 : 14, fontWeight: day.today ? '600' as const : '400' as const,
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
                  const firstSegment = !spoken.has(stay.id)
                  spoken.add(stay.id)
                  const barStyle = { position: 'absolute' as const, left: `${left * 100 / 7}%` as const, width: `${(right - left) * 100 / 7}%` as const,
                    top: barTop + lane * (barHeight + laneGap), height: barHeight, overflow: 'hidden' as const,
                    backgroundColor: compact ? ink.accent : ink.text, borderTopLeftRadius: begins ? 8 : 0, borderBottomLeftRadius: begins ? 8 : 0,
                    borderTopRightRadius: ends ? 8 : 0, borderBottomRightRadius: ends ? 8 : 0 }
                  if (compact || selection?.selecting) return <View key={stay.id} style={barStyle} pointerEvents="none" aria-hidden />
                  const caption = named.get(`${month.key}:${stay.id}`) === days[0]!.date ? <StayChip stay={stay} ink={ink} /> : null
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
})
