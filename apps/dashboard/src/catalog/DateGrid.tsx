import React, { memo, useState } from 'react'
import { Pressable, useWindowDimensions, View } from 'react-native'
import { markedToday, yearColumns, yearDayAddress, yearDayLabel, yearMonthDays, yearVisual } from '../../../../shared/year-calendar'
import { Text } from '../Typography'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { CatalogInk } from './ink'
import { useLink } from './link'

type Grid = NonNullable<CatalogScreenDocument['date_grid']>
type Year = NonNullable<CatalogScreenDocument['year_grid']>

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

export const DateGrid = memo(function DateGrid({ grid, year, ink, go, activeDay, selection, hideTitle }: {
  grid?: Grid; year?: Year; ink: CatalogInk; go(to: string): void; activeDay?: string
  selection?: { selecting: boolean; range: { from: string; to: string } | null; choose(day: string): void }
  hideTitle?: boolean
}) {
  const link = useLink()
  const [width, setWidth] = useState(0)
  const months = grid?.months ?? []
  const today = markedToday(grid?.today)
  const narrow = width < 500
  const measuresWidth = months.some(month => month.days.some(day => day.booking_count))
  return <View accessibilityLabel={(grid ?? year)?.title} role="group" style={{ gap: 16, minWidth: 0 }} onLayout={measuresWidth ? event => setWidth(event.nativeEvent.layout.width) : undefined}>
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
          return <View key={days[0]!.date} style={{ flexDirection: 'row', minHeight: 76 }}>
            {days.map(day => {
              const cancelled = new Set(day.cancelled_entry_indexes)
              const tint = day.in_month ? ink.text : ink.secondary
              const picked = activeDay === day.date || Boolean(selection?.range && day.date >= selection.range.from && day.date <= selection.range.to)
              const open = day.to ? link(day.to, () => go(day.to!)) : {}
              const marked = day.in_month && day.date === today
              return <View key={day.date} testID={`day-${day.date}`} style={{ width: `${100 / 7}%`, paddingHorizontal: 2 }}>
                <Pressable accessibilityLabel={day.accessibility_label}
                  {...(selection?.selecting ? { 'aria-pressed': picked } : { 'aria-current': activeDay === day.date ? 'page' as const : marked ? 'date' as const : undefined })}
                  disabled={!day.to}
                  {...(selection?.selecting ? { accessibilityRole: 'button' as const, onPress: () => selection.choose(day.date) } : open)}
                  style={({ hovered }: { hovered?: boolean }) => ({ flex: 1, minHeight: 76, minWidth: 0, overflow: 'hidden', alignItems: 'center',
                    paddingTop: 4, paddingHorizontal: day.booking_count ? 0 : 2, borderWidth: 1, borderRadius: 6, borderColor: picked ? ink.accent : ink.border,
                    backgroundColor: picked ? ink.today_fill : day.unavailable ? ink.closed_fill : hovered && day.to ? ink.muted : undefined })}>
                  <View style={{ minWidth: 24, height: 24, borderRadius: 12, paddingHorizontal: 2,
                    alignItems: 'center', justifyContent: 'center', backgroundColor: marked ? ink.accent : undefined }}>
                    <Text style={{ color: marked ? ink.on_scrim : tint, fontSize: 14, fontWeight: marked ? '600' as const : '400' as const,
                      textDecorationLine: day.unavailable ? 'line-through' : 'none' }}>{day.label}</Text>
                  </View>
                  {day.booking_count ? <View aria-hidden style={{ alignItems: 'center', maxWidth: '100%' }}>
                    <Text style={{ color: ink.secondary, fontSize: 11, lineHeight: 14, fontVariant: ['tabular-nums'] }}>{day.booking_count.value}</Text>
                    <Text numberOfLines={2} style={{ color: ink.secondary, fontSize: narrow ? 8 : 11, letterSpacing: narrow ? -0.5 : 0,
                      lineHeight: 13, maxWidth: '100%', textAlign: 'center' }}>{day.booking_count.noun}</Text>
                  </View> : null}
                  {!day.booking_count && day.entries.length ? <Text numberOfLines={1} style={{ color: ink.secondary, fontSize: 11, lineHeight: 17, maxWidth: '100%' }}>{day.entries[0]}</Text> : null}
                  {cancelled.size ? <View aria-hidden style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 2 }}>
                    {Array.from({ length: day.entries.length + cancelled.size }, (_, index) =>
                      <View key={index} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: cancelled.has(index) ? ink.border : ink.accent }} />)}
                  </View> : null}
                </Pressable>
              </View>
            })}
          </View>
        })}
      </View>)}
    </View> : null}
  </View>
})
