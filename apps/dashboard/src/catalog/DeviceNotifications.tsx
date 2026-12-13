import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { NotificationControl } from '../../../../shared/device-notifications'
import type { DashboardHost, DeviceCommand, DeviceSnapshot } from '../host'
import { commands } from '../Layout'
import { message, useUnreachable, type CatalogInk } from './ink'

/** This device's notification state and the actions the server names for it, read and driven through the host. */
export function DeviceNotifications({ control, host, ink }: { control: NotificationControl; host: DashboardHost; ink: CatalogInk }) {
  const unreachable = useUnreachable()
  const [device, setDevice] = useState<DeviceSnapshot>()
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const revision = useRef(0)
  const read = useCallback(async (command: DeviceCommand, retry = false) => {
    const mine = ++revision.current
    try {
      const snapshot = await host.device(command, retry)
      if (mine === revision.current) { setDevice(snapshot); setFailure('') }
    } catch (cause) { if (mine === revision.current) setFailure(message(cause, unreachable)) }
  }, [host])
  useEffect(() => {
    void read('notificationState')
    const stop = host.subscribeDevice(() => void read('notificationState'))
    return () => { revision.current++; stop() }
  }, [host, read])
  const current = device && control.states[device.status]
  async function perform(command: DeviceCommand) {
    if (busy) return
    setBusy(true)
    try { await read(command, command === 'notificationState') } finally { setBusy(false) }
  }
  return <View accessibilityLabel={control.title} role="group" style={{ gap: control.presentation.gap, maxWidth: control.max_width, padding: control.presentation.card_padding,
    borderRadius: control.presentation.corner_radius, backgroundColor: ink.card }}>
    <Text accessibilityRole="header" style={{ color: ink.text, fontSize: control.presentation.title_size, fontWeight: '600' }}>{control.title}</Text>
    {current ? <Text accessibilityRole="summary" style={{ color: ink.secondary, fontSize: control.presentation.body_size }}>{current.detail}</Text> : null}
    {(failure || device?.error) ? <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure || device?.error}</Text> : null}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: control.presentation.gap }}>
      {current?.actions.map(action => <Pressable key={action.kind} accessibilityRole="button" disabled={busy} onPress={() => void perform(commands[action.kind])}
        style={{ backgroundColor: ink.text, borderRadius: control.button.corner_radius, minHeight: control.button.min_height, paddingHorizontal: control.button.horizontal_padding, justifyContent: 'center' }}>
        <Text style={{ color: ink.background, fontSize: control.button.label_size }}>{action.label}</Text></Pressable>)}
    </View>
  </View>
}
