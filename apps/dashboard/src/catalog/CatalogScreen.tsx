import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, ScrollView, Text, useColorScheme, View } from 'react-native'
import { catalogScreenDocumentSchema, type CatalogRow, type CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { Confirmation, isConfirmation, type ConfirmationAction } from './Confirmation'
import { FieldEdits } from './Fields'
import { message } from './ink'
import { RowGroups } from './Rows'

/** One server catalog document, the contract installed iOS decodes, rendered once for every family that uses it. */
export function CatalogScreen({ host, endpoint, route, colorScheme }: { host: DashboardHost; endpoint: string; route?: string; colorScheme?: 'light' | 'dark' }) {
  const [doc, setDoc] = useState<CatalogScreenDocument>()
  const [failure, setFailure] = useState('')
  const [confirmation, setConfirmation] = useState<ConfirmationAction>()
  const [busy, setBusy] = useState(false)
  const latest = useRef(0)
  const systemScheme = useColorScheme()
  const scheme = colorScheme ?? systemScheme
  const reload = useCallback(async () => {
    const read = ++latest.current
    try {
      const parsed = catalogScreenDocumentSchema.parse(await host.request(endpoint))
      if (latest.current === read) { setDoc(parsed); setFailure('') }
    } catch (cause) { if (latest.current === read) setFailure(message(cause)) }
  }, [host, endpoint])
  useEffect(() => {
    void reload()
    const stop = host.subscribeRefresh(() => void reload())
    return () => { latest.current++; stop() }
  }, [host, reload])
  useEffect(() => { if (doc) host.titled?.({ title: doc.title, auto_open: doc.auto_open, back_to: doc.back_to }) }, [host, doc?.title, doc?.auto_open, doc?.back_to])
  const ink = doc?.presentation[scheme === 'dark' ? 'dark' : 'light']
  async function act(run: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setFailure('')
    try { await run() } catch (cause) { setFailure(message(cause)) } finally { setBusy(false) }
  }
  function press(row: CatalogRow) {
    const action = row.action
    return act(async () => {
      if (!action) {
        if (row.external_url) await host.openRoute({ to: row.external_url, presentation: 'external' })
        else if (row.to) await host.openRoute({ to: row.to, presentation: 'page' })
      } else if (isConfirmation(action)) setConfirmation(action)
      else throw new Error(`This screen cannot ${action.kind.replaceAll('_', ' ')} yet.`)
    })
  }
  return <View style={{ flex: 1, minHeight: 0, backgroundColor: ink?.background }}>
    {doc && ink ? <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: doc.presentation.gap, paddingVertical: 8 }}>
      {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
      <RowGroups doc={doc} ink={ink} route={route} busy={busy} valueFor={row => row.device_value === 'appearance' ? row.device_value_labels?.[host.appearance?.read() ?? 'system'] : undefined} press={press} />
      <FieldEdits doc={doc} host={host} ink={ink} saved={reload} />
      {confirmation && <Confirmation key={confirmation.kind} action={confirmation} host={host} ink={ink} cancel={() => setConfirmation(undefined)} />}
    </ScrollView> : failure ? <Text accessibilityRole="alert" style={{ padding: 16 }}>{failure}</Text> : <ActivityIndicator />}
  </View>
}
