import React, { type ReactNode, type Ref } from 'react'
import { Pressable, View, type ViewStyle } from 'react-native'
import { Text } from './Typography'
import { useLink } from './catalog/link'
import { X } from './Glyphs'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'

type Ink = DashboardPresentation['light']

export function Round({ ref, ink, label, testID, to, disabled, expanded, fill = ink.card, onPress, children }: { ref?: Ref<React.ComponentRef<typeof Pressable>>; ink: Ink; fill?: string; label: string; testID?: string; to?: string; disabled?: boolean; expanded?: boolean; onPress(): void; children: ReactNode }) {
  const link = useLink()
  return <Pressable ref={ref} accessibilityLabel={label} testID={testID} disabled={disabled} aria-disabled={disabled} {...(to && !disabled ? link(to, onPress) : { accessibilityRole: 'button' as const, onPress })}
    {...(expanded === undefined ? {} : { 'aria-expanded': expanded, 'aria-haspopup': 'menu' as const })}
    style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: fill }}>{children}</Pressable>
}

/** The bar a sheet is drawn down by, at its top. */
export const SheetHandle = ({ ink, display, compact }: { ink: Ink; display?: ViewStyle['display']; compact?: boolean }) =>
  <View style={{ display, alignSelf: 'center', width: 48, height: 6, borderRadius: 3, marginTop: compact ? 8 : 16, backgroundColor: ink.border }} />

/** A sheet's title, centred, after the control that leaves it. */
export function SheetTitle({ ink, title, leave, compact, heading }: { ink: Ink; title: string; leave: ReactNode; compact?: boolean; heading: React.ComponentProps<typeof Text> & { 'aria-level'?: number } }) {
  return <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 'auto', minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: compact ? 8 : 12 }}>
    {leave}
    <Text {...heading} style={{ color: ink.text, outlineStyle: 'solid', outlineWidth: 0, fontWeight: '600', flexGrow: 1, flexShrink: 1, flexBasis: 'auto', minWidth: 0, textAlign: 'center', fontSize: 16 }}>{title}</Text>
  </View>
}

/** The header of a sheet that is not a pane: its title, centred, and Close at its top left. */
export function SheetHeader({ ref, ink, title, closeLabel, onClose, disabled, actions }: { ref?: Ref<React.ComponentRef<typeof Pressable>>; ink: Ink; title: string; closeLabel: string; onClose(): void; disabled?: boolean
  /** What it holds opposite Close. */
  actions?: ReactNode }) {
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8 }}>
    <SheetTitle ink={ink} title={title} heading={{ accessibilityRole: 'header', 'aria-level': 2 }}
      leave={<Round ref={ref} ink={ink} label={closeLabel} testID="dashboard-sheet-close" disabled={disabled} onPress={onClose}><X size={20} color={disabled ? ink.disabled : ink.text} /></Round>} />
    {actions ?? <View style={{ width: 40 }} />}
  </View>
}
