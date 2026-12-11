import React, { useState } from 'react'
import { Pressable, View } from 'react-native'
import { TextField } from './FormControls'
import type { Ink } from './shell/Panes'

/**
 * A colour as its swatch beside its hex value, as Vue's picker. On a phone the swatches offered are the ones `choices` names, each a tap; the web's own file
 * (ColorField.web.tsx) opens the browser's colour picker from the swatch.
 */
export function ColorField({ label, value, setValue, disabled, choices = [], ink }: { label: string; value: string; setValue(next: string): void; disabled?: boolean; choices?: string[]; ink: Ink }) {
  const valid = /^#[0-9a-f]{6}$/i.test(value)
  const [expanded, setExpanded] = useState(false)
  return <View style={{ gap: 8 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded }} disabled={disabled || !choices.length}
        onPress={() => setExpanded(open => !open)}
        style={{ width: 44, height: 44, borderRadius: 8, borderWidth: 1, borderColor: ink.border, backgroundColor: valid ? value : undefined }} />
      <View style={{ width: 120 }}><TextField accessibilityLabel={label} editable={!disabled} maxLength={7} autoCapitalize="none" value={value} onChangeText={setValue} ink={ink} /></View>
    </View>
    {expanded && choices.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{choices.map(choice => {
      const selected = choice.toLowerCase() === value.toLowerCase()
      return <Pressable key={choice} accessibilityRole="button" accessibilityLabel={choice} accessibilityState={{ selected }} disabled={disabled}
        onPress={() => { setValue(choice); setExpanded(false) }}
        style={{ width: 44, height: 44, borderRadius: 22, borderWidth: selected ? 2 : 1, borderColor: selected ? ink.text : ink.border, backgroundColor: choice }} />
    })}</View> : null}
  </View>
}
