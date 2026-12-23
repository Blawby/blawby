import React from 'react'
import { Image, View } from 'react-native'
import { Text } from '../Typography'
import type { CatalogField } from '../../../../shared/catalog-screen'
import { TextField, type Problem } from '../FormControls'
import type { CatalogInk } from './ink'

/** How much of its limit a text leaves. Text past the limit is kept and counted, never cut; `near` is an uncounted text in the last tenth of its limit. */
export function textCount(field: CatalogField, value: string) {
  const limit = field.text_editor?.counter_limit ?? field.max_length
  if (!field.text_editor?.counter || !limit) return undefined
  const left = limit - value.length
  const words = left < 0 ? field.text_editor.over_limit : field.text_editor.counter
  return { label: words!.replace('{remaining}', String(left)).replace('{over}', String(-left)).replace('{limit}', String(limit)),
    over: field.max_length !== undefined && value.length > field.max_length, near: !field.text_editor.counted && left <= limit / 10 }
}

export function TextLeafEditor({ field, value, change, disabled, problem, ink, previewed, compact }: {
  field: CatalogField; value: string; change(value: string): void; disabled: boolean; problem?: Problem; ink: CatalogInk; previewed?: boolean
  /** A heading over a short message rather than an article, on its own or, on a wide screen, beside its review. */
  compact?: 'alone' | 'beside'
}) {
  const multiline = field.kind === 'textarea'
  // A title is one stored line shown whole, so it is a box of lines that wraps: TextField grows and shrinks it a line at a time as the words wrap,
  // and Return ends the edit instead of breaking the line. Text is unframed and grows with its words, as Airbnb's; a name not given yet shows its
  // placeholder, underlined while it is typed in, and either is outlined without one, so it is seen before it is tapped.
  const unnamed = field.canvas !== 'heading' && !field.value && !(multiline && field.placeholder)
  const plain = !unnamed || Boolean(field.placeholder)
  const type = field.canvas === 'heading' ? { ...compact === 'beside' ? { fontSize: 26, lineHeight: 36 } : compact ? { fontSize: 22, lineHeight: 28 } : { fontSize: 32, lineHeight: 40 }, fontWeight: '600' as const } : { fontSize: multiline ? 16 : 26, lineHeight: multiline ? 24 : 36, fontWeight: multiline ? '400' as const : '500' as const }
  const count = field.text_editor?.counted ? textCount(field, value) : undefined
  const label = field.accessible_label ?? field.label
  return <View style={{ gap: 8 }}>
    {field.display_url && !previewed ? <Image accessibilityLabel={field.label} source={{ uri: field.display_url }} style={{ width: '100%', aspectRatio: 1.5, borderRadius: 24 }} /> : null}
    {field.hint ? <Text style={{ color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{field.hint}</Text> : null}
    {count ? <Text style={{ color: count.over ? ink.accent : ink.secondary, fontSize: 14, lineHeight: 20 }}>{count.label}</Text> : null}
    <TextField ink={ink} accessibilityLabel={label} accessibilityHint={field.hint} aria-required={!field.optional}
      value={value} editable={!disabled} multiline rows={multiline ? 5 : 1} submitBehavior={multiline ? 'newline' : 'blurAndSubmit'} placeholder={field.placeholder}
      onChangeText={next => change(multiline ? next : next.replace(/[\r\n]+/g, ' '))} problem={problem} frame={plain ? 'plain' : undefined}
      style={{ paddingHorizontal: plain ? 0 : 12, paddingVertical: 8, minHeight: multiline ? 160 : 52, ...(plain && !unnamed && !problem && { borderBottomWidth: 0 }), ...type }} />
  </View>
}
