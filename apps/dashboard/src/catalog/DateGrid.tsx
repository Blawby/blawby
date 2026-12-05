import React from 'react'
import { Pressable, Text, View } from 'react-native'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { CatalogInk } from './ink'
import { useLink } from './link'

/** Months of days, each day a link to its own screen, as the server composed them. */
export function DateGrid({ grid, ink, go, activeDay, selection }: {
  grid: NonNullable<CatalogScreenDocument['date_grid']>; ink: CatalogInk; go(to: string): void; activeDay?: string
  selection?: { selecting: boolean; range: { from: string; to: string } | null; choose(day: string): void }
}) {
  const link = useLink()
  const compact = grid.months.length > 1
  return <View accessibilityLabel={grid.title} role="group" style={{ gap: 16 }}>
    <Text accessibilityRole="header" style={{ color: ink.text, fontSize: 20, fontWeight: '600' }}>{grid.title}</Text>
    {grid.months.map(month => <View key={month.key} testID={`month-${month.key}`} style={{ gap: 4 }}>
      {compact ? <Pressable {...link(month.to, () => go(month.to))}><Text style={{ color: ink.text, textAlign: 'center', fontWeight: '600' }}>{month.label}</Text></Pressable> : null}
      <View accessibilityLabel={month.label} style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        {grid.weekdays.map(day => <Text key={day} numberOfLines={1} style={{ width: `${100 / 7}%`, textAlign: 'center', color: ink.secondary, fontSize: 12 }}>{compact ? day.slice(0, 2) : day}</Text>)}
        {month.days.map(day => <View key={day.date} style={{ width: `${100 / 7}%`, padding: 1 }}>
          <Pressable testID={`day-${day.date}`} accessibilityLabel={day.accessibility_label} accessibilityState={{ selected: day.today || activeDay === day.date || Boolean(selection?.range && day.date >= selection.range.from && day.date <= selection.range.to) }}
            {...(selection?.selecting ? { role: 'button' as const, onPress: () => selection.choose(day.date) } : link(day.to, () => go(day.to)))}
            style={{ minHeight: compact ? 32 : 64, padding: 4, alignItems: 'center', borderWidth: 1, borderRadius: 6, borderColor: day.today || activeDay === day.date || (selection?.range && day.date >= selection.range.from && day.date <= selection.range.to) ? ink.accent : ink.border,
              backgroundColor: day.unavailable || activeDay === day.date || (selection?.range && day.date >= selection.range.from && day.date <= selection.range.to) ? ink.card : undefined }}>
            <Text style={{ color: day.in_month ? ink.text : ink.secondary, fontWeight: day.today ? '600' : '400', textDecorationLine: day.unavailable ? 'line-through' : 'none' }}>{day.label}</Text>
            {day.entries.length ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: ink.accent }} /> : null}
            {!compact && !day.entry_rows ? day.entries.map((entry, index) => <Text key={index} numberOfLines={1} style={{ color: ink.text, fontSize: 12 }}>{entry}</Text>) : null}
          </Pressable>
        </View>)}
      </View>
    </View>)}
  </View>
}
