import React, { useEffect, useRef, useState } from 'react'
import { Pressable, View } from 'react-native'
import { Text } from '../Typography'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { useMessage, Said, type CatalogInk } from './ink'
import type { Confirm } from './Actions'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The business's Google Calendar sync: connect through Better Auth, finish on return, disconnect, retry. */
export function OrganizationCalendar({ data, host, ink, route, saveAndRead, unread, confirm }: { data: NonNullable<CatalogScreenDocument['organization_calendar']>; host: DashboardHost; ink: CatalogInk; route: string | undefined; saveAndRead(): Promise<boolean>; unread: string
  confirm: Confirm }) {
  const say = useMessage(undefined, host)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const handled = useRef<string | null>(null)
  const [path, search] = (route ?? '').split('?')
  const query = new URLSearchParams(search)
  const account = query.has('error') ? null : query.get('account_id')
  const calendar = data.calendar
  const connected = Boolean(calendar && calendar.status !== 'disabled')
  const linked = connected && calendar?.account_id === account
  const post = async (suffix: 'connect' | 'disconnect' | 'sync', body?: Record<string, unknown>) => {
    const result = await host.request(`${data.api_path}/${suffix}`, 'POST', body)
    if (!isRecord(result) || result.success !== true) throw new Said(data.labels.failure)
    return saveAndRead()
  }
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true)
    setFailure('')
    try { return await work() !== false } catch (cause) { setFailure(say(cause, 'write', data.labels.failure)); return false } finally { setBusy(false) }
  }
  const finish = (accountId: string) => run(() => post('connect', { account_id: accountId }))
  // Only the refreshed document confirms the connection, including after a read retry.
  useEffect(() => {
    if (!account) { handled.current = null; return }
    if (busy || unread) return
    if (linked) {
      query.delete('account_id')
      void host.openRoute({ to: path! + (query.size ? '?' + query : ''), presentation: 'page', replace: true })
        .catch((cause: unknown) => setFailure(say(cause, 'write', data.labels.failure)))
      return
    }
    if (handled.current === account) return
    handled.current = account
    void finish(account)
  }, [account, busy, linked, unread])
  const labels = data.labels
  const button = (label: string, onPress: () => void, primary = false) => <Pressable accessibilityRole="button" disabled={busy || Boolean(unread)} onPress={onPress}
    style={{ padding: 12, borderRadius: 8, alignItems: 'center', alignSelf: primary ? 'stretch' : 'flex-start', backgroundColor: primary ? ink.text : ink.card }}><Text style={{ color: primary ? ink.background : ink.text }}>{label}</Text></Pressable>
  const disconnect = async () => {
    if (!await confirm({ title: labels.disconnect, description: labels.disconnect_confirmation, confirmLabel: labels.disconnect, cancelLabel: labels.cancel })) return
    await run(() => post('disconnect'))
  }
  const connect = () => run(() => host.account!.connectCalendar({ integration: 'google-calendar', authorizationPath: data.authorization_path, scopes: data.scopes }))
  const through = data.connected_through
  return <View style={{ gap: 16 }}>
    {!data.entitled && !connected ? labels.locked ? <Text style={{ color: ink.secondary }}>{labels.locked}</Text> : null : connected ? <>
      <View style={{ gap: 4 }}>
        <Text style={{ color: ink.text, fontWeight: '600' }}>{through?.name || through?.email || calendar!.calendar_name}</Text>
        {through?.email ? <Text style={{ color: ink.secondary }}>{through.email}</Text> : null}
        {labels.connected ? <Text style={{ color: ink.secondary }}>{labels.connected}</Text> : null}
        {calendar!.status === 'error' ? <Text accessibilityRole="alert" style={{ color: ink.accent }}>{labels.failure}</Text> : null}
      </View>
      <View style={{ gap: 4 }}><Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600' }}>{labels.checking}</Text>
        <Text style={{ color: ink.text }}>{labels.coverage}</Text><Text style={{ color: ink.secondary }}>{labels.conflict_detail}</Text></View>
      <View style={{ gap: 4 }}><Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600' }}>{labels.bookings}</Text>
        {data.calendar_link ? <Pressable accessibilityRole="link" onPress={() => void host.openRoute({ to: data.calendar_link!, presentation: 'external' })}><Text style={{ color: ink.accent }}>{calendar!.calendar_name}</Text></Pressable>
          : <Text style={{ color: ink.text }}>{calendar!.calendar_name}</Text>}
        <Text style={{ color: ink.secondary }}>{labels.bookings_detail}</Text></View>
      {button(labels.disconnect, () => void disconnect())}
    </> : <>{button(labels.connect, () => void connect(), true)}
      {labels.permission ? <Text style={{ color: ink.secondary }}>{labels.permission}</Text> : null}</>}
    {data.cleanup_pending ? <Text style={{ color: ink.secondary }}>{labels.disconnecting}</Text> : null}
    {account && failure && !linked ? button(labels.retry, () => void finish(account))
      : calendar?.status === 'error' || data.cleanup_pending ? button(labels.retry, () => void run(() => post('sync'))) : null}
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
  </View>
}
