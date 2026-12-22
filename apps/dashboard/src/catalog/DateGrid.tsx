import React, { memo, useContext, useEffect, useRef, useState } from 'react'
import { Image, Pressable, useWindowDimensions, View } from 'react-native'
import { SheetCover } from '../SaveBar'
import { stayCaption } from '../../../../shared/all-homes-layout'
import { markedToday, yearColumns, yearDayAddress, yearDayLabel, yearMonthDays, yearVisual } from '../../../../shared/year-calendar'
import { Figure, Text } from '../Typography'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { CatalogInk } from './ink'
import { useLink } from './link'

type Grid = NonNullable<CatalogScreenDocument['date_grid']>
type Year = NonNullable<CatalogScreenDocument['year_grid']>
type Stay = NonNullable<Grid['stays']>[number]

const chipName = { fontSize: 11, fontWeight: '600' as const }
const chipPadding = 6

/**
 * A stretch of a stay's bar in one week: the guest's first name at its start, clipped by the bar, with the portrait from three days (the shared rule);
 * the portrait or initial alone only where the stretch cannot hold three characters of the name.
 */
function StayChip({ stay, ink, days, width }: { stay: Stay; ink: CatalogInk; days: number; width: number }) {
  const name = width - 2 * chipPadding >= 3 * chipName.fontSize * 0.6
  const { mark } = stayCaption(days)
  const portrait = stay.image ? <Image accessible={false} source={{ uri: stay.image }} style={{ width: 16, height: 16, borderRadius: 8 }} />
    : <View style={{ width: 16, height: 16, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.background }}>
      <Text style={{ color: ink.text, fontSize: 9, fontWeight: '600' as const }}>{Array.from(stay.label)[0]?.toLocaleUpperCase()}</Text></View>
  return <View pointerEvents="none" style={{ flex: 1, flexDirection: 'row', alignItems: 'center', columnGap: 5, paddingHorizontal: name ? chipPadding : 2, justifyContent: name ? 'flex-start' : 'center', overflow: 'hidden' }}>
    {mark ? portrait : null}
    {name ? <Text numberOfLines={1} style={{ ...chipName, flexShrink: 1, lineHeight: 24, color: ink.background }}>{stay.label}</Text> : portrait}
  </View>
}

/** A year's mini-months: each day's number, a line under it when it is booked, and its address from the document's `day_to`. */
function YearMonths({ year, ink, go, activeDay }: { year: Year; ink: CatalogInk; go(to: string): void; activeDay?: string }) {
  const link = useLink()
  const columns = yearColumns(useWindowDimensions().width)
  const today = markedToday(year.today)
  const { day: cell, booked: line, scheduled: dot } = yearVisual
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: yearVisual.monthGap, marginHorizontal: -yearVisual.monthGutter }}>
    {year.months.map(month => <View key={month.key} testID={`month-${month.key}`} style={{ width: `${100 / columns}%`, paddingHorizontal: yearVisual.monthGutter, gap: yearVisual.monthRowGap }}>
      <Pressable {...link(month.to, () => go(month.to))} style={{ minHeight: yearVisual.monthLabel.minHeight, justifyContent: 'center' }}>
        <Text style={{ color: ink.text, fontSize: yearVisual.monthLabel.fontSize, fontWeight: yearVisual.monthLabel.fontWeight }}>{month.label}</Text>
      </Pressable>
      <View style={{ flexDirection: 'row' }}>
        {year.weekdays.map((day, index) => <Text key={index} aria-hidden style={{ flex: 1, minWidth: 0, textAlign: 'center', color: ink.secondary, ...yearVisual.weekday }}>{day}</Text>)}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        {yearMonthDays(month).map(day => {
          const to = yearDayAddress(year.day_to, day.date)
          const marked = day.in_month && day.date === today
          const picked = day.in_month && day.date === activeDay
          return <Pressable key={day.date} testID={`day-${day.date}`} accessibilityLabel={yearDayLabel(day.date, year.locale, day, year.labels)}
            aria-current={picked ? 'page' : marked ? 'date' : undefined}
            {...link(to, () => go(to))}
            style={({ hovered }: { hovered?: boolean }) => ({ width: `${100 / 7}%`, height: cell.height, alignItems: 'center', borderRadius: cell.cellRadius,
              borderWidth: picked ? 1 : 0, borderColor: ink.accent, backgroundColor: picked ? ink.today_fill : day.unavailable ? ink.closed_fill : hovered ? ink.muted : undefined })}>
            <View style={{ width: cell.number, height: cell.number, borderRadius: cell.radius, alignItems: 'center', justifyContent: 'center', backgroundColor: marked ? ink.accent : undefined }}>
              <Text style={{ color: marked ? ink.on_scrim : day.in_month ? ink.text : ink.secondary, fontSize: cell.fontSize, fontWeight: marked ? '600' as const : '400' as const,
                textDecorationLine: day.unavailable ? 'line-through' : 'none' }}>{day.number}</Text>
            </View>
            {day.booked ? <View aria-hidden style={{ position: 'absolute', left: 0, right: 0, top: line.top, height: line.height, backgroundColor: ink.accent }} />
              : day.scheduled ? <View aria-hidden style={{ position: 'absolute', top: dot.top, width: dot.size, height: dot.size, borderRadius: dot.size / 2, backgroundColor: ink.accent }} /> : null}
          </Pressable>
        })}
      </View>
    </View>)}
  </View>
}

