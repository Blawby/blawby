import React, { useState, type ComponentProps } from 'react'
import { View } from 'react-native'
import { CaretInView } from '../KeyboardSpace'
import { Text } from '../Typography'
import Editor from './TokenText.dom'

type Props = ComponentProps<typeof Editor>

/** The message as the editor draws it, from the form's own read, while the editor's web page starts. */
function Message({ canvas, value, variables, placeholder, ink }: Props) {
  const tokens = new RegExp(`(${variables.map(variable => variable.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`)
  return <View style={canvas ? { minHeight: 128, backgroundColor: ink.card } : { minHeight: 152, paddingVertical: 11, paddingHorizontal: 12, borderWidth: 1, borderColor: ink.border, borderRadius: 8, backgroundColor: ink.card }}>
    <Text style={{ color: value ? ink.text : ink.secondary, fontSize: 16, lineHeight: 24 }}>
      {value ? (variables.length ? value.split(tokens) : [value]).map((part, at) => {
        const variable = variables.find(item => item.value === part)
        // A chip never breaks over two lines.
        return variable ? <Text key={at} style={{ backgroundColor: ink.tint }}>{`  ${variable.label}  `.replaceAll(' ', '\u00a0').replaceAll('-', '-\u2060')}</Text> : part
      }) : placeholder}
    </Text>
  </View>
}

export default function TokenText(props: Props) {
  const [drawn, setDrawn] = useState(false)
  // A drag on it scrolls the form, as RichText's does. The page draws under the message, which goes once the page has painted.
  return <CaretInView>{onCaret => <>
    <View style={drawn ? null : { position: 'absolute', left: 0, right: 0 }} pointerEvents={drawn ? 'auto' : 'none'}>
      <Editor {...props} onCaret={onCaret} onDrawn={async () => setDrawn(true)} dom={{ matchContents: true, scrollEnabled: false, nestedScrollEnabled: false, hideKeyboardAccessoryView: true }} />
    </View>
    {drawn ? null : <Message {...props} />}
  </>}</CaretInView>
}
