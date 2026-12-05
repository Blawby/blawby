import React, { useState } from 'react'
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native'
import type { CatalogScreenAction } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { message, type CatalogInk } from './ink'

export type ConfirmationAction = Extract<CatalogScreenAction, { kind: 'sign_out' | 'delete_account' | 'delete_workspace' }>
export const isConfirmation = (action: CatalogScreenAction): action is ConfirmationAction =>
  action.kind === 'sign_out' || action.kind === 'delete_account' || action.kind === 'delete_workspace'

/** Sign out, delete the account, delete the workspace: the host's session owner performs each, the password check stays Better Auth's. */
export function Confirmation({ action, host, ink, cancel }: { action: ConfirmationAction; host: DashboardHost; ink: CatalogInk; cancel(): void }) {
  const [typed, setTyped] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const needsPassword = action.kind === 'delete_account' && action.requires_password
  const ready = action.kind === 'sign_out' || typed === action.confirmation_value && (!needsPassword || Boolean(password))
  async function confirm() {
    if (busy || !ready) return
    setBusy(true)
    setFailure('')
    try {
      const account = host.account
      if (!account) throw new Error('This host cannot change the account.')
      if (action.kind === 'sign_out') await account.signOut()
      else if (action.kind === 'delete_workspace') {
        await account.deleteWorkspace(action.organization_id)
        await host.openRoute({ to: action.return_path, presentation: 'page', replace: true })
      } else await account.deleteAccount(needsPassword ? password : undefined)
      cancel()
    } catch (cause) { setFailure(message(cause)) }
    finally { setBusy(false) }
  }
  const field = { color: ink.text, borderColor: ink.border, borderWidth: 1, borderRadius: 8, padding: 12 }
  return <View accessibilityLabel={action.label} role="group" style={{ gap: 12, padding: 16, borderWidth: 1, borderColor: ink.border, borderRadius: 12 }}>
    <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600' }}>{action.kind === 'sign_out' ? action.confirmation : action.label}</Text>
    {action.kind !== 'sign_out' && <>
      <Text style={{ color: ink.secondary }}>{action.confirmation}</Text>
      {action.kind === 'delete_account' && action.apple_help && <Pressable accessibilityRole="link"
        onPress={() => void host.openRoute({ to: action.apple_help!.to, presentation: 'external' })}>
        <Text style={{ color: ink.accent, textDecorationLine: 'underline' }}>{action.apple_help.label}</Text></Pressable>}
      {needsPassword && <View style={{ gap: 6 }}>
        <Text style={{ color: ink.text }}>{action.password_label}</Text>
        <TextInput accessibilityLabel={action.password_label} secureTextEntry autoComplete="current-password" editable={!busy}
          value={password} onChangeText={setPassword} style={field} />
      </View>}
      <View style={{ gap: 6 }}>
        <Text style={{ color: ink.text }}>{action.confirmation_label}</Text>
        <TextInput accessibilityLabel={action.confirmation_label} editable={!busy} value={typed} onChangeText={setTyped} style={field} />
      </View>
    </>}
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
      <Pressable accessibilityRole="button" disabled={busy} onPress={cancel} style={{ padding: 12 }}>
        <Text style={{ color: ink.text }}>{action.cancel_label ?? '×'}</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityState={{ disabled: !ready || busy }} disabled={!ready || busy} onPress={() => void confirm()}
        style={{ padding: 12, borderRadius: 8, opacity: ready ? 1 : 0.4, backgroundColor: action.kind === 'sign_out' ? ink.text : ink.accent }}>
        {busy ? <ActivityIndicator /> : <Text style={{ color: ink.background }}>{action.label}</Text>}</Pressable>
    </View>
  </View>
}
