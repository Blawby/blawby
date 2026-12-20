import React, { useLayoutEffect, useState } from 'react'
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native'
import { Modal } from './Dialog'
import { Text } from './Typography'
import type { CatalogRow } from '../../../shared/catalog-screen'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import { Picture } from './Picture'
import { useLink } from './catalog/link'

export type MenuChoice = NonNullable<CatalogRow['menu']>[number] & {
  /** The group the choice belongs to, named over its choices; a group is set off from what is before it by a rule. */
  group?: string
  /** The test id the choice had where it was drawn before it moved into this menu. */
  testID?: string
}

/** The widest a list of choices grows to fit its labels: 320 px, or the screen less its 8 px margins. */
export const menuWidth = (screenWidth: number) => Math.min(320, screenWidth - 16)

/**
 * The choices a button opens in place of going anywhere itself, as Vue's dropdown: 14 px items on one line each under the button's end.
 * A choice that goes somewhere is a link; one that cannot apply is drawn off.
 */
export function MenuPopover({ ink, choices, testID, top, choose, onLayout }: {
  ink: Pick<DashboardPresentation['light'], 'text' | 'border' | 'background' | 'muted' | 'shadow' | 'disabled'>; choices: MenuChoice[]; testID: string; top: number; choose(choice: MenuChoice): void
  /** Its drawn size, for a caller that places it above its button when it does not fit below. */
  onLayout?: React.ComponentProps<typeof View>['onLayout']
}) {
  const link = useLink()
  const screen = useWindowDimensions()
  // Native layout sizes an absolute view to the button it hangs from, which cut every label to that width: the menu is sized by its
  // labels inside a frame as wide as the screen allows, and kept to the frame's end.
  return <View pointerEvents="box-none" style={{ position: 'absolute', top, right: 0, zIndex: 3, width: menuWidth(screen.width), alignItems: 'flex-end' }}>
    <View accessibilityRole="menu" onLayout={onLayout} style={{ minWidth: 128, maxWidth: '100%', padding: 4, borderRadius: 6, borderWidth: 1, borderColor: ink.border,
    backgroundColor: ink.background, shadowColor: ink.shadow, shadowOpacity: 0.1, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 4 }}>
    {runs(choices).map((run, index) => {
      const items = run.choices.map(choice => {
      // A menu holds menu items: a choice that goes somewhere keeps its address but stays an item of the menu.
      return <Pressable key={choice.id} testID={choice.testID ?? `${testID}-${choice.id}`} disabled={choice.disabled} aria-disabled={Boolean(choice.disabled)}
        {...(choice.to && !choice.disabled ? link(choice.to, () => choose(choice)) : { onPress: () => choose(choice) })} role="menuitem"
        style={({ hovered }: { hovered?: boolean }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 4,
          backgroundColor: hovered && !choice.disabled ? ink.muted : undefined })}>
        {choice.icon ? <Picture name={choice.icon} size={16} color={choice.disabled ? ink.disabled : ink.text} /> : null}
        <Text numberOfLines={1} style={{ flexShrink: 1, color: choice.disabled ? ink.disabled : ink.text, fontSize: 14, lineHeight: 20 }}>{choice.label}</Text>
      </Pressable>
      })
      const ruled = index ? { borderTopWidth: 1, borderTopColor: ink.border, marginTop: 4, paddingTop: 4 } : undefined
      return run.group === undefined ? <View key={index} style={ruled}>{items}</View> : <View key={index} role="group" aria-label={run.group} style={ruled}>
        <Text style={{ paddingHorizontal: 8, paddingVertical: 4, color: ink.disabled, fontSize: 12, lineHeight: 16, fontWeight: '500' as const }}>{run.group}</Text>
        {items}
      </View>
    })}
    </View>
  </View>
}

/** Choices in runs of one group each, in their order; a choice with no group is a run with the choices around it that have none. */
function runs(choices: MenuChoice[]) {
  const all: Array<{ group?: string; choices: MenuChoice[] }> = []
  for (const choice of choices) {
    const last = all.at(-1)
    if (last && last.group === choice.group) last.choices.push(choice)
    else all.push({ group: choice.group, choices: [choice] })
  }
  return all
}

/** The menu hung from a button that is not its parent, as the header's + menu: below the button's end where it fits, else above it, closed by a press outside. */
export function AnchoredMenu({ anchor, open, close, ink, choices, testID, choose }: {
  anchor: React.RefObject<React.ComponentRef<typeof View> | null>; open: boolean; close(): void
  ink: React.ComponentProps<typeof MenuPopover>['ink']; choices: MenuChoice[]; testID: string; choose(choice: MenuChoice): void
}) {
  const screen = useWindowDimensions()
  const [at, setAt] = useState<{ x: number; y: number; width: number; height: number }>()
  const [size, setSize] = useState<{ width: number; height: number }>()
  useLayoutEffect(() => {
    if (!open) { setAt(undefined); setSize(undefined); return }
    anchor.current?.measureInWindow((x, y, width, height) => setAt({ x, y, width, height }))
  }, [open, anchor, screen.width, screen.height])
  // The menu is as wide as its labels (MenuPopover), its end under the button's end, and kept 8 px inside both edges of the screen.
  const frame = menuWidth(screen.width)
  const left = at && size ? Math.max(8, Math.min(at.x + at.width - size.width, screen.width - 8 - size.width)) : 0
  return <Modal visible={Boolean(open && at)} transparent animationType="none" onRequestClose={close}>{open && at ? <>
    <Pressable accessible={false} onPress={close} style={StyleSheet.absoluteFill} />
    <View style={{ position: 'absolute', left: left - frame + (size?.width ?? 0), width: frame, opacity: size ? 1 : 0,
      top: !size || at.y + at.height + 4 + size.height <= screen.height - 8 ? at.y + at.height + 4 : Math.max(8, at.y - 4 - size.height) }}>
      <MenuPopover ink={ink} choices={choices} testID={testID} top={0} onLayout={event => setSize({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })} choose={choose} />
    </View>
  </> : null}</Modal>
}
