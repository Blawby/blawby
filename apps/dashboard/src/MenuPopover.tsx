import React from 'react'
import { Pressable, useWindowDimensions, View } from 'react-native'
import { Text } from './Typography'
import type { CatalogRow } from '../../../shared/catalog-screen'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import { Picture } from './Picture'
import { useLink } from './catalog/link'

export type MenuChoice = NonNullable<CatalogRow['menu']>[number]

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
    {choices.map(choice => {
      // A menu holds menu items: a choice that goes somewhere keeps its address but stays an item of the menu.
      return <Pressable key={choice.id} testID={`${testID}-${choice.id}`} disabled={choice.disabled} aria-disabled={Boolean(choice.disabled)}
        {...(choice.to && !choice.disabled ? link(choice.to, () => choose(choice)) : { onPress: () => choose(choice) })} role="menuitem"
        style={({ hovered }: { hovered?: boolean }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 4,
          backgroundColor: hovered && !choice.disabled ? ink.muted : undefined })}>
        {choice.icon ? <Picture name={choice.icon} size={16} color={choice.disabled ? ink.disabled : ink.text} /> : null}
        <Text numberOfLines={1} style={{ flexShrink: 1, color: choice.disabled ? ink.disabled : ink.text, fontSize: 14, lineHeight: 20 }}>{choice.label}</Text>
      </Pressable>
    })}
    </View>
  </View>
}
