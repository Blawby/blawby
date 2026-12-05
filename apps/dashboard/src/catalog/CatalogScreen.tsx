import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, ScrollView, Text, useColorScheme, View } from 'react-native'
import { catalogScreenDocumentSchema, type CatalogRow, type CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { Confirmation, isConfirmation, type ConfirmationAction } from './Confirmation'
import { EmptyState, Filters, Toolbar } from './Chrome'
import { DateGrid } from './DateGrid'
import { DeviceNotifications } from './DeviceNotifications'
import { FieldEdits } from './Fields'
import { oauthErrorMessage } from '../../../../shared/oauth-error'
import { message } from './ink'
import { RowGroups } from './Rows'
import { Schedule } from './Schedule'
import { Settings } from './Settings'

/** One server catalog document, the contract installed iOS decodes, rendered once for every family that uses it. */
export function CatalogScreen({ host, endpoint, route, colorScheme, initialDocument }: { host: DashboardHost; endpoint: string; route?: string; colorScheme?: 'light' | 'dark'; initialDocument?: unknown }) {
  const [doc, setDoc] = useState<CatalogScreenDocument | undefined>(() => initialDocument === undefined ? undefined : catalogScreenDocumentSchema.parse(initialDocument))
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
  const saved = useCallback(async () => { await reload(); host.changed?.() }, [reload, host])
  useEffect(() => {
    void reload()
    const stop = host.subscribeRefresh(() => void reload())
    return () => { latest.current++; stop() }
  }, [host, reload])
  useEffect(() => { if (doc) host.titled?.({ title: doc.title, lead: doc.lead, auto_open: doc.auto_open, back_to: doc.back_to }) }, [host, doc?.title, doc?.lead, doc?.auto_open, doc?.back_to])
  const ink = doc?.presentation[scheme === 'dark' ? 'dark' : 'light']
  async function act(run: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setFailure('')
    try { await run() } catch (cause) { setFailure(message(cause)) } finally { setBusy(false) }
  }
  const go = (to: string, replace?: boolean) => void act(() => host.openRoute({ to, presentation: 'page', replace }))
  const refreshSeconds = doc?.filters?.find(filter => filter.value === doc.active_filter)?.document?.refresh_interval_seconds
  useEffect(() => {
    if (!refreshSeconds) return
    const timer = setInterval(() => void reload(), refreshSeconds * 1000)
    return () => clearInterval(timer)
  }, [refreshSeconds, reload])
  const account = () => { if (!host.account) throw new Error('This host cannot change the account.'); return host.account }
  const query = new URLSearchParams((route ?? '').split('?')[1] ?? '')
  const oauth = doc?.rows.some(row => row.action?.kind === 'link_login_provider') ? oauthErrorMessage(query.get('error'), query.get('error_description')) : ''
  function press(row: CatalogRow) {
    const action = row.action
    return act(async () => {
      if (!action) {
        if (row.external_url) await host.openRoute({ to: row.external_url, presentation: 'external' })
        else if (row.to) await host.openRoute({ to: row.to, presentation: 'page' })
      } else if (isConfirmation(action)) setConfirmation(action)
      else if (action.kind === 'link_login_provider') await account().linkProvider(action.provider, action.return_path)
      else if (action.kind === 'revoke_login_session') { await account().revokeSession(action.token); await reload() }
      else if (action.kind === 'request_password_reset') await account().navigate(action.to)
      else if (action.kind === 'reauthenticate') await account().reauthenticate(action.return_path)
      else if (action.kind === 'open_billing_portal') {
        const { url } = await host.request(action.path, 'POST', { return_path: action.return_path }) as { url?: unknown }
        if (typeof url !== 'string' || !url.startsWith('https://billing.stripe.com/')) throw new Error('The billing portal did not return a Stripe link.')
        await account().navigate(url)
      } else throw new Error(`This screen cannot ${action.kind.replaceAll('_', ' ')} yet.`)
    })
  }
  return <View style={{ flex: 1, minHeight: 0, backgroundColor: ink?.background }}>
    {doc && ink ? <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: doc.presentation.gap, paddingVertical: 8 }}>
      {!!(failure || oauth) && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure || oauth}</Text>}
      <Toolbar doc={doc} ink={ink} go={go} />
      <Filters doc={doc} ink={ink} go={go} />
      {doc.date_grid && <DateGrid grid={doc.date_grid} ink={ink} go={to => go(to)} />}
      <EmptyState doc={doc} ink={ink} />
      {doc.notification_control && <DeviceNotifications control={doc.notification_control} host={host} ink={ink} />}
      {!doc.selection && <RowGroups doc={doc} ink={ink} route={route} busy={busy} valueFor={row => row.device_value === 'appearance' ? row.device_value_labels?.[host.appearance?.read() ?? 'system'] : undefined} press={press} />}
      <FieldEdits doc={doc} host={host} ink={ink} saved={saved} />
      {doc.schedule_control && doc.availability_context && <Schedule doc={doc} control={doc.schedule_control} context={doc.availability_context} host={host} ink={ink} route={route} saved={saved} close={() => host.closed?.()} />}
      <Settings doc={doc} host={host} ink={ink} saved={saved} closed={() => host.closed?.()} />
      {confirmation && <Confirmation key={confirmation.kind} action={confirmation} host={host} ink={ink} cancel={() => setConfirmation(undefined)} />}
    </ScrollView> : failure ? <Text accessibilityRole="alert" style={{ padding: 16 }}>{failure}</Text> : <ActivityIndicator />}
  </View>
}
