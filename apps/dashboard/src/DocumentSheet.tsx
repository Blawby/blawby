import React, { useRef, useState, type ReactNode } from 'react'
import { Platform, View, useWindowDimensions, type Pressable } from 'react-native'
import { Modal } from './Dialog'
import { FieldScroll } from './KeyboardSpace'
import type { NotificationSheet } from '../../../shared/today-screen'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import { Backdrop } from './Backdrop'
import { SheetHandle, SheetHeader } from './SheetHeader'

type Sheet = { id: string } & Pick<NotificationSheet, 'accessibility_label' | 'close_label' | 'compact_below' | 'max_width' | 'corner_radius'>
type Ink = DashboardPresentation['light']

const same = <T extends object>(a: T, b: T) => (Object.keys(a) as (keyof T)[]).every(key => a[key] === b[key]) && Object.keys(a).length === Object.keys(b).length

/**
 * A document's sheet: its name and Close in the header every sheet has, over its content. It stays mounted while closed, so iOS reports its
 * dismissal before another modal presents (Dialog.tsx), and builds its content and footer only while it is open. Until it has a sheet and an ink
 * to draw with, it draws nothing.
 */
export function DocumentSheet({ visible, sheet: offered, ink: offeredInk, surface = 'background', busy, dismiss, dismissed, footer, children }: {
  visible: boolean
  sheet: Sheet | undefined
  ink: Ink | undefined
  /** The ground it is drawn on. */
  surface?: 'background' | 'card'
  busy: boolean
  dismiss(): void
  /** Told once it has left and the keyboard is back where it opened from. */
  dismissed?(): void
  footer?: () => ReactNode
  children: () => ReactNode
}) {
  const { width } = useWindowDimensions()
  const closeButton = useRef<React.ComponentRef<typeof Pressable>>(null)
  // The last sheet drawn: a document read again without its sheet still lets the open one animate out.
  const [drawn, setDrawn] = useState(offered && offeredInk ? { sheet: offered, ink: offeredInk } : undefined)
  if (offered && offeredInk && !(drawn && same(offered, drawn.sheet) && same(offeredInk, drawn.ink))) setDrawn({ sheet: offered, ink: offeredInk })
  if (!drawn) return <Modal visible={false} transparent presentationStyle="overFullScreen" onRequestClose={dismiss} />
  const { sheet, ink } = drawn
  const compact = width < sheet.compact_below
  const radius = sheet.corner_radius
  return <Modal visible={visible && Boolean(offered && offeredInk)} transparent animationType={compact ? 'slide' : 'fade'} presentationStyle="overFullScreen"
    accessibilityLabel={sheet.accessibility_label} onRequestClose={dismiss} onDismiss={dismissed}
    onShow={() => { if (Platform.OS === 'web') closeButton.current?.focus() }}>
    {() => <View style={{ flex: 1, alignItems: 'center', justifyContent: compact ? 'flex-end' : 'center' }}>
      <Backdrop disabled={busy} onPress={dismiss} color={ink.scrim} />
      <View testID={sheet.id} accessibilityViewIsModal onAccessibilityEscape={dismiss} style={{
        backgroundColor: ink[surface], width: compact ? '100%' : sheet.max_width, maxWidth: '100%', maxHeight: '92%',
        borderTopLeftRadius: radius, borderTopRightRadius: radius,
        borderBottomLeftRadius: compact ? 0 : radius, borderBottomRightRadius: compact ? 0 : radius,
        overflow: 'hidden', paddingBottom: compact ? 20 : 4,
      }}>
        {compact ? <SheetHandle ink={ink} /> : null}
        <SheetHeader ref={closeButton} ink={ink} title={sheet.accessibility_label} closeLabel={sheet.close_label} onClose={dismiss} disabled={busy} />
        <FieldScroll style={{ flexGrow: 0, flexShrink: 1 }} bounces={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ alignItems: 'center' }}>{children()}</FieldScroll>
        {footer?.()}
      </View>
    </View>}
  </Modal>
}
