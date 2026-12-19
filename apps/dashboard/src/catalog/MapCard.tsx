import React from 'react'
import { Pressable, View } from 'react-native'
import { Text } from '../Typography'
import type { CatalogField, CatalogRow } from '../../../../shared/catalog-screen'
import { alpha, type CatalogInk } from './ink'
import { useLink } from './link'
import { PinControl } from './Pin'
import { writePin } from './pinShared'

/**
 * A place's map, as Airbnb's listing location: the pin, or the area guests are shown at its true radius. On a screen of cards it is the editor's Location card,
 * its label over the map and its summary under it, the whole card opening the row; elsewhere it is the map with Adjust over it.
 */
export function MapCard({ row, ink, press, card }: { row: CatalogRow & { map: NonNullable<CatalogRow['map']> }; ink: CatalogInk; press(row: CatalogRow): void; card: boolean }) {
  const link = useLink()
  const { map } = row
  const field: CatalogField = { key: 'map', label: row.label, kind: 'pin', value: '', display_only: true, pin: { target: '', interactive: false, style_url: map.style_url, move_label: row.label,
    // A saved pin is drawn where it is, so no town is ever looked up and the lookup's failure has nothing of its own to say.
    loading_label: map.loading_label, failed_label: map.failed_label, lookup_failed_label: map.failed_label, ...map.area ? { approximate_when: { field: 'shown', value: 'area' }, area: map.area } : {} } }
  const draft = { shown: map.area ? 'area' : 'pin' }
  const drawn = <PinControl field={field} value={writePin(map.pin.latitude, map.pin.longitude)} setValue={() => undefined} draft={draft} disabled ink={ink} />
  if (card) return <Pressable testID={`catalog-${row.id}`} accessibilityLabel={[row.label, row.summary].filter(Boolean).join(' ')} {...row.to ? link(row.to, () => press(row)) : {}}
    style={{ gap: 12, padding: 20, marginBottom: 16, borderRadius: 12, backgroundColor: ink.card, shadowColor: ink.shadow, shadowOpacity: 0.08, shadowRadius: 24, shadowOffset: { width: 0, height: 8 }, elevation: 3 }}>
    <Text style={{ color: ink.text, fontSize: 14, lineHeight: 20, fontWeight: '600' as const }}>{row.label}</Text>
    <View pointerEvents="none" style={{ borderRadius: 12, overflow: 'hidden' }}>{drawn}</View>
    {row.summary ? <Text style={{ color: ink.secondary, fontSize: 16, lineHeight: 24 }}>{row.summary}</Text> : null}
  </Pressable>
  return <View testID={`catalog-${row.id}`} style={{ marginBottom: 16 }}>
    {drawn}
    {row.to ? <Pressable {...link(row.to, () => press(row))} accessibilityLabel={`${map.adjust_label} ${row.label}`}
      style={{ position: 'absolute', top: 12, right: 12, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999, backgroundColor: ink.card,
        boxShadow: [{ offsetX: 0, offsetY: 2, blurRadius: 8, spreadDistance: 0, color: alpha(ink.shadow, 0.2) }] }}>
      <Text style={{ color: ink.text, fontSize: 14, lineHeight: 20, fontWeight: '600' as const }}>{map.adjust_label}</Text>
    </Pressable> : null}
  </View>
}
