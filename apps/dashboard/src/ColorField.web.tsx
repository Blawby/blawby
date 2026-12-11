import React from 'react'
import { View } from 'react-native'
import { TextField } from './FormControls'
import type { Ink } from './shell/Panes'

/** A colour as its swatch beside its hex value, as Vue's picker: the swatch is the browser's own colour picker, and the hex can be typed. */
export function ColorField({ label, value, setValue, disabled, ink }: { label: string; value: string; setValue(next: string): void; disabled?: boolean; choices?: string[]; ink: Ink }) {
  const valid = /^#[0-9a-f]{6}$/i.test(value)
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
    {React.createElement('input', { type: 'color', 'aria-label': label, disabled, value: valid ? value.toLowerCase() : '#000000',
      onChange: (event: { target: { value: string } }) => setValue(event.target.value),
      style: { width: 36, height: 36, padding: 0, border: `1px solid ${ink.border}`, borderRadius: 8, background: 'none', cursor: disabled ? 'default' : 'pointer' } })}
    <View style={{ width: 120 }}><TextField accessibilityLabel={label} editable={!disabled} maxLength={7} autoCapitalize="none" value={value} onChangeText={setValue} ink={ink} /></View>
  </View>
}
