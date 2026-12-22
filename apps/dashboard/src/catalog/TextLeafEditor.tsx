import React from 'react'
import { Image, View } from 'react-native'
import { Text } from '../Typography'
import type { CatalogField } from '../../../../shared/catalog-screen'
import { TextField, type Problem } from '../FormControls'
import type { CatalogInk } from './ink'

export function TextLeafEditor({ field, value, change, disabled, problem, ink, previewed }: {
  field: CatalogField; value: string; change(value: string): void; disabled: boolean; problem?: Problem; ink: CatalogInk; previewed?: boolean
}) {
  const multiline = field.kind === 'textarea'
  // A title is one stored line shown whole, so it is a box of lines that wraps: TextField grows and shrinks it a line at a time as the words wrap,
  // and Return ends the edit instead of breaking the line. A name is an outlined field, seen before it is tapped even when empty; prose, and a
  // heading typed on its canvas, are unframed and grow with their words.
  const plain = multiline || field.canvas === 'heading'
  const type = field.canvas === 'heading' ? { fontSize: 32, lineHeight: 40, fontWeight: '600' as const } : { fontSize: multiline ? 16 : 26, lineHeight: multiline ? 24 : 36, fontWeight: multiline ? '400' as const : '500' as const }
  const counterLimit = field.text_editor?.counter_limit ?? field.max_length
  // Airbnb counts down its 50-character title and 500-character description from the start and never its longer guide text: the count shows in the last 500 characters.
  const counter = counterLimit === undefined || counterLimit - value.length > 500 ? undefined : field.text_editor?.counter
    ?.replace('{remaining}', String(counterLimit - value.length)).replace('{limit}', String(counterLimit))
  const label = field.accessible_label ?? field.label
  return <View style={{ gap: 8 }}>
    {field.display_url && !previewed ? <Image accessibilityLabel={field.label} source={{ uri: field.display_url }} style={{ width: '100%', aspectRatio: 1.5, borderRadius: 24 }} /> : null}
    {field.hint ? <Text style={{ color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{field.hint}</Text> : null}
    {counter ? <Text style={{ color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{counter}</Text> : null}
    <TextField ink={ink} accessibilityLabel={label} accessibilityHint={field.hint} aria-required={!field.optional}
      value={value} editable={!disabled} multiline rows={multiline ? 5 : 1} submitBehavior={multiline ? 'newline' : 'blurAndSubmit'} maxLength={field.max_length} placeholder={field.placeholder}
      onChangeText={next => change(multiline ? next : next.replace(/[\r\n]+/g, ' '))} problem={problem} frame={plain ? 'plain' : undefined}
      style={{ paddingHorizontal: plain ? 0 : 12, paddingVertical: 8, minHeight: multiline ? 160 : 52, ...type }} />
  </View>
}
