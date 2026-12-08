import React, { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { CatalogScreenAction } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { message, type CatalogInk } from './ink'
import { TextField } from '../FormControls'
import { SaveBar, SurfaceInset, TextStep } from '../SaveBar'
import { Button } from '../agreement/ui'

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
  return <View accessibilityLabel={action.label} role="group" style={{ gap: 12, padding: 16, borderWidth: 1, borderColor: ink.border, borderRadius: 12 }}>
    <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600' }}>{action.kind === 'sign_out' ? action.confirmation : action.label}</Text>
    {action.kind !== 'sign_out' && <>
      <Text style={{ color: ink.secondary }}>{action.confirmation}</Text>
      {action.kind === 'delete_account' && action.apple_help && <Pressable accessibilityRole="link"
        onPress={() => void host.openRoute({ to: action.apple_help!.to, presentation: 'external' })}>
        <Text style={{ color: ink.accent, textDecorationLine: 'underline' }}>{action.apple_help.label}</Text></Pressable>}
      {needsPassword && <View style={{ gap: 6 }}>
        <Text style={{ color: ink.text }}>{action.password_label}</Text>
        <TextField accessibilityLabel={action.password_label} secureTextEntry autoComplete="current-password" editable={!busy}
          value={password} onChangeText={setPassword} ink={ink} />
      </View>}
      <View style={{ gap: 6 }}>
        <Text style={{ color: ink.text }}>{action.confirmation_label}</Text>
        <TextField accessibilityLabel={action.confirmation_label} editable={!busy} value={typed} onChangeText={setTyped} ink={ink} />
      </View>
    </>}
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
    {/* The confirmation is a card inside the pane, so its bar keeps to the card. */}
    <SurfaceInset.Provider value={0}><SaveBar ink={ink} save={<Button ink={ink} primary danger={action.kind !== 'sign_out'} commit disabled={!ready} busy={busy} label={action.label} onPress={() => void confirm()} />}>
      <TextStep ink={ink} disabled={busy} label={action.cancel_label} onPress={cancel} />
    </SaveBar></SurfaceInset.Provider>
  </View>
}
