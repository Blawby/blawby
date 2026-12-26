import React, { useRef, useState } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { Text, TextInput } from '../Typography'
import { Backdrop } from '../Backdrop'
import { dialogSurface, Modal } from '../Dialog'
import { X } from '../Glyphs'
import { Round } from '../SheetHeader'
import { activationReviewSchema, type ActivationReview, type CatalogScreenAction } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { useMessage, type CatalogInk } from './ink'
import { useLink } from './link'

interface Ask { title: string; description: string; confirmLabel: string; cancelLabel: string; closeLabel?: string }

export type Confirm = (question: Ask) => Promise<boolean | undefined>

/** A two-way question the screen awaits: resolves true on the confirm button, false on the other, and undefined when it is closed without an answer. */
export function useConfirm(ink: CatalogInk | undefined) {
  const [ask, setAsk] = useState<Ask>()
  const settle = useRef<(answer?: boolean) => void>(undefined)
  const confirm: Confirm = question => new Promise(resolve => { settle.current = resolve; setAsk(question) })
  const close = (answer?: boolean) => { settle.current?.(answer); setAsk(undefined) }
  const dialog = <Modal visible={Boolean(ask)} transparent animationType="fade" onRequestClose={() => close()}>
    {ask && ink ? <View style={{ flex: 1, justifyContent: 'center', padding: 16, backgroundColor: ask.closeLabel ? undefined : ink.scrim }}>
      {ask.closeLabel && <Backdrop onPress={() => close()} color={ink.scrim} />}
      <View role="dialog" accessibilityLabel={ask.title} accessibilityViewIsModal onAccessibilityEscape={() => close()} style={{ ...dialogSurface(ink), maxWidth: 420 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text accessibilityRole="header" style={{ flex: 1, color: ink.text, fontWeight: '600', fontSize: 18 }}>{ask.title}</Text>
          {ask.closeLabel && <Round ink={ink} label={ask.closeLabel} onPress={() => close()}><X size={18} color={ink.text} /></Round>}
        </View>
        <Text style={{ color: ink.secondary }}>{ask.description}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 12 }}>
          <Pressable accessibilityRole="button" onPress={() => close(false)} style={{ flexShrink: 1, padding: 12 }}><Text style={{ color: ink.text }}>{ask.cancelLabel}</Text></Pressable>
          <Pressable testID="catalog-confirm" accessibilityRole="button" onPress={() => close(true)} style={{ flexShrink: 1, maxWidth: '100%', padding: 12, borderRadius: 8, backgroundColor: ink.accent }}><Text style={{ color: ink.background }}>{ask.confirmLabel}</Text></Pressable>
        </View>
      </View>
    </View> : <View />}
  </Modal>
  return { confirm, dialog }
}

type Activation = Extract<CatalogScreenAction, { kind: 'review_home_activation' }>

/** Turning on homes: the server's quote of what will be billed, then the confirmed write. */
export function ActivationPanel({ action, review, host, ink, cancel, done }: { action: Activation; review: ActivationReview; host: DashboardHost; ink: CatalogInk; cancel(): void; done(sync: boolean): Promise<void> }) {
  const say = useMessage()
  const link = useLink()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  async function submit() {
    if (busy || !review.submit_label) return
    const ids = action.targets.map(target => target.product_id)
    setBusy(true)
    setFailure('')
    try {
      const result = await host.request(action.submit_path, 'POST', { product_ids: ids, terms: review.terms }) as { sync_requested: boolean }
      await done(result.sync_requested)
    } catch (cause) { setFailure(say(cause)) } finally { setBusy(false) }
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
  const say = useMessage()
  const [source, setSource] = useState('')
  const [failure, setFailure] = useState('')
  function join() {
    const origin = host.embeddingOrigin ?? host.apiBaseUrl
    let link: URL
    try { link = new URL(source.trim(), origin) } catch { setFailure(action.error); return }
    if (![origin, 'https://blawby.com'].includes(link.origin) || link.username || link.password || link.hash || !/^\/accept-invitation\/[a-zA-Z0-9_-]+$/.test(link.pathname)) { setFailure(action.error); return }
    void host.openRoute({ to: action.to.replace('{id}', link.pathname.slice('/accept-invitation/'.length)), presentation: 'page' }).catch(cause => setFailure(say(cause)))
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

export const parseActivationReview = (value: unknown): ActivationReview => activationReviewSchema.parse((value as { review: unknown }).review)
