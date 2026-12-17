import React, { useRef, useState, type ReactNode } from 'react'
import { Platform, Pressable, ScrollView, View, useWindowDimensions } from 'react-native'
import { Modal } from './Dialog'
import { X } from './Glyphs'
import type { NotificationSheet } from '../../../shared/today-screen'
import { Backdrop } from './Backdrop'

export function DocumentSheet({ sheet, background, foreground, scrim, busy, dismiss, footer, children }: {
  sheet: { id: string } & Pick<NotificationSheet, 'accessibility_label' | 'close_label' | 'compact_below' | 'max_width' | 'corner_radius'>
  background: string
  foreground: string
  scrim: string
  busy: boolean
  dismiss(): void
  footer?: ReactNode
  children: ReactNode
}) {
  const { width } = useWindowDimensions()
  const compact = width < sheet.compact_below
  const radius = sheet.corner_radius
  const [shown, setShown] = useState(false)
  const closeButton = useRef<React.ComponentRef<typeof Pressable>>(null)
  return <Modal visible transparent animationType={compact ? 'slide' : 'fade'} presentationStyle="overFullScreen"
    accessibilityLabel={sheet.accessibility_label} onRequestClose={dismiss}
    onShow={() => { setShown(true); if (Platform.OS === 'web') closeButton.current?.focus() }}>
    <View pointerEvents={shown ? 'auto' : 'none'} style={{ flex: 1, opacity: shown ? 1 : 0, alignItems: 'center', justifyContent: compact ? 'flex-end' : 'center' }}>
      <Backdrop disabled={busy} onPress={dismiss} color={scrim} />
      <View testID={sheet.id} accessibilityViewIsModal onAccessibilityEscape={dismiss} style={{
        backgroundColor: background, width: compact ? '100%' : sheet.max_width, maxWidth: '100%', maxHeight: '92%',
        borderTopLeftRadius: radius, borderTopRightRadius: radius,
        borderBottomLeftRadius: compact ? 0 : radius, borderBottomRightRadius: compact ? 0 : radius,
        overflow: 'hidden', paddingBottom: compact ? 20 : 4,
      }}>
        <ScrollView style={footer ? { flexGrow: 0, flexShrink: 1 } : undefined} bounces={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ alignItems: 'center' }}>{children}</ScrollView>
        {footer}
        <Pressable ref={closeButton} accessibilityRole="button" accessibilityLabel={sheet.close_label} testID="dashboard-sheet-close"
          onPress={dismiss} disabled={busy} style={{ position: 'absolute', right: 10, top: 10,
            height: 44, width: 44, justifyContent: 'center', alignItems: 'center' }}>
          <X size={20} color={foreground} />
        </Pressable>
      </View>
    </View>
  </Modal>
}
