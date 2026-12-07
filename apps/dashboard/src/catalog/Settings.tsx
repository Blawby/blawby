import React, { useEffect, useState } from 'react'
import { ActivityIndicator, Pressable, Switch, Text, View } from 'react-native'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { message, type CatalogInk } from './ink'

type Appearance = 'system' | 'light' | 'dark'

/** A settings leaf saved as one change: this device's appearance, or a notification category's channels. */
export function Settings({ doc, host, ink, saved, closed }: { doc: CatalogScreenDocument; host: DashboardHost; ink: CatalogInk; saved(): Promise<void>; closed(): void }) {
  const appearance = doc.selection === 'single' ? doc.rows.flatMap(row => row.action?.kind === 'set_device_appearance' ? [{ ...row, value: row.action.value }] : []) : []
  const toggles = doc.commit?.kind === 'save_notification_preferences' ? doc.fields.filter(field => field.kind === 'toggle') : []
  // The device's own preference is read once the screen is on the device, so the server's markup and the first client render agree.
  const [onDevice, setOnDevice] = useState(false)
  useEffect(() => { setOnDevice(true) }, [])
  const stored = onDevice && appearance.length ? host.appearance?.read() : undefined
  const [choice, setChoice] = useState<Appearance | undefined>()
  useEffect(() => { setChoice(stored) }, [stored])
  const [draft, setDraft] = useState<Record<string, boolean>>(() => Object.fromEntries(toggles.map(field => [field.key, field.value === 'true'])))
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  useEffect(() => { setDraft(Object.fromEntries(toggles.map(field => [field.key, field.value === 'true']))) }, [doc])
  if (!appearance.length && !toggles.length) return null
  const dirty = appearance.length ? choice !== stored : toggles.some(field => draft[field.key] !== (field.value === 'true'))
  async function save() {
    if (busy || !dirty) return
    setBusy(true)
    setFailure('')
    try {
      const commit = doc.commit
      if (appearance.length) {
        if (!host.appearance || !choice || !appearance.some(option => option.value === choice)) throw new Error('Choose an available appearance.')
        host.appearance.write(choice)
      } else if (commit?.kind === 'save_notification_preferences') {
        const response = await host.request(commit.path, commit.method, { ...commit.body, ...draft })
        if (!response || typeof response !== 'object' || !('preferences' in response) || !('labels' in response)) throw new Error('The server did not confirm the notification settings.')
      }
      await saved()
      if (doc.close_on_save) closed()
    } catch (cause) { setFailure(message(cause)) } finally { setBusy(false) }
  }
  function cancel() {
    setChoice(stored)
    setDraft(Object.fromEntries(toggles.map(field => [field.key, field.value === 'true'])))
    setFailure('')
  }
  return <View style={{ gap: doc.presentation.gap }}>
    {appearance.length ? <View accessibilityRole="radiogroup" accessibilityLabel={doc.selection_label} style={{ gap: doc.presentation.gap }}>
      {doc.selection_label ? <Text style={{ color: ink.text, fontWeight: '600' }}>{doc.selection_label}</Text> : null}
      {appearance.map(option => <Pressable key={option.id} accessibilityRole="radio" accessibilityLabel={option.label} aria-checked={choice === option.value}
        onPress={() => setChoice(option.value)} style={{ padding: 16, borderRadius: 12, borderWidth: 1, borderColor: choice === option.value ? ink.text : ink.border, gap: 2 }}>
        <Text style={{ color: ink.text, fontWeight: '600' }}>{option.label}</Text>
        {option.summary ? <Text style={{ color: ink.secondary }}>{option.summary}</Text> : null}
      </Pressable>)}
    </View> : toggles.map(field => <View key={field.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: ink.border }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: ink.text, fontWeight: '500' }}>{field.label}</Text>
        {field.hint ? <Text style={{ color: ink.secondary }}>{field.hint}</Text> : null}
      </View>
      <Switch accessibilityLabel={field.label} disabled={busy || field.disabled} value={draft[field.key] ?? false} onValueChange={on => setDraft(current => ({ ...current, [field.key]: on }))} />
    </View>)}
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
    <View style={{ flexDirection: 'row', gap: 12 }}>
      {doc.cancel_label ? <Pressable accessibilityRole="button" disabled={busy || !dirty} onPress={cancel} style={{ padding: 12 }}><Text style={{ color: ink.text }}>{doc.cancel_label}</Text></Pressable> : null}
      <Pressable testID="catalog-save" accessibilityRole="button" aria-disabled={!dirty || busy} disabled={!dirty || busy} onPress={() => void save()}
        style={{ padding: 12, borderRadius: 8, backgroundColor: ink.text, opacity: dirty ? 1 : 0.4 }}>
        {busy ? <ActivityIndicator /> : <Text style={{ color: ink.background }}>{doc.save_label}</Text>}</Pressable>
    </View>
  </View>
}
