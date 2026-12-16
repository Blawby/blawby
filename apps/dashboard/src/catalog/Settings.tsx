import React, { useEffect, useState } from 'react'
import { Pressable, View } from 'react-native'
import { Text } from '../Typography'
import { ToggleRow } from '../FormControls'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { Button } from '../agreement/ui'
import { TextStep } from '../SaveBar'
import { SheetFooter } from './SheetFooter'
import { useMessage, type CatalogInk } from './ink'

type Appearance = 'system' | 'light' | 'dark'

/** A settings leaf saved as one change: this device's appearance, or a notification category's channels. */
export function Settings({ doc, host, ink, saved, closed, render }: { doc: CatalogScreenDocument; host: DashboardHost; ink: CatalogInk; saved(): Promise<void>; closed(): void; render(content?: React.ReactNode, footer?: React.ReactNode): React.ReactNode }) {
  const say = useMessage()
  // A host that can't keep an appearance draws no appearance choices.
  const appearance = host.appearance && doc.selection === 'single' ? doc.rows.flatMap(row => row.action?.kind === 'set_device_appearance' ? [{ ...row, value: row.action.value }] : []) : []
  const toggles = doc.commit?.kind === 'save_notification_preferences' ? doc.fields.filter(field => field.kind === 'toggle') : []
  const stored = appearance.length ? host.appearance?.read() : undefined
  const [choice, setChoice] = useState<Appearance | undefined>(stored)
  useEffect(() => { setChoice(stored) }, [stored])
  const [draft, setDraft] = useState<Record<string, boolean>>(() => Object.fromEntries(toggles.map(field => [field.key, field.value === 'true'])))
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  useEffect(() => { setDraft(Object.fromEntries(toggles.map(field => [field.key, field.value === 'true']))) }, [doc])
  if (!appearance.length && !toggles.length) return render()
  const dirty = appearance.length ? choice !== undefined && choice !== stored : toggles.some(field => draft[field.key] !== (field.value === 'true'))
  async function save() {
    if (busy || !dirty) return
    setBusy(true)
    setFailure('')
    try {
      const commit = doc.commit
      if (appearance.length && choice !== undefined) {
        host.appearance!.write(choice)
      } else if (commit?.kind === 'save_notification_preferences') {
        await host.request(commit.path, commit.method, { ...commit.body, ...draft })
      }
      await saved()
      if (doc.close_on_save) closed()
    } catch (cause) { setFailure(say(cause)) } finally { setBusy(false) }
  }
  function cancel() {
    setChoice(stored)
    setDraft(Object.fromEntries(toggles.map(field => [field.key, field.value === 'true'])))
    setFailure('')
    closed()
  }
  return render(<View style={{ gap: doc.presentation.gap }}>
    {appearance.length ? <View accessibilityRole="radiogroup" accessibilityLabel={doc.selection_label} style={{ gap: doc.presentation.gap }}>
      {doc.selection_label ? <Text style={{ color: ink.text, fontWeight: '600' }}>{doc.selection_label}</Text> : null}
      {appearance.map(option => <Pressable key={option.id} accessibilityRole="radio" accessibilityLabel={option.label} aria-checked={choice === option.value}
        onPress={() => setChoice(option.value)} style={{ padding: 16, borderRadius: 12, borderWidth: 1, borderColor: choice === option.value ? ink.text : ink.border, gap: 2 }}>
        <Text style={{ color: ink.text, fontWeight: '600' }}>{option.label}</Text>
        {option.summary ? <Text style={{ color: ink.secondary }}>{option.summary}</Text> : null}
      </Pressable>)}
    </View> : <View>{toggles.map((field, index) => <ToggleRow key={field.key} label={field.label} hint={field.hint} last={index === toggles.length - 1} disabled={busy || field.disabled}
      value={draft[field.key] ?? false} setValue={on => setDraft(current => ({ ...current, [field.key]: on }))} ink={ink} />)}</View>}
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
  </View>, <SheetFooter ink={ink} save={<Button testID="catalog-save" ink={ink} primary commit disabled={!dirty} busy={busy}
    label={doc.save_label!} onPress={() => void save()} />}>
    {doc.cancel_label ? <TextStep ink={ink} disabled={busy} label={doc.cancel_label} onPress={cancel} /> : null}
  </SheetFooter>)
}
