import React, { useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { message, type CatalogInk } from './ink'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The business's Google Calendar sync: connect through Better Auth, finish on return, disconnect, retry. */
export function OrganizationCalendar({ doc, host, ink, route, saved, confirm }: { doc: CatalogScreenDocument; host: DashboardHost; ink: CatalogInk; route: string | undefined; saved(): Promise<void>
  confirm(question: { title: string; description: string; confirmLabel: string; cancelLabel: string }): Promise<boolean> }) {
  const data = doc.organization_calendar
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const finishing = useRef(false)
  const account = new URLSearchParams((route ?? '').split('?')[1] ?? '').get('account_id')
  const path = (route ?? '').split('?')[0]!
  const post = async (suffix: string, body?: Record<string, unknown>) => {
    const result = await host.request(`${data!.api_path}/${suffix}`, 'POST', body)
    if (!isRecord(result) || result.success !== true) throw new Error('Google Calendar could not be updated.')
  }
  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    setFailure('')
    try { await work(); await saved() } catch (cause) { setFailure(message(cause)) } finally { setBusy(false) }
  }
  // Returning from Google: the account Better Auth just linked is the one to connect.
  useEffect(() => {
    if (!data || !account || finishing.current) return
    finishing.current = true
    void run(async () => { await post('connect', { account_id: account }); await host.openRoute({ to: path, presentation: 'page', replace: true }) })
  }, [account, data])
  if (!data) return null
  const calendar = data.calendar
  const connected = Boolean(calendar && calendar.status !== 'disabled')
  const labels = data.labels
  const button = (label: string, onPress: () => void, primary = false) => <Pressable accessibilityRole="button" disabled={busy} onPress={onPress}
    style={{ padding: 12, borderRadius: 8, alignSelf: 'flex-start', backgroundColor: primary ? ink.text : ink.card }}><Text style={{ color: primary ? ink.background : ink.text }}>{label}</Text></Pressable>
  const disconnect = async () => {
    if (!await confirm({ title: labels.disconnect, description: labels.disconnect_confirmation, confirmLabel: labels.disconnect, cancelLabel: labels.cancel })) return
    await run(() => post('disconnect'))
  }
  const connect = () => run(() => host.account!.connectIntegration('google', data.scopes, { access_type: 'offline', prompt: 'consent select_account' }, path))
  const through = data.connected_through
  return <View style={{ gap: 16 }}>
    {!data.entitled && !connected ? <View style={{ gap: 8, padding: 16, borderRadius: 12, backgroundColor: ink.card }}>
      {labels.locked ? <Text style={{ color: ink.secondary }}>{labels.locked}</Text> : null}
      {data.billing_to ? <Pressable accessibilityRole="button" onPress={() => void host.openRoute({ to: data.billing_to!, presentation: 'page' })}><Text style={{ color: ink.accent, textDecorationLine: 'underline' }}>{labels.billing}</Text></Pressable> : null}
    </View> : connected ? <>
      <View style={{ gap: 4 }}>
        <Text style={{ color: ink.text, fontWeight: '600' }}>{through?.name || through?.email || calendar!.calendar_name}</Text>
        {through?.email ? <Text style={{ color: ink.secondary }}>{through.email}</Text> : null}
        {calendar!.last_error ? <Text accessibilityRole="alert" style={{ color: ink.accent }}>{calendar!.last_error}</Text> : null}
      </View>
      <View style={{ gap: 4 }}><Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600' }}>{labels.checking}</Text>
        <Text style={{ color: ink.text }}>{labels.coverage}</Text><Text style={{ color: ink.secondary }}>{labels.conflict_detail}</Text></View>
      <View style={{ gap: 4 }}><Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600' }}>{labels.bookings}</Text>
        {data.calendar_link ? <Pressable accessibilityRole="link" onPress={() => void host.openRoute({ to: data.calendar_link!, presentation: 'external' })}><Text style={{ color: ink.accent }}>{calendar!.calendar_name}</Text></Pressable>
          : <Text style={{ color: ink.text }}>{calendar!.calendar_name}</Text>}
        <Text style={{ color: ink.secondary }}>{labels.bookings_detail}</Text></View>
      {button(labels.disconnect, () => void disconnect())}
    </> : button(labels.connect, () => void connect(), true)}
    {data.cleanup_pending ? <Text style={{ color: ink.secondary }}>{labels.disconnecting}</Text> : null}
    {calendar?.status === 'error' || data.cleanup_pending || failure ? button(labels.retry, () => void run(() => post('sync'))) : null}
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
  </View>
}
