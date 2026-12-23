import React, { useRef, useState, type ReactNode } from 'react'
import { Platform, Pressable, View, useWindowDimensions } from 'react-native'
import { Modal } from './Dialog'
import { FieldScroll } from './KeyboardSpace'
import { X } from './Glyphs'
import type { NotificationSheet } from '../../../shared/today-screen'
import { Backdrop } from './Backdrop'

type Sheet = { id: string } & Pick<NotificationSheet, 'accessibility_label' | 'close_label' | 'compact_below' | 'max_width' | 'corner_radius'>
type Colors = { background: string; foreground: string; scrim: string }

const same = <T extends object>(a: T, b: T) => (Object.keys(a) as (keyof T)[]).every(key => a[key] === b[key]) && Object.keys(a).length === Object.keys(b).length

/**
 * A document's sheet. It stays mounted while closed, so iOS reports its dismissal before another modal presents (Dialog.tsx), and builds its
 * content and footer only while it is open. Until it has a sheet and colors to draw with, it draws nothing.
 */
export function DocumentSheet({ visible, sheet: offered, colors: offeredColors, busy, dismiss, footer, children }: {
  visible: boolean
  sheet: Sheet | undefined
  colors: Colors | undefined
  busy: boolean
  dismiss(): void
  footer?: () => ReactNode
  children: () => ReactNode
}) {
  const { width } = useWindowDimensions()
  const closeButton = useRef<React.ComponentRef<typeof Pressable>>(null)
  // The last sheet drawn: a document read again without its sheet still lets the open one animate out.
  const [drawn, setDrawn] = useState(offered && offeredColors ? { sheet: offered, colors: offeredColors } : undefined)
  if (offered && offeredColors && !(drawn && same(offered, drawn.sheet) && same(offeredColors, drawn.colors))) setDrawn({ sheet: offered, colors: offeredColors })
  if (!drawn) return <Modal visible={false} transparent presentationStyle="overFullScreen" onRequestClose={dismiss} />
  const { sheet, colors: { background, foreground, scrim } } = drawn
  const compact = width < sheet.compact_below
  const radius = sheet.corner_radius
  return <Modal visible={visible && Boolean(offered && offeredColors)} transparent animationType={compact ? 'slide' : 'fade'} presentationStyle="overFullScreen" foot={compact ? 20 : 0}
    accessibilityLabel={sheet.accessibility_label} onRequestClose={dismiss}
    onShow={() => { if (Platform.OS === 'web') closeButton.current?.focus() }}>
    {() => <View style={{ flex: 1, alignItems: 'center', justifyContent: compact ? 'flex-end' : 'center' }}>
      <Backdrop disabled={busy} onPress={dismiss} color={scrim} />
      <View testID={sheet.id} accessibilityViewIsModal onAccessibilityEscape={dismiss} style={{
        backgroundColor: background, width: compact ? '100%' : sheet.max_width, maxWidth: '100%', maxHeight: '92%',
        borderTopLeftRadius: radius, borderTopRightRadius: radius,
        borderBottomLeftRadius: compact ? 0 : radius, borderBottomRightRadius: compact ? 0 : radius,
        overflow: 'hidden', paddingBottom: compact ? 20 : 4,
      }}>
        <FieldScroll style={footer ? { flexGrow: 0, flexShrink: 1 } : undefined} bounces={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ alignItems: 'center' }}>{children()}</FieldScroll>
        {footer?.()}
        <Pressable ref={closeButton} accessibilityRole="button" accessibilityLabel={sheet.close_label} testID="dashboard-sheet-close"
          onPress={dismiss} disabled={busy} style={{ position: 'absolute', right: 10, top: 10,
            height: 44, width: 44, justifyContent: 'center', alignItems: 'center' }}>
          <X size={20} color={foreground} />
        </Pressable>
      </View>
    </View>}
  </Modal>
}
