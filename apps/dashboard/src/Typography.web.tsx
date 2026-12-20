import { useState, type ComponentProps } from 'react'
import { StyleSheet, Text as BrowserText, TextInput as BrowserTextInput, View, type TextStyle } from 'react-native'

// The dashboard page sets the inherited face. Override React Native Web's
// top-level System reset and let nested text inherit the surrounding styles.
const styles = StyleSheet.create({ inherit: { fontFamily: 'inherit' } })

export function Text({ style, ...props }: ComponentProps<typeof BrowserText>) {
  return <BrowserText {...props} style={style ? [styles.inherit, style] : styles.inherit} />
}

export function TextInput({ style, ...props }: ComponentProps<typeof BrowserTextInput>) {
  return <BrowserTextInput {...props} style={style ? [styles.inherit, style] : styles.inherit} />
}

/**
 * A figure (an amount, a count) on one line, its type scaled down to fit its box rather than wrapped or cut, never below `minimumScale` of its size.
 * React Native Web does not implement `adjustsFontSizeToFit`, so the figure is measured once unconstrained and scaled to the width its box has.
 */
export function Figure({ minimumScale = 0.4, style, children, ...props }: ComponentProps<typeof BrowserText> & { minimumScale?: number }) {
  const [box, setBox] = useState(0)
  const [natural, setNatural] = useState(0)
  const { fontSize = 14, lineHeight, marginTop } = StyleSheet.flatten(style) ?? {}
  const scale = box && natural > box ? Math.max(minimumScale, box / natural) : 1
  return <View style={{ alignSelf: 'stretch', minWidth: 0, marginTop }} onLayout={event => setBox(event.nativeEvent.layout.width)}>
    {/* Measured without React Native Web's one-line clamp, which caps a text at its box's width: on one line, at its own full width. */}
    <Text aria-hidden onLayout={event => setNatural(event.nativeEvent.layout.width)}
      style={[style, { position: 'absolute', top: 0, left: 0, marginTop: 0, opacity: 0, pointerEvents: 'none', whiteSpace: 'nowrap', maxWidth: 'none' } as TextStyle]}>{children}</Text>
    <Text {...props} numberOfLines={1} style={[style, { marginTop: 0, fontSize: fontSize * scale, ...(lineHeight ? { lineHeight: lineHeight * scale } : {}) }]}>{children}</Text>
  </View>
}
