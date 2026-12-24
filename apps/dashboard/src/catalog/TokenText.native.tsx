import React, { useState, type ComponentProps } from 'react'
import { View } from 'react-native'
import { CaretInView } from '../KeyboardSpace'
import { Text } from '../Typography'
import Editor from './TokenText.dom'

type Props = ComponentProps<typeof Editor>

/** The message as the editor draws it, from the form's own read, while the editor's web page starts. */
function Message({ value, variables, placeholder, ink }: Props) {
  const tokens = new RegExp(`(${variables.map(variable => variable.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`)
  return <View style={{ gap: 8 }}>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      {variables.map(({ value: token, label }) => <View key={token} style={{ minHeight: 36, justifyContent: 'center', paddingHorizontal: 12, borderWidth: 1, borderColor: ink.border, borderRadius: 18 }}>
        <Text style={{ color: ink.disabled, fontSize: 14 }}>{label}</Text></View>)}
    </View>
    <View style={{ minHeight: 152, paddingVertical: 11, paddingHorizontal: 12, borderWidth: 1, borderColor: ink.border, borderRadius: 8, backgroundColor: ink.card }}>
      <Text style={{ color: value ? ink.text : ink.secondary, fontSize: 16, lineHeight: 24 }}>
        {value ? (variables.length ? value.split(tokens) : [value]).map((part, at) => {
          const variable = variables.find(item => item.value === part)
          return variable ? <Text key={at} style={{ backgroundColor: ink.muted }}>{` ${variable.label} `}</Text> : part
        }) : placeholder}
      </Text>
    </View>
  </View>
}

export default function TokenText(props: Props) {
  const [drawn, setDrawn] = useState(false)
  return <CaretInView>{onCaret => <>
    {drawn ? null : <Message {...props} />}
    <View style={drawn ? null : { position: 'absolute', left: 0, right: 0, opacity: 0 }} pointerEvents={drawn ? 'auto' : 'none'}>
      <Editor {...props} onCaret={onCaret} onDrawn={async () => setDrawn(true)} dom={{ matchContents: true, scrollEnabled: false, hideKeyboardAccessoryView: true }} />
    </View>
  </>}</CaretInView>
}
