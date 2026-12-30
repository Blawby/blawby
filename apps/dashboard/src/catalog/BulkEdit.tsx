import React, { useRef, useState } from 'react'
import { ActivityIndicator, Image, Pressable, ScrollView, useWindowDimensions, View } from 'react-native'
import { Text } from '../Typography'
import { dialogSurface, Modal } from '../Dialog'
import { PageSheet } from '../FormControls'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { Picture } from '../Picture'
import { useMessage, type CatalogInk } from './ink'
import { TileGrid } from './OverviewCards'
import { useConfirm } from './Actions'

type Bulk = NonNullable<CatalogScreenDocument['bulk_edit']>
type BulkAction = Bulk['actions'][number]

/**
 * Picking photos takes over the window, as Vue's grid editor did: one bar with the way out and, once
 * something is picked, what can be done to the picks. An action with choices asks which first; each sends every pick in one request.
 */
export function BulkEdit({ doc, bulk, host, ink, close, saved, announce }: { doc: CatalogScreenDocument; bulk: Bulk; host: DashboardHost; ink: CatalogInk; close(): Promise<void>; saved(): Promise<void>
  announce(response: unknown, next: () => void): boolean }) {
  const say = useMessage()
  const [selected, setSelected] = useState<string[]>([])
  const [asking, setAsking] = useState<BulkAction>()
  const [choice, setChoice] = useState('')
  const [busy, setBusy] = useState(false)
  // One send at a time: a second tap before the first re-render finds the lock taken.
  const locked = useRef(false)
  const [failure, setFailure] = useState('')
  const confirming = useConfirm(ink)
  const { width } = useWindowDimensions()
  const gutter = width >= 768 ? 24 : 16
  const tiles = doc.rows.filter(row => row.image)
  const count = (text: string) => text.replace('{value_1}', String(selected.length))
  async function leave() {
    try { await close() } catch (cause) { setFailure(say(cause)) }
  }
  async function run(action: BulkAction, body: Record<string, unknown> = {}) {
    if (locked.current) return
    locked.current = true
    try {
      if (action.confirm && !await confirming.confirm({ title: count(action.confirm.title), description: count(action.confirm.detail), confirmLabel: action.confirm.confirm_label, cancelLabel: action.confirm.cancel_label })) return
      setBusy(true)
      setFailure('')
      let response: unknown
      try { response = await host.request(action.path, action.method, { ...body, [action.key]: selected.map(id => action.items?.[id] ?? id) }) }
      catch (cause) { setFailure(say(cause)); return }
      // The write is done: its picks are moved or gone, so none stays picked to be sent again. Reading the photos again is the screen's own read,
      // which shows its own failure; leaving the takeover reports a failed navigation here.
      setSelected([])
      setAsking(undefined)
      await saved()
      await leave()
      // A change Airbnb did not receive is named over the grid once the takeover is gone.
      announce(response, () => {})
    } finally { locked.current = false; setBusy(false) }
  }
  return <PageSheet title={selected.length ? count(bulk.count_label) : bulk.title} ink={ink} busy={busy} close={() => void leave()} actions={selected.length ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
    <Pressable accessibilityRole="button" disabled={busy} onPress={() => setSelected([])} style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6 }}>
      <Text style={{ color: ink.text, fontSize: 12, lineHeight: 16, fontWeight: '500' as const }}>{bulk.deselect_label}</Text></Pressable>
    {bulk.actions.map(action => <Pressable key={action.id} testID={`catalog-bulk-${action.id}`} accessibilityRole="button" accessibilityLabel={action.label} disabled={busy}
      onPress={() => { if (action.choices) { setChoice(''); setAsking(action) } else void run(action) }} style={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}>
      <Picture name={action.icon} size={20} color={action.tone === 'error' ? ink.accent : ink.text} /></Pressable>)}
  </View> : undefined}>
    <View testID="catalog-bulk-edit" style={{ flex: 1, backgroundColor: ink.background }}>
      <ScrollView contentContainerStyle={{ paddingVertical: 16, paddingHorizontal: gutter }}>
        {failure && !asking ? <Text accessibilityRole="alert" style={{ color: ink.accent, marginBottom: 16 }}>{failure}</Text> : null}
        <TileGrid rows={tiles} ink={ink} press={() => undefined} picking={{ selected, label: bulk.select_label,
          toggle: id => busy ? undefined : setSelected(current => current.includes(id) ? current.filter(other => other !== id) : [...current, id]) }} />
      </ScrollView>
    </View>
    <Modal visible={Boolean(asking?.choices)} transparent animationType="fade" onRequestClose={() => { if (!busy) setAsking(undefined) }}>{asking?.choices ? <>
      <View style={{ flex: 1, justifyContent: 'center', padding: 16, backgroundColor: ink.scrim }}>
        <View role="dialog" accessibilityLabel={asking.label} accessibilityViewIsModal style={{ ...dialogSurface(ink), maxHeight: '90%' }}>
          <Text accessibilityRole="header" style={{ color: ink.text, fontSize: 20, fontWeight: '600' as const }}>{asking.label}</Text>
          <ScrollView contentContainerStyle={{ gap: 8 }}>
            {asking.choices.map(option => <Pressable key={option.value} accessibilityRole="radio" aria-checked={choice === option.value} disabled={busy} onPress={() => setChoice(option.value)}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 8, borderRadius: 12, borderWidth: 1, borderColor: choice === option.value ? ink.text : ink.border }}>
              {option.image ? <Image accessibilityIgnoresInvertColors source={{ uri: option.image }} resizeMode="cover" style={{ width: 48, height: 48, borderRadius: 8, backgroundColor: ink.muted }} />
                : <View style={{ width: 48, height: 48, borderRadius: 8, backgroundColor: ink.muted }} />}
              <Text style={{ flex: 1, color: ink.text, fontSize: 14, lineHeight: 20, fontWeight: '500' as const }}>{option.label}</Text>
            </Pressable>)}
          </ScrollView>
          {failure ? <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text> : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 12 }}>
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => setAsking(undefined)} style={{ padding: 12 }}><Text style={{ color: ink.text }}>{asking.cancel_label}</Text></Pressable>
            <Pressable testID="catalog-bulk-save" accessibilityRole="button" disabled={busy || !choice} onPress={() => void run(asking, asking.choices!.find(option => option.value === choice)!.body)}
              style={{ padding: 12, borderRadius: 8, backgroundColor: !choice ? ink.disabled_fill : ink.text }}>
              {busy ? <ActivityIndicator color={!choice ? ink.disabled : ink.background} /> : <Text style={{ color: !choice ? ink.disabled : ink.background }}>{asking.save_label}</Text>}</Pressable>
          </View>
        </View>
      </View>
    </> : null}</Modal>
    {confirming.dialog}
  </PageSheet>
}
