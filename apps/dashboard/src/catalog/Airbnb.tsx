import React from 'react'
import { Pressable, Text, View } from 'react-native'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import type { CatalogInk } from './ink'

export interface Unsynced { field: string; airbnb_url: string; locked: boolean; help_url?: string }
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The changes a save made that Airbnb does not receive, as the home, product or save itself reports them. */
export function unsyncedOf(response: unknown): Unsynced[] {
  if (!isRecord(response)) return []
  const entries = [response.airbnb_unsynced, isRecord(response.product) ? response.product.airbnb_unsynced : undefined].find(Array.isArray)
  return (entries ?? []).filter((entry): entry is Unsynced => isRecord(entry) && typeof entry.airbnb_url === 'string' && typeof entry.locked === 'boolean')
}

/** The owner makes the same change on Airbnb, unlocking the field first when Airbnb has it locked: their connected assistant does it, or they do it
 * themselves on Airbnb with the field's help beside them. */
export function AirbnbNotice({ notice, entries, host, ink, done }: { notice: NonNullable<CatalogScreenDocument['airbnb_notice']>; entries: Unsynced[]; host: DashboardHost; ink: CatalogInk; done(): void }) {
  const first = entries.find(entry => entry.locked) ?? entries[0]!
  const button = (label: string, onPress: () => void) => <Pressable accessibilityRole="button" onPress={onPress} style={{ padding: 12, borderRadius: 8, borderWidth: 1, borderColor: ink.border }}><Text style={{ color: ink.text }}>{label}</Text></Pressable>
  return <View accessibilityRole="alert" style={{ gap: 8, padding: 14, borderRadius: 12, borderWidth: 1, borderColor: ink.border }}>
    <Text style={{ color: ink.text, fontWeight: '600' }}>{notice.title}</Text>
    <Text style={{ color: ink.secondary }}>{first.locked ? notice.locked : notice.unlocked}</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {notice.assistant ? button(notice.assistant.label, () => void host.openRoute({ to: notice.assistant!.url, presentation: 'external' })) : null}
      {button(notice.open_label, () => void host.openRoute({ to: first.airbnb_url, presentation: 'external' }))}
      {notice.help_label && first.help_url ? button(notice.help_label, () => void host.openRoute({ to: first.help_url!, presentation: 'external' })) : null}
      {button(notice.done_label, done)}
    </View>
  </View>
}
