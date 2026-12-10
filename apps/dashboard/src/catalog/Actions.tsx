import React, { useRef, useState } from 'react'
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native'
import { Modal } from '../Dialog'
import { activationReviewSchema, type ActivationReview, type CatalogScreenAction } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { message, type CatalogInk } from './ink'
import { useLink } from './link'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
interface Ask { title: string; description: string; confirmLabel: string; cancelLabel: string }

/** A yes-or-no question the screen awaits: resolves true on the confirm button, false on cancel. */
export function useConfirm(ink: CatalogInk | undefined) {
  const [ask, setAsk] = useState<Ask>()
  const settle = useRef<(answer: boolean) => void>(undefined)
  const confirm = (question: Ask) => new Promise<boolean>(resolve => { settle.current = resolve; setAsk(question) })
  const close = (answer: boolean) => { settle.current?.(answer); setAsk(undefined) }
  const dialog = <Modal visible={Boolean(ask)} transparent animationType="fade" onRequestClose={() => close(false)}>
    {ask && ink ? <View style={{ flex: 1, justifyContent: 'center', padding: 16, backgroundColor: ink.scrim }}>
      <View role="dialog" accessibilityLabel={ask.title} accessibilityViewIsModal style={{ gap: 12, padding: 20, borderRadius: 16, backgroundColor: ink.background, maxWidth: 420, width: '100%', alignSelf: 'center' }}>
        <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600', fontSize: 18 }}>{ask.title}</Text>
        <Text style={{ color: ink.secondary }}>{ask.description}</Text>
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 12 }}>
          <Pressable accessibilityRole="button" onPress={() => close(false)} style={{ padding: 12 }}><Text style={{ color: ink.text }}>{ask.cancelLabel}</Text></Pressable>
          <Pressable testID="catalog-confirm" accessibilityRole="button" onPress={() => close(true)} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.accent }}><Text style={{ color: ink.background }}>{ask.confirmLabel}</Text></Pressable>
        </View>
      </View>
    </View> : <View />}
  </Modal>
  return { confirm, dialog }
}

type Activation = Extract<CatalogScreenAction, { kind: 'review_home_activation' }>

/** Turning on homes: the server's quote of what will be billed, then the confirmed write. */
export function ActivationPanel({ action, review, host, ink, cancel, done }: { action: Activation; review: ActivationReview; host: DashboardHost; ink: CatalogInk; cancel(): void; done(sync: boolean): Promise<void> }) {
  const link = useLink()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  async function submit() {
    if (busy || !review.submit_label) return
    const ids = action.targets.map(target => target.product_id)
    setBusy(true)
    setFailure('')
    try {
      const result = await host.request(action.submit_path, 'POST', { product_ids: ids, terms: review.terms })
      if (!isRecord(result) || typeof result.sync_requested !== 'boolean' || !Array.isArray(result.product_ids)
        || result.product_ids.length !== ids.length || !result.product_ids.every((id, index) => id === ids[index])) throw new Error('The listings could not be verified as turned on.')
      await done(result.sync_requested)
    } catch (cause) { setFailure(message(cause)) } finally { setBusy(false) }
  }
  return <View role="group" accessibilityLabel={review.title} style={{ gap: 12, padding: 16, borderWidth: 1, borderColor: ink.border, borderRadius: 12 }}>
    <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600' }}>{review.title}</Text>
    <Text style={{ color: ink.text }}>{review.detail}</Text>
    {action.targets.map(target => <Text key={target.product_id} style={{ color: ink.text }}>• {target.label}</Text>)}
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
      <Pressable accessibilityRole="button" disabled={busy} onPress={cancel} style={{ padding: 12 }}><Text style={{ color: ink.text }}>{review.cancel_label}</Text></Pressable>
      {review.billing_label ? <Pressable {...link(action.billing_to, () => void host.openRoute({ to: action.billing_to, presentation: 'page' }))} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.text }}>
        <Text style={{ color: ink.background }}>{review.billing_label}</Text></Pressable> : null}
      {review.submit_label ? <Pressable accessibilityRole="button" disabled={busy} onPress={() => void submit()} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.text }}>
        {busy ? <ActivityIndicator /> : <Text style={{ color: ink.background }}>{review.submit_label}</Text>}</Pressable> : null}
    </View>
  </View>
}

type Invitation = Extract<CatalogScreenAction, { kind: 'join_invitation' }>

/** Joining a workspace from an invitation link: only this app's accept-invitation link is read, and its invitation opens in the app. */
export function InvitationPanel({ action, host, ink, cancel }: { action: Invitation; host: DashboardHost; ink: CatalogInk; cancel(): void }) {
  const [source, setSource] = useState('')
  const [failure, setFailure] = useState('')
  function join() {
    const origin = host.embeddingOrigin ?? host.apiBaseUrl
    let link: URL
    try { link = new URL(source.trim(), origin) } catch { setFailure(action.error); return }
    if (![origin, 'https://blawby.com'].includes(link.origin) || link.username || link.password || link.hash || !/^\/accept-invitation\/[a-zA-Z0-9_-]+$/.test(link.pathname)) { setFailure(action.error); return }
    void host.openRoute({ to: action.to.replace('{id}', link.pathname.slice('/accept-invitation/'.length)), presentation: 'page' }).catch(cause => setFailure(message(cause)))
  }
  return <View role="group" accessibilityLabel={action.label} style={{ gap: 12, padding: 16, borderWidth: 1, borderColor: ink.border, borderRadius: 12 }}>
    <Text style={{ color: ink.text }}>{action.input_label}</Text>
    <TextInput accessibilityLabel={action.input_label} inputMode="url" autoCapitalize="none" value={source} onChangeText={setSource} onSubmitEditing={join}
      style={{ color: ink.text, borderColor: ink.border, borderWidth: 1, borderRadius: 8, padding: 12 }} />
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
    <View style={{ flexDirection: 'row', gap: 12 }}>
      <Pressable accessibilityRole="button" onPress={cancel} style={{ padding: 12 }}><Text style={{ color: ink.text }}>{action.cancel_label}</Text></Pressable>
      <Pressable accessibilityRole="button" disabled={!source.trim()} onPress={join} style={{ padding: 12, borderRadius: 8, backgroundColor: !source.trim() ? ink.disabled_fill : ink.text }}>
        <Text style={{ color: !source.trim() ? ink.disabled : ink.background }}>{action.submit_label}</Text></Pressable>
    </View>
  </View>
}

export const parseActivationReview = (value: unknown): ActivationReview => {
  if (!isRecord(value)) throw new Error('The activation review could not be read.')
  return activationReviewSchema.parse(value.review)
}
