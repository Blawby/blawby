import React, { useState } from 'react'
import { ActivityIndicator, Image, Modal, Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { icons } from '../icons'
import { fontStyle } from '../fonts'
import { message, type CatalogInk } from './ink'
import { TileGrid } from './Rows'

type Bulk = NonNullable<CatalogScreenDocument['bulk_edit']>
type BulkAction = Bulk['actions'][number]

/**
 * Picking photos takes over the window, as Vue's grid editor did: one bar that is a way out while nothing is picked and what can be done to the picks once
 * something is. An action with choices asks which first; each sends every pick in one request.
 */
export function BulkEdit({ doc, bulk, host, ink, close, saved, announce }: { doc: CatalogScreenDocument; bulk: Bulk; host: DashboardHost; ink: CatalogInk; close(): void; saved(): Promise<void>
  announce(response: unknown, next: () => void): boolean }) {
  const [selected, setSelected] = useState<string[]>([])
  const [asking, setAsking] = useState<BulkAction>()
  const [choice, setChoice] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const { width } = useWindowDimensions()
  const gutter = width >= 768 ? 24 : 16
  const tiles = doc.rows.filter(row => row.image)
  async function run(action: BulkAction, body: Record<string, unknown> = {}) {
    setBusy(true)
    setFailure('')
    try {
      const response = await host.request(action.path, action.method, { ...body, [action.key]: selected.map(id => action.items?.[id] ?? id) })
      await saved()
      close()
      // A change Airbnb did not receive is named over the grid once the takeover is gone.
      announce(response, () => {})
    } catch (cause) { setFailure(message(cause)) } finally { setBusy(false) }
  }
  const title = { color: ink.text, fontSize: 16, lineHeight: 24, textAlign: 'center' as const, ...fontStyle('Poppins', 600) }
  // Vue's header buttons: Move a 36 px button with a 20 px icon, Remove and Close its small 28 px button with a 16 px icon.
  const square = (small: boolean) => ({ width: small ? 28 : 36, height: small ? 28 : 36, borderRadius: 6, alignItems: 'center' as const, justifyContent: 'center' as const })
  const Close = icons['i-lucide-x']
  return <Modal visible animationType="fade" onRequestClose={() => { if (!busy) close() }}>
    <View testID="catalog-bulk-edit" style={{ flex: 1, backgroundColor: ink.background }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 12, paddingHorizontal: gutter, borderBottomWidth: 1, borderColor: ink.border }}>
        {selected.length ? <>
          <View style={{ flex: 1, alignItems: 'flex-start' }}>
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => setSelected([])} style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6 }}>
              <Text style={{ color: ink.text, fontSize: 12, lineHeight: 16, ...fontStyle('Poppins', 500) }}>{bulk.deselect_label}</Text></Pressable>
          </View>
          <Text accessibilityRole="header" numberOfLines={1} style={title}>{bulk.count_label.replace('{value_1}', String(selected.length))}</Text>
          <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 4 }}>
            {bulk.actions.map(action => {
              const Icon = icons[action.icon as keyof typeof icons]
              return <Pressable key={action.id} testID={`catalog-bulk-${action.id}`} accessibilityRole="button" accessibilityLabel={action.label} disabled={busy}
                onPress={() => { if (action.choices) { setChoice(''); setAsking(action) } else void run(action) }} style={square(action.tone === 'error')}>
                <Icon size={action.tone === 'error' ? 16 : 20} color={action.tone === 'error' ? ink.accent : ink.text} /></Pressable>
            })}
          </View>
        </> : <>
          {/* The close sits in Vue's 29 px line, so the header is its 54 px before a photo is picked. */}
          <View style={{ flex: 1, alignItems: 'flex-start', minHeight: 29 }}>
            <Pressable testID="catalog-bulk-close" accessibilityRole="button" accessibilityLabel={bulk.close_label} disabled={busy} onPress={close} style={square(true)}><Close size={16} color={ink.text} /></Pressable>
          </View>
          <Text accessibilityRole="header" numberOfLines={1} style={title}>{bulk.title}</Text>
          <View style={{ flex: 1 }} />
        </>}
      </View>
      <ScrollView contentContainerStyle={{ paddingVertical: 16, paddingHorizontal: gutter }}>
        {failure && !asking ? <Text accessibilityRole="alert" style={{ color: ink.accent, marginBottom: 16 }}>{failure}</Text> : null}
        <TileGrid rows={tiles} ink={ink} press={() => undefined} picking={{ selected, label: bulk.select_label,
          toggle: id => busy ? undefined : setSelected(current => current.includes(id) ? current.filter(other => other !== id) : [...current, id]) }} />
      </ScrollView>
    </View>
    {asking?.choices ? <Modal visible transparent animationType="fade" onRequestClose={() => { if (!busy) setAsking(undefined) }}>
      <View style={{ flex: 1, justifyContent: 'center', padding: 16, backgroundColor: 'rgba(0,0,0,0.4)' }}>
        <View role="dialog" accessibilityLabel={asking.label} accessibilityViewIsModal style={{ maxHeight: '90%', gap: 12, padding: 20, borderRadius: 16, backgroundColor: ink.background, maxWidth: 480, width: '100%', alignSelf: 'center' }}>
          <Text accessibilityRole="header" style={{ color: ink.text, fontSize: 20, ...fontStyle('Poppins', 600) }}>{asking.label}</Text>
          <ScrollView contentContainerStyle={{ gap: 8 }}>
            {asking.choices.map(option => <Pressable key={option.value} accessibilityRole="radio" aria-checked={choice === option.value} disabled={busy} onPress={() => setChoice(option.value)}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 8, borderRadius: 12, borderWidth: 1, borderColor: choice === option.value ? ink.text : ink.border }}>
              {option.image ? <Image accessibilityIgnoresInvertColors source={{ uri: option.image }} resizeMode="cover" style={{ width: 48, height: 48, borderRadius: 8, backgroundColor: ink.muted }} />
                : <View style={{ width: 48, height: 48, borderRadius: 8, backgroundColor: ink.muted }} />}
              <Text style={{ flex: 1, color: ink.text, fontSize: 14, lineHeight: 20, ...fontStyle('Poppins', 500) }}>{option.label}</Text>
            </Pressable>)}
          </ScrollView>
          {failure ? <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text> : null}
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 12 }}>
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => setAsking(undefined)} style={{ padding: 12 }}><Text style={{ color: ink.text }}>{asking.cancel_label}</Text></Pressable>
            <Pressable testID="catalog-bulk-save" accessibilityRole="button" disabled={busy || !choice} onPress={() => void run(asking, asking.choices!.find(option => option.value === choice)!.body)}
              style={{ padding: 12, borderRadius: 8, backgroundColor: ink.text, opacity: choice ? 1 : 0.4 }}>
              {busy ? <ActivityIndicator color={ink.background} /> : <Text style={{ color: ink.background }}>{asking.save_label}</Text>}</Pressable>
          </View>
        </View>
      </View>
    </Modal> : null}
  </Modal>
}
