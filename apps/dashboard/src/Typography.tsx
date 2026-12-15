import { createContext, useContext, type ComponentProps } from 'react'
import { Platform, StyleSheet, Text as NativeText, TextInput as NativeTextInput, type TextStyle } from 'react-native'
import { dashboardFontFamily } from '../../../shared/dashboard-presentation'

type Typeface = Pick<TextStyle, 'fontFamily' | 'fontWeight'>
const regular = { fontFamily: dashboardFontFamily, fontWeight: '400' } as const
const TypefaceContext = createContext<Typeface>(regular)

function typeface(style: TextStyle | null | undefined, parent: Typeface): Typeface {
  return { fontFamily: style?.fontFamily ?? parent.fontFamily, fontWeight: style?.fontWeight ?? parent.fontWeight }
}

function platformTypeface(face: Typeface): Typeface {
  if (Platform.OS === 'web') return face
  const { fontFamily, fontWeight } = face
  if (fontFamily !== dashboardFontFamily && fontFamily !== 'Jost') return face
  const weight = fontWeight === 'bold' ? 700 : fontWeight === 'normal' ? 400 : Number(fontWeight)
  const loaded = weight >= 700 ? 700 : weight >= 600 ? 600 : weight >= 500 && fontFamily === dashboardFontFamily ? 500 : 400
  // Expo registers each native face under its own alias. The file already carries the weight.
  return { fontFamily: `${fontFamily}-${loaded}`, fontWeight: 'normal' }
}

export function Text({ style, ...props }: ComponentProps<typeof NativeText>) {
  const face = typeface(StyleSheet.flatten(style), useContext(TypefaceContext))
  return <TypefaceContext.Provider value={face}><NativeText {...props} style={[style, platformTypeface(face)]} /></TypefaceContext.Provider>
}

export function TextInput({ style, ...props }: ComponentProps<typeof NativeTextInput>) {
  const face = typeface(StyleSheet.flatten(style), regular)
  return <NativeTextInput {...props} style={[style, platformTypeface(face)]} />
}
