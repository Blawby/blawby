import React from 'react'
import { Text, View } from 'react-native'
import type { CatalogField } from '../../../../shared/catalog-screen'
import { TextField, type Problem } from '../FormControls'
import { fontStyle } from '../fonts'
import type { CatalogInk } from './ink'

export function TextLeafEditor({ field, value, change, check, disabled, problem, ink }: {
  field: CatalogField; value: string; change(value: string): void; check(): void; disabled: boolean; problem?: Problem; ink: CatalogInk
}) {
  const multiline = field.kind === 'textarea'
  const counter = field.max_length === undefined ? undefined : field.text_editor?.counter
    ?.replace('{remaining}', String(field.max_length - value.length)).replace('{limit}', String(field.max_length))
  const label = field.accessible_label ?? field.label
  return <View style={{ gap: 8 }}>
    {field.hint ? <Text style={{ color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{field.hint}</Text> : null}
    {counter ? <Text style={{ color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{counter}</Text> : null}
    <TextField ink={ink} accessibilityLabel={label} accessibilityHint={field.hint} aria-required={!field.optional}
      value={value} editable={!disabled} multiline={multiline} rows={5} maxLength={field.max_length} placeholder={field.placeholder}
      onChangeText={change} onBlur={check} problem={problem} frame="plain"
      style={{ paddingHorizontal: 0, paddingVertical: 8, fontSize: multiline ? 20 : 26, lineHeight: multiline ? 30 : 36,
        minHeight: multiline ? 160 : 52, ...fontStyle('Poppins', multiline ? 400 : 500) }} />
  </View>
}