export const DateGrid = memo(function DateGrid({ grid, year, ink, go, activeDay, selection, selectedNights, aside, hideTitle, reveal }: {
  grid?: Grid; year?: Year; ink: CatalogInk; go(to: string, day?: string): void; activeDay?: string
  selection?: { selecting: boolean; range: { from: string; to: string } | null; choose(day: string): void }
  selectedNights?: { from: string; to: string }
  aside?: React.ReactNode; hideTitle?: boolean
  /** Scrolls the screen so the selected nights, from their first week to their last, sit in the space the sheet over the screen leaves. */
  reveal?(first: React.ComponentRef<typeof View>, last: React.ComponentRef<typeof View>, cover: number): void
}) {
  const link = useLink()
  const [width, setWidth] = useState(0)
  const windowWidth = useWindowDimensions().width
  const [availableWidth, setAvailableWidth] = useState(0)
  const hasRail = aside && availableWidth >= 840
  const months = grid?.months ?? []
  const today = markedToday(grid?.today)
  const narrow = width < 500
  const stays = new Map(grid?.stays?.map(stay => [stay.id, stay]))
  const measuresWidth = Boolean(stays.size) || months.some(month => month.days.some(day => day.booking_count))
  // A day's width, from the grid's measured width; its first frame takes the window's.
  const dayWidth = (width || windowWidth) / 7
  const spoken = new Set<string>()
  // The weeks holding the first and the last selected night.
  const firstWeek = useRef<React.ComponentRef<typeof View>>(null)
  const lastWeek = useRef<React.ComponentRef<typeof View>>(null)
  const selectedWeeks = months.flatMap(month => Array.from({ length: Math.ceil(month.days.length / 7) }, (_, week) => month.days.slice(week * 7, week * 7 + 7))
    .filter(days => selectedNights && days.some(day => day.in_month && day.date >= selectedNights.from && day.date < selectedNights.to))
    .map(days => `${month.key}:${days[0]!.date}`))
  const cover = useContext(SheetCover)
  // Once per selection and sheet: only a sheet over the grid hides nights; a panel beside it hides none. The host scrolls freely after it.
  useEffect(() => {
    if (!selectedNights || !cover || !reveal) return
    const frame = requestAnimationFrame(() => { if (firstWeek.current && lastWeek.current) reveal(firstWeek.current, lastWeek.current, cover) })
    return () => cancelAnimationFrame(frame)
  }, [selectedNights?.from, selectedNights?.to, cover, reveal])
  return <View onLayout={aside ? event => setAvailableWidth(event.nativeEvent.layout.width) : undefined}
    style={{ gap: 24, flexDirection: hasRail ? 'row' : 'column', alignItems: hasRail ? 'flex-start' : 'stretch' }}>
    <View accessibilityLabel={(grid ?? year)?.title} role="group" style={{ gap: 16, minWidth: 0, ...(hasRail ? { flex: 1 } : {}) }} onLayout={measuresWidth ? event => setWidth(event.nativeEvent.layout.width) : undefined}>
      {!hideTitle ? <Text accessibilityRole="header" style={{ color: ink.body, fontSize: 20, lineHeight: 28, fontWeight: '600' as const }}>{(grid ?? year)?.title}</Text> : null}
      {year ? <YearMonths year={year} ink={ink} go={go} activeDay={activeDay} /> : null}
      {grid ? <View style={{ gap: 16 }}>
        {months.map(month => <View key={month.key} testID={`month-${month.key}`} style={{ gap: 3 }}>
          <View style={{ flexDirection: 'row' }}>
            {grid.weekdays.map((day, index) => <Text key={index} aria-hidden style={{ flex: 1, minWidth: 0, paddingVertical: 4, textAlign: 'center',
              color: ink.secondary, fontSize: 11, lineHeight: 16 }}>{day}</Text>)}
          </View>
          {Array.from({ length: Math.ceil(month.days.length / 7) }, (_, week) => {
            const days = month.days.slice(week * 7, week * 7 + 7)
            const { bars = [], overflow } = month.weeks?.[week] ?? {}
            const barHeight = 24
            const secondDetail = days.some(day => day.detail?.includes('\n'))
            const noteHeight = days.some(day => day.note) ? 42 : 0
            const barTop = noteHeight + (days.some(day => day.booking_count) ? 62 : 52) + (secondDetail ? 17 : 0)
            const laneGap = 3
            const height = Math.max(76 + noteHeight, barTop + (bars.length ? (1 + Math.max(...bars.map(bar => bar.lane))) * (barHeight + laneGap) : 0) + 1)
            const weekKey = `${month.key}:${days[0]!.date}`
            return <View key={days[0]!.date} ref={weekKey === selectedWeeks.at(-1) ? lastWeek : undefined}>
              <View ref={weekKey === selectedWeeks[0] ? firstWeek : undefined} collapsable={false} />
              <View style={{ flexDirection: 'row', minHeight: height }}>
                {days.map(day => {
                  const cancelled = new Set(day.cancelled_entry_indexes)
                  const tint = day.in_month ? ink.text : ink.secondary
                  // Only a day that opens as a day can be the one open beside the grid: a home's nights open as a selection.
                  const opened = activeDay === day.date && Boolean(day.to?.includes(`/calendar/${day.date}`))
                  const picked = opened || Boolean(
                    selectedNights && day.date >= selectedNights.from && day.date < selectedNights.to ||
                    selection?.range && day.date >= selection.range.from && day.date <= selection.range.to)
                  const selectable = Boolean(day.to && day.selectable !== false)
                  const open = day.to ? link(day.to, () => go(day.to!, day.date)) : {}
                  const marked = day.in_month && day.date === today
                  return <View key={day.date} testID={`day-${day.date}`} style={{ width: `${100 / 7}%`, paddingHorizontal: 2 }}>
                    <Pressable accessibilityLabel={day.accessibility_label}
                      {...(selection?.selecting ? { 'aria-pressed': picked } : { 'aria-current': opened ? 'page' as const : marked ? 'date' as const : undefined })}
                      disabled={selection?.selecting ? !selectable : !day.to}
                      {...(selection?.selecting ? { accessibilityRole: 'button' as const, onPress: () => selection.choose(day.date) } : open)}
                      style={({ hovered }: { hovered?: boolean }) => ({ flex: 1, minHeight: height, minWidth: 0, overflow: 'hidden', alignItems: 'center',
                        paddingTop: 4, paddingHorizontal: day.booking_count ? 0 : 2, borderWidth: 1, borderRadius: 6, borderColor: picked ? ink.accent : ink.border,
                        backgroundColor: picked ? ink.today_fill : day.unavailable ? ink.closed_fill : hovered && day.to ? ink.muted : undefined })}>
                      <View style={{ minWidth: 24, height: 24, borderRadius: 12, paddingHorizontal: 2,
                        alignItems: 'center', justifyContent: 'center', backgroundColor: marked ? ink.accent : undefined }}>
                        <Text style={{ color: marked ? ink.on_scrim : tint, fontSize: 14, fontWeight: marked ? '600' as const : '400' as const,
                          textDecorationLine: day.unavailable ? 'line-through' : 'none' }}>{day.label}</Text>
                      </View>
                      {/* Each line of a day's figures is whole and smaller when long, never cut. */}
                      {day.detail ? day.detail.split('\n').map((line, index) => <Figure key={index} minimumScale={0.6}
                        style={{ color: ink.secondary, fontSize: 11, lineHeight: 17, maxWidth: '100%', fontVariant: ['tabular-nums'],
                          textDecorationLine: day.unavailable ? 'line-through' : 'none' }}>{line}</Figure>) : null}
                      {day.note ? <Text numberOfLines={3} style={{ color: ink.secondary, fontSize: narrow ? 9 : 11, lineHeight: narrow ? 12 : 14, maxWidth: '100%', textAlign: 'center' }}>{day.note}</Text> : null}
                      {day.booking_count ? <View aria-hidden style={{ alignItems: 'center', maxWidth: '100%' }}>
                        <Text style={{ color: ink.secondary, fontSize: 11, lineHeight: 14, fontVariant: ['tabular-nums'] }}>{day.booking_count.value}</Text>
                        <Text numberOfLines={2} style={{ color: ink.secondary, fontSize: narrow ? 8 : 11, letterSpacing: narrow ? -0.5 : 0,
                          lineHeight: 13, maxWidth: '100%', textAlign: 'center' }}>{day.booking_count.noun}</Text>
                      </View> : null}
                      {!day.detail && !day.booking_count && day.entries.length && !stays.size ? <Text numberOfLines={1} style={{ color: ink.secondary, fontSize: 11, lineHeight: 17, maxWidth: '100%' }}>{day.entries[0]}</Text> : null}
                      {cancelled.size ? <View aria-hidden style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 2 }}>
                        {Array.from({ length: day.entries.length + cancelled.size }, (_, index) =>
                          <View key={index} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: cancelled.has(index) ? ink.border : ink.accent }} />)}
                      </View> : null}
                    </Pressable>
                  </View>
                })}
                {bars.map(({ id, begins, ends, left, right, lane }) => {
                  const stay = stays.get(id)!
                  const firstSegment = !spoken.has(stay.id)
                  spoken.add(stay.id)
                  const barStyle = { position: 'absolute' as const, left: `${left * 100 / 7}%` as const, width: `${(right - left) * 100 / 7}%` as const,
                    top: barTop + lane * (barHeight + laneGap), height: barHeight, overflow: 'hidden' as const,
                    backgroundColor: ink.text, borderTopLeftRadius: begins ? 8 : 0, borderBottomLeftRadius: begins ? 8 : 0,
                    borderTopRightRadius: ends ? 8 : 0, borderBottomRightRadius: ends ? 8 : 0 }
                  if (selection?.selecting) return <View key={stay.id} style={barStyle} pointerEvents="none" aria-hidden />
                  // Every week's stretch of a stay names its guest, as the stay's first stretch does.
                  const caption = <StayChip stay={stay} ink={ink} days={right - left} width={(right - left) * dayWidth} />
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
        {/* While a sheet covers the grid, the grid is its height longer, so its last weeks can still scroll above the sheet. */}
        {selectedNights && cover && reveal ? <View aria-hidden style={{ height: cover }} /> : null}
      </View> : null}
    </View>
    {aside && <View style={hasRail ? { width: 240 } : undefined}>{aside}</View>}
  </View>
})
