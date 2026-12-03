import React, { useRef, type ReactNode } from 'react'
import { Modal, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native'
import { X } from './Glyphs'
import type { AgendaScreen } from '../../../shared/today-screen'

export function DocumentSheet({ sheet, background, foreground, busy, dismiss, children }: {
  sheet: NonNullable<AgendaScreen['sheet']>
  background: string
  foreground: string
  busy: boolean
  dismiss(): void
  children: ReactNode
}) {
  const { width } = useWindowDimensions()
  const compact = width < sheet.compact_below
  const radius = sheet.corner_radius
  const closeButton = useRef<React.ComponentRef<typeof Pressable>>(null)
  return <Modal visible transparent animationType={compact ? 'slide' : 'fade'} presentationStyle="overFullScreen"
    accessibilityLabel={sheet.accessibility_label} onRequestClose={dismiss}
    onShow={() => { if (Platform.OS === 'web') closeButton.current?.focus() }}>
    <View style={{ flex: 1, alignItems: 'center', justifyContent: compact ? 'flex-end' : 'center' }}>
      <Pressable accessible={false} focusable={false} tabIndex={-1} disabled={busy} onPress={dismiss}
        style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(16,21,39,0.46)' }]} />
      <View testID={sheet.id} accessibilityViewIsModal onAccessibilityEscape={dismiss} style={{
        backgroundColor: background, width: compact ? '100%' : sheet.max_width, maxWidth: '100%', maxHeight: '92%',
        borderTopLeftRadius: radius, borderTopRightRadius: radius,
        borderBottomLeftRadius: compact ? 0 : radius, borderBottomRightRadius: compact ? 0 : radius,
        overflow: 'hidden', paddingBottom: compact ? 20 : 4,
      }}>
        <ScrollView bounces={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ alignItems: 'center' }}>{children}</ScrollView>
        <Pressable ref={closeButton} accessibilityRole="button" accessibilityLabel={sheet.close_label} testID="dashboard-sheet-close"
          onPress={dismiss} disabled={busy} style={{ position: 'absolute', right: 10, top: 10,
            height: 44, width: 44, justifyContent: 'center', alignItems: 'center' }}>
          <X size={20} color={foreground} />
        </Pressable>
      </View>
    </View>
  </Modal>
}
