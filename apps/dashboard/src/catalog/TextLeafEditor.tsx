import React, { useState } from 'react'
import { Image, Platform, View } from 'react-native'
import { Text } from '../Typography'
import type { CatalogField } from '../../../../shared/catalog-screen'
import { TextField, type Problem } from '../FormControls'
import type { CatalogInk } from './ink'

export function TextLeafEditor({ field, value, change, disabled, problem, ink, previewed }: {
  field: CatalogField; value: string; change(value: string): void; disabled: boolean; problem?: Problem; ink: CatalogInk; previewed?: boolean
}) {
  const multiline = field.kind === 'textarea'
  // A title is one stored line shown whole: its box grows and shrinks a line at a time as the words wrap, and Return ends the edit instead of breaking the line.
  // The apps report the height of what is typed; a browser's box only ever reports growing, so there the same words are measured in a hidden copy.
  const [height, setHeight] = useState(0)
  const web = Platform.OS === 'web'
  const type = field.canvas === 'heading' ? { fontSize: 32, lineHeight: 40, fontWeight: '600' as const } : { fontSize: multiline ? 20 : 26, lineHeight: multiline ? 30 : 36, fontWeight: multiline ? '400' as const : '500' as const }
  const counterLimit = field.text_editor?.counter_limit ?? field.max_length
  const counter = counterLimit === undefined ? undefined : field.text_editor?.counter
    ?.replace('{remaining}', String(counterLimit - value.length)).replace('{limit}', String(counterLimit))
  const label = field.accessible_label ?? field.label
  return <View style={{ gap: 8 }}>
    {field.display_url && !previewed ? <Image accessibilityLabel={field.label} source={{ uri: field.display_url }} style={{ width: '100%', aspectRatio: 1.5, borderRadius: 24 }} /> : null}
    {field.hint ? <Text style={{ color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{field.hint}</Text> : null}
    {counter ? <Text style={{ color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{counter}</Text> : null}
    <View>
      {web && !multiline && value ? <Text aria-hidden onLayout={event => setHeight(event.nativeEvent.layout.height)}
        style={{ position: 'absolute', left: 0, right: 0, opacity: 0, pointerEvents: 'none', ...type }}>{value}</Text> : null}
      <TextField ink={ink} accessibilityLabel={label} accessibilityHint={field.hint} aria-required={!field.optional}
        value={value} editable={!disabled} multiline rows={multiline ? 5 : 1} submitBehavior={multiline ? 'newline' : 'blurAndSubmit'} scrollEnabled={multiline}
        onContentSizeChange={web ? undefined : event => setHeight(event.nativeEvent.contentSize.height)} maxLength={field.max_length} placeholder={field.placeholder}
        onChangeText={next => change(multiline ? next : next.replace(/[\r\n]+/g, ' '))} problem={problem} frame="plain"
        style={{ paddingHorizontal: 0, paddingVertical: 8, minHeight: multiline ? 160 : Math.max(52, (value ? height : 0) + 16), ...type }} />
    </View>
  </View>
}
