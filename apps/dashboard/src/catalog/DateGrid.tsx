import React, { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { fontStyle } from '../fonts'
import type { CatalogInk } from './ink'
import { useLink } from './link'
import { tones } from './Rows'

/** A cell narrower than this shows its day's dot alone, as Vue's did on a phone. */
const TIMES_FROM = 80

/** Months of days, each day a link to its own screen, as the server composed them: its number, a dot when something is on, and its times where the cell has room. */
export function DateGrid({ grid, ink, go, activeDay, selection, aside }: {
  grid: NonNullable<CatalogScreenDocument['date_grid']>; ink: CatalogInk; go(to: string): void; activeDay?: string
  selection?: { selecting: boolean; range: { from: string; to: string } | null; choose(day: string): void }
  aside?: React.ReactNode
}) {
  const link = useLink()
  const [width, setWidth] = useState(0)
  const [availableWidth, setAvailableWidth] = useState(0)
  const hasRail = aside && availableWidth >= 840
  const compact = grid.months.length > 1
  const columns = compact && aside ? width >= 900 ? 3 : width >= 560 ? 2 : 1 : 1
  const monthsAcross = columns > 1
  const times = !compact && width / 7 >= TIMES_FROM
  // An entry's time joins its name where a cell is as wide as Vue's xl columns.
  const wideCells = width / 7 >= 160
  return <View onLayout={aside ? event => setAvailableWidth(event.nativeEvent.layout.width) : undefined}
    style={{ gap: 24, flexDirection: hasRail ? 'row' : 'column', alignItems: hasRail ? 'flex-start' : 'stretch' }}>
    <View accessibilityLabel={grid.title} role="group" style={{ gap: 16, minWidth: 0, ...(hasRail ? { flex: 1 } : {}) }} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
    <Text accessibilityRole="header" style={{ color: ink.body, fontSize: 20, lineHeight: 28, ...fontStyle('Poppins', 600) }}>{grid.title}</Text>
    <View style={{ gap: 16, ...(monthsAcross ? { flexDirection: 'row', flexWrap: 'wrap' } : {}) }}>
    {grid.months.map(month => <View key={month.key} testID={`month-${month.key}`} style={{ gap: 4, ...(monthsAcross ? { width: (width - (columns - 1) * 16) / columns } : {}) }}>
      {compact ? <Pressable {...link(month.to, () => go(month.to))}><Text style={{ color: ink.text, textAlign: 'center', ...fontStyle('Poppins', 600) }}>{month.label}</Text></Pressable> : null}
      <View accessibilityLabel={month.label} style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        {/* A weekday's name is Vue's: half a pixel in from either side of its column, so Monday fits a phone's column and Tuesday does not. */}
        {grid.weekdays.map(day => <Text key={day} numberOfLines={1} style={{ width: `${100 / 7}%`, paddingHorizontal: 0.5, paddingBottom: compact ? 4 : times ? 0.5 : 0, textAlign: 'center', color: ink.secondary, fontSize: 12, lineHeight: 16, ...fontStyle('Poppins', 400) }}>{compact ? day.slice(0, 2) : day}</Text>)}
        {month.days.map(day => {
          const tint = day.in_month ? ink.text : ink.secondary
          const chosen = activeDay === day.date || Boolean(selection?.range && day.date >= selection.range.from && day.date <= selection.range.to)
          const destination = day.to
          const dayLink = destination ? link(destination, () => go(destination)) : {}
          const details = <>
            {day.detail ? <Text numberOfLines={1} style={{ color: tint, fontSize: 10, lineHeight: 14 }}>{day.detail}</Text> : null}
            {day.note ? <Text numberOfLines={1} style={{ color: ink.secondary, fontSize: 10, lineHeight: 14 }}>{day.note}</Text> : null}
          </>
          // Where a month has room, a day is Vue's: its number links to the day, and each entry, its guest or title with its time, links to the booking.
          if (times && !selection?.selecting) return <View key={day.date} style={{ width: `${100 / 7}%`, padding: 0.5 }}>
            <View testID={`day-${day.date}`} aria-selected={day.today || chosen} style={{ minHeight: 112, paddingHorizontal: 8, paddingVertical: 6, gap: 4, borderWidth: 1, borderRadius: 6,
              borderColor: chosen ? ink.accent : ink.border, backgroundColor: day.unavailable ? ink.muted : undefined }}>
              <Pressable accessibilityLabel={day.accessibility_label} {...dayLink} style={({ hovered }: { hovered?: boolean }) => ({ width: 28, height: 28, borderRadius: 14,
                alignItems: 'center', justifyContent: 'center', backgroundColor: day.today ? ink.accent : hovered ? ink.muted : undefined })}>
                <Text style={{ color: day.today ? ink.background : tint, fontSize: 14, lineHeight: 20, ...fontStyle('Poppins', day.today ? 600 : 500),
                  textDecorationLine: day.unavailable ? 'line-through' : 'none' }}>{day.label}</Text>
              </Pressable>
              {(day.entry_rows ?? []).map(row => {
                const struck = row.status === 'neutral'
                const entry = <>
                  <Text numberOfLines={1} style={{ flex: 1, color: struck ? ink.secondary : ink.text, fontSize: 12, lineHeight: 16, ...fontStyle('Poppins', 500), textDecorationLine: struck ? 'line-through' : 'none' }}>{row.label}</Text>
                  {row.value && wideCells ? <Text numberOfLines={1} style={{ color: ink.secondary, fontSize: 12, lineHeight: 16 }}>{row.value}</Text> : null}
                </>
                return <View key={row.id}>
                  {row.to ? <Pressable {...link(row.to, () => go(row.to!))} style={{ flexDirection: 'row', gap: 8 }}>{entry}</Pressable> : <View style={{ flexDirection: 'row', gap: 8 }}>{entry}</View>}
                  {row.badge && row.badge.tone !== 'neutral' ? <Text style={{ color: tones(ink)[row.badge.tone], fontSize: 12, lineHeight: 16, ...fontStyle('Poppins', 500) }}>{row.badge.label}</Text> : null}
                </View>
              })}
              {day.overflow_label && destination ? <Pressable {...dayLink}><Text numberOfLines={1} style={{ color: ink.secondary, fontSize: 12, lineHeight: 16 }}>{day.overflow_label}</Text></Pressable> : null}
              {!day.entry_rows ? day.entries.map((entry, index) => <Text key={index} numberOfLines={1} style={{ color: tint, fontSize: 12, lineHeight: 16 }}>{entry}</Text>) : null}
              {details}
            </View>
          </View>
          const cancelled = new Set(day.cancelled_entry_indexes)
          const dots = day.entries.length + cancelled.size
          return <View key={day.date} style={{ width: `${100 / 7}%`, padding: compact ? 2 : times ? 0.5 : 1 }}>
            <Pressable testID={`day-${day.date}`} accessibilityLabel={day.accessibility_label} aria-selected={day.today || chosen}
              {...(selection?.selecting && destination ? { role: 'button' as const, onPress: () => selection.choose(day.date) } : dayLink)}
              style={({ hovered }: { hovered?: boolean }) => ({ minHeight: compact ? 32 : times ? 80 : 47, padding: 4, alignItems: 'center', borderWidth: 1, borderRadius: 6,
                borderColor: day.today || chosen ? ink.accent : ink.border, backgroundColor: day.unavailable || chosen || hovered ? ink.muted : undefined })}>
              {/* A day and its times are in the text colour, as Vue's; a day of the next or last month is in the secondary colour, its dot still the accent. */}
              <View style={{ alignItems: 'center' }}>
                <Text style={{ color: tint, fontSize: compact ? 14 : 16, lineHeight: compact ? 20 : 24, ...fontStyle('Poppins', day.today ? 600 : 400),
                  textDecorationLine: day.unavailable ? 'line-through' : 'none' }}>{day.label}</Text>
                {/* A dot per entry, a cancelled one dimmed, wrapping from the cell's foot, as Vue's. */}
                {dots ? <View aria-hidden style={{ flexDirection: 'row', flexWrap: 'wrap-reverse', justifyContent: 'center', gap: 2, maxWidth: '100%' }}>
                  {Array.from({ length: dots }, (_, index) =>
                    <View key={index} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: cancelled.has(index) ? ink.border : ink.accent }} />)}
                </View> : null}
                {/* A cancelled or blocked time names its status on its own line, so a narrow cell cannot clip it. */}
                {times ? (day.entry_rows ?? []).map(row => <View key={row.id} style={{ alignItems: 'center' }}>
                  <Text numberOfLines={1} style={{ color: tint, fontSize: 12, lineHeight: 16, ...fontStyle('Poppins', day.today ? 600 : 400) }}>{row.value ?? row.label}</Text>
                  {row.badge ? <Text style={{ color: tones(ink)[row.badge.tone], fontSize: 12, lineHeight: 16, textAlign: 'center', ...fontStyle('Poppins', 500) }}>{row.badge.label}</Text> : null}
                </View>) : null}
                {times && day.overflow_label ? <Text numberOfLines={1} style={{ color: tint, fontSize: 12, lineHeight: 16 }}>{day.overflow_label}</Text> : null}
                {times && !day.entry_rows ? day.entries.map((entry, index) => <Text key={index} numberOfLines={1} style={{ color: tint, fontSize: 12, lineHeight: 16 }}>{entry}</Text>) : null}
                {details}
              </View>
            </Pressable>
          </View>
        })}
      </View>
    </View>)}
    </View>
    </View>
    {aside && <View style={hasRail ? { width: 240 } : undefined}>{aside}</View>}
  </View>
}
