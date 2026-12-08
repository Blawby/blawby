import React, { useState } from 'react'
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import { Check, ChevronDown, Minus, Plus } from './Glyphs'

type Ink = DashboardPresentation['light']

/** A number between its bounds: minus and plus either side of it, a step of one, and the number can also be typed. A blank number stays blank until a step is pressed. */
export function NumberStepper({ label, value, setValue, min, max, placeholder, disabled, ink }: {
  label: string; value: string; setValue(next: string): void; min?: number; max?: number; placeholder?: string; disabled?: boolean; ink: Ink
}) {
  const number = value.trim() === '' ? null : Number(value)
  const known = number !== null && Number.isFinite(number)
  const step = (by: number) => setValue(String(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, (known ? number : 0) + by))))
  const button = (by: number, off: boolean) => <Pressable accessibilityRole="button" accessibilityLabel={`${label} ${by > 0 ? '+' : '−'}`} disabled={disabled || off} onPress={() => step(by)}
    style={{ width: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center', opacity: disabled || off ? 0.3 : 1 }}>
    {by > 0 ? <Plus size={20} color={ink.text} /> : <Minus size={20} color={ink.text} />}</Pressable>
  return <View style={{ flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 8, borderColor: ink.border, opacity: disabled ? 0.5 : 1 }}>
    {button(-1, known && min !== undefined && number <= min)}
    <TextInput accessibilityLabel={label} role="spinbutton" inputMode="numeric" editable={!disabled} value={value} placeholder={placeholder} placeholderTextColor={ink.secondary} onChangeText={setValue}
      style={{ flex: 1, minHeight: 48, textAlign: 'center', fontSize: 16, color: ink.text }} />
    {button(1, known && max !== undefined && number >= max)}
  </View>
}

/** One choice from a list that opens below the field: the chosen one shown in the field, a check beside it in the list. */
export function SelectField({ label, value, choices, setValue, placeholder, disabled, ink }: {
  label: string; value: string; choices: Array<{ value: string; label: string; description?: string }>; setValue(next: string): void; placeholder?: string; disabled?: boolean; ink: Ink
}) {
  const [open, setOpen] = useState(false)
  const chosen = choices.find(choice => choice.value === value)
  return <View style={{ gap: 8 }}>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityValue={{ text: chosen?.label ?? '' }} accessibilityState={{ disabled: Boolean(disabled), expanded: open }}
      disabled={disabled} onPress={() => setOpen(current => !current)}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 12, borderWidth: 1, borderRadius: 8, borderColor: open ? ink.text : ink.border, opacity: disabled ? 0.5 : 1 }}>
      <Text numberOfLines={1} style={{ flex: 1, fontSize: 16, color: chosen ? ink.text : ink.secondary }}>{chosen?.label ?? placeholder ?? ''}</Text>
      <ChevronDown size={20} color={ink.text} />
    </Pressable>
    {open && !disabled ? <View style={{ borderRadius: 16, borderWidth: 1, borderColor: ink.border, backgroundColor: ink.card, padding: 8,
      shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 4 }}>
      <ScrollView accessibilityRole="radiogroup" accessibilityLabel={label} style={{ maxHeight: 288 }} nestedScrollEnabled>
        {choices.map(choice => <Pressable key={choice.value} accessibilityRole="radio" accessibilityLabel={choice.label} aria-checked={choice.value === value}
          onPress={() => { setValue(choice.value); setOpen(false) }} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 }}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: ink.text, fontSize: 16 }}>{choice.label}</Text>
            {choice.description ? <Text style={{ color: ink.secondary, fontSize: 14 }}>{choice.description}</Text> : null}
          </View>
          {choice.value === value ? <Check size={18} color={ink.text} /> : null}
        </Pressable>)}
      </ScrollView>
    </View> : null}
  </View>
}

/** A field's label: a red mark when it must be filled, and its hint at the end of the line, wrapping below when long. */
export function FieldLabel({ label, required, hint, ink }: { label: string; required: boolean; hint?: string; ink: Ink }) {
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 12, rowGap: 2 }}>
    <Text style={{ color: ink.text, fontSize: 15, fontWeight: '500' }}>{label}{required ? <Text style={{ color: ink.accent }}> *</Text> : null}</Text>
    {hint ? <Text style={{ color: ink.secondary, fontSize: 14 }}>{hint}</Text> : null}
  </View>
}
