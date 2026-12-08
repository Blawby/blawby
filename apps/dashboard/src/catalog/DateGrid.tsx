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
export function DateGrid({ grid, ink, go, activeDay, selection }: {
  grid: NonNullable<CatalogScreenDocument['date_grid']>; ink: CatalogInk; go(to: string): void; activeDay?: string
  selection?: { selecting: boolean; range: { from: string; to: string } | null; choose(day: string): void }
}) {
  const link = useLink()
  const [width, setWidth] = useState(0)
  const compact = grid.months.length > 1
  const times = !compact && width / 7 >= TIMES_FROM
  return <View accessibilityLabel={grid.title} role="group" style={{ gap: 16 }} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
    <Text accessibilityRole="header" style={{ color: ink.body, fontSize: 20, lineHeight: 28, ...fontStyle('Poppins', 600) }}>{grid.title}</Text>
    {grid.months.map(month => <View key={month.key} testID={`month-${month.key}`} style={{ gap: 4 }}>
      {compact ? <Pressable {...link(month.to, () => go(month.to))}><Text style={{ color: ink.text, textAlign: 'center', ...fontStyle('Poppins', 600) }}>{month.label}</Text></Pressable> : null}
      <View accessibilityLabel={month.label} style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        {grid.weekdays.map(day => <Text key={day} numberOfLines={1} style={{ width: `${100 / 7}%`, paddingHorizontal: 2, paddingBottom: compact ? 4 : times ? 0.5 : 0, textAlign: 'center', color: ink.secondary, fontSize: 12, lineHeight: 16, ...fontStyle('Poppins', 400) }}>{compact ? day.slice(0, 2) : day}</Text>)}
        {month.days.map(day => {
          const chosen = activeDay === day.date || Boolean(selection?.range && day.date >= selection.range.from && day.date <= selection.range.to)
          return <View key={day.date} style={{ width: `${100 / 7}%`, padding: compact ? 2 : times ? 0.5 : 1 }}>
            <Pressable testID={`day-${day.date}`} accessibilityLabel={day.accessibility_label} aria-selected={day.today || chosen}
              {...(selection?.selecting ? { role: 'button' as const, onPress: () => selection.choose(day.date) } : link(day.to, () => go(day.to)))}
              style={({ hovered }: { hovered?: boolean }) => ({ minHeight: compact ? 32 : times ? 80 : 47, padding: 4, alignItems: 'center', borderWidth: 1, borderRadius: 6,
                borderColor: day.today || chosen ? ink.accent : ink.border, backgroundColor: day.unavailable || chosen || hovered ? ink.muted : undefined })}>
              {/* A day of the next or last month is drawn quietly, its times too. */}
              <View style={{ alignItems: 'center', opacity: day.in_month ? 1 : 0.55 }}>
                <Text style={{ color: ink.text, fontSize: compact ? 14 : 16, lineHeight: compact ? 20 : 24, ...fontStyle('Poppins', day.today ? 600 : 400),
                  textDecorationLine: day.unavailable ? 'line-through' : 'none' }}>{day.label}</Text>
                {day.entries.length ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: ink.accent }} /> : null}
                {/* A cancelled or blocked time names its status on its own line, so a narrow cell cannot clip it. */}
                {times ? (day.entry_rows ?? []).map(row => <View key={row.id} style={{ alignItems: 'center' }}>
                  <Text numberOfLines={1} style={{ color: day.today ? ink.text : ink.secondary, fontSize: 12, lineHeight: 16, ...fontStyle('Poppins', day.today ? 600 : 400) }}>{row.value ?? row.label}</Text>
                  {row.badge ? <Text style={{ color: tones(ink)[row.badge.tone], fontSize: 12, lineHeight: 16, textAlign: 'center', ...fontStyle('Poppins', 500) }}>{row.badge.label}</Text> : null}
                </View>) : null}
                {times && day.overflow_label ? <Text numberOfLines={1} style={{ color: ink.secondary, fontSize: 12, lineHeight: 16 }}>{day.overflow_label}</Text> : null}
                {times && !day.entry_rows ? day.entries.map((entry, index) => <Text key={index} numberOfLines={1} style={{ color: ink.secondary, fontSize: 12, lineHeight: 16 }}>{entry}</Text>) : null}
              </View>
            </Pressable>
          </View>
        })}
      </View>
    </View>)}
  </View>
}
