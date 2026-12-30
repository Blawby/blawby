import React, { useEffect, useState } from 'react'
import { Pressable, View } from 'react-native'
import { Text } from '../Typography'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { Button } from '../agreement/ui'
import { TextStep } from '../SaveBar'
import { SheetFooter } from './SheetFooter'
import { useMessage, type CatalogInk } from './ink'

type Appearance = 'system' | 'light' | 'dark'

/** This device's appearance, kept by the host. */
export function Settings({ doc, host, ink, saved, closed, render }: { doc: CatalogScreenDocument; host: DashboardHost; ink: CatalogInk; saved(): Promise<void>; closed(): void; render(content?: React.ReactNode, footer?: React.ReactNode): React.ReactNode }) {
  const say = useMessage()
  // A host that can't keep an appearance draws no appearance choices.
  const appearance = host.appearance && doc.selection === 'single' ? doc.rows.flatMap(row => row.action?.kind === 'set_device_appearance' ? [{ ...row, value: row.action.value }] : []) : []
  const stored = appearance.length ? host.appearance?.read() : undefined
  const [choice, setChoice] = useState<Appearance | undefined>(stored)
  useEffect(() => { setChoice(stored) }, [stored])
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  if (!appearance.length) return render()
  const dirty = choice !== undefined && choice !== stored
  async function save() {
    if (busy || !dirty) return
    setBusy(true)
    setFailure('')
    try {
      if (choice !== undefined) host.appearance!.write(choice)
      await saved()
      if (doc.close_on_save) closed()
    } catch (cause) { setFailure(say(cause)) } finally { setBusy(false) }
  }
  function cancel() {
    setChoice(stored)
    setFailure('')
    closed()
  }
  return render(<View style={{ gap: doc.presentation.gap }}>
    <View accessibilityRole="radiogroup" accessibilityLabel={doc.selection_label} style={{ gap: doc.presentation.gap }}>
      {doc.selection_label ? <Text style={{ color: ink.text, fontWeight: '600' }}>{doc.selection_label}</Text> : null}
      {appearance.map(option => <Pressable key={option.id} accessibilityRole="radio" accessibilityLabel={option.label} aria-checked={choice === option.value}
        onPress={() => setChoice(option.value)} style={{ padding: 16, borderRadius: 12, borderWidth: 1, borderColor: choice === option.value ? ink.text : ink.border, gap: 2 }}>
        <Text style={{ color: ink.text, fontWeight: '600' }}>{option.label}</Text>
        {option.summary ? <Text style={{ color: ink.secondary }}>{option.summary}</Text> : null}
      </Pressable>)}
    </View>
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
  </View>, <SheetFooter ink={ink} save={<Button testID="catalog-save" ink={ink} primary commit disabled={!dirty} busy={busy}
    label={doc.save_label!} onPress={() => void save()} />}>
    {doc.cancel_label ? <TextStep ink={ink} disabled={busy} label={doc.cancel_label} onPress={cancel} /> : null}
  </SheetFooter>)
}
