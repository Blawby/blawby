import type { ComponentProps } from 'react'
import { StyleSheet, Text as BrowserText, TextInput as BrowserTextInput } from 'react-native'

// The dashboard page sets the inherited face. Override React Native Web's
// top-level System reset and let nested text inherit the surrounding styles.
const styles = StyleSheet.create({ inherit: { fontFamily: 'inherit' } })

export function Text({ style, ...props }: ComponentProps<typeof BrowserText>) {
  return <BrowserText {...props} style={style ? [styles.inherit, style] : styles.inherit} />
}

export function TextInput({ style, ...props }: ComponentProps<typeof BrowserTextInput>) {
  return <BrowserTextInput {...props} style={style ? [styles.inherit, style] : styles.inherit} />
}
