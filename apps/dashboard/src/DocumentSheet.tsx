import React, { useRef, useState, type ReactNode } from 'react'
import { Platform, Pressable, ScrollView, View, useWindowDimensions } from 'react-native'
import { Modal } from './Dialog'
import { X } from './Glyphs'
import type { NotificationSheet } from '../../../shared/today-screen'
import { Backdrop } from './Backdrop'
import { Round, SheetHandle, SheetTitle } from './SheetHeader'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'

type Sheet = { id: string } & Pick<NotificationSheet, 'accessibility_label' | 'close_label' | 'compact_below' | 'max_width' | 'corner_radius'>
type Colors = { background: string; foreground: string; scrim: string }

const same = <T extends object>(a: T, b: T) => (Object.keys(a) as (keyof T)[]).every(key => a[key] === b[key]) && Object.keys(a).length === Object.keys(b).length

/**
 * A document's sheet. It stays mounted while closed, so iOS reports its dismissal before another modal presents (Dialog.tsx), and builds its
 * content and footer only while it is open. Until it has a sheet and colors to draw with, it draws nothing.
 */
export function DocumentSheet({ visible, sheet: offered, colors: offeredColors, busy, dismiss, titled, footer, children }: {
  visible: boolean
  sheet: Sheet | undefined
  colors: Colors | undefined
  busy: boolean
  dismiss(): void
  /** Draws the sheet's name in the header a pane's sheet has, instead of a Close over content that names itself. */
  titled?: DashboardPresentation['light']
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
  return <Modal visible={visible && Boolean(offered && offeredColors)} transparent animationType={compact ? 'slide' : 'fade'} presentationStyle="overFullScreen"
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
        {titled ? <>
          {compact ? <SheetHandle ink={titled} /> : null}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8 }}>
            <SheetTitle ink={titled} title={sheet.accessibility_label} heading={{ accessibilityRole: 'header' }}
              leave={<Round ref={closeButton} ink={titled} label={sheet.close_label} testID="dashboard-sheet-close" disabled={busy} onPress={dismiss}><X size={20} color={titled.text} /></Round>} />
            <View style={{ width: 40 }} />
          </View>
        </> : null}
        <ScrollView style={footer ? { flexGrow: 0, flexShrink: 1 } : undefined} bounces={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ alignItems: 'center' }}>{children()}</ScrollView>
        {footer?.()}
        {titled ? null : <Pressable ref={closeButton} accessibilityRole="button" accessibilityLabel={sheet.close_label} testID="dashboard-sheet-close"
          onPress={dismiss} disabled={busy} style={{ position: 'absolute', right: 10, top: 10,
            height: 44, width: 44, justifyContent: 'center', alignItems: 'center' }}>
          <X size={20} color={foreground} />
        </Pressable>}
      </View>
    </View>}
  </Modal>
}
