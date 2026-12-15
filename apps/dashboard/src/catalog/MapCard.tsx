import React from 'react'
import { Pressable, Text, View } from 'react-native'
import type { CatalogField, CatalogRow } from '../../../../shared/catalog-screen'
import { fontStyle } from '../fonts'
import { alpha, type CatalogInk } from './ink'
import { useLink } from './link'
import { PinControl } from './Pin'
import { writePin } from './pinShared'

/** A place's map with Adjust over it, as Airbnb's listing location: the pin, or the area guests are shown, and the one action that moves it. */
export function MapCard({ row, ink, press }: { row: CatalogRow & { map: NonNullable<CatalogRow['map']> }; ink: CatalogInk; press(row: CatalogRow): void }) {
  const link = useLink()
  const { map } = row
  const field: CatalogField = { key: 'map', label: row.label, kind: 'pin', value: '', display_only: true, pin: { target: '', interactive: false, style_url: map.style_url, move_label: row.label,
    // A saved pin is drawn where it is, so no town is ever looked up and the lookup's failure has nothing of its own to say.
    loading_label: map.loading_label, failed_label: map.failed_label, lookup_failed_label: map.failed_label, ...map.approximate ? { approximate_when: { field: 'shown', value: 'area' } } : {} } }
  const draft = { shown: map.approximate ? 'area' : 'pin' }
  return <View testID={`catalog-${row.id}`} style={{ marginBottom: 16 }}>
    <PinControl field={field} value={writePin(map.pin.latitude, map.pin.longitude)} setValue={() => undefined} draft={draft} disabled ink={ink} />
    {row.to ? <Pressable {...link(row.to, () => press(row))} accessibilityLabel={`${map.adjust_label} ${row.label}`}
      style={{ position: 'absolute', top: 12, right: 12, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999, backgroundColor: ink.card,
        boxShadow: [{ offsetX: 0, offsetY: 2, blurRadius: 8, spreadDistance: 0, color: alpha(ink.shadow, 0.2) }] }}>
      <Text style={{ color: ink.text, fontSize: 14, lineHeight: 20, ...fontStyle('Poppins', 600) }}>{map.adjust_label}</Text>
    </Pressable> : null}
  </View>
}
