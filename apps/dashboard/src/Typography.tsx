import { createContext, isValidElement, useContext, useMemo, type ComponentProps, type ReactNode } from 'react'
import { Platform, StyleSheet, Text as NativeText, TextInput as NativeTextInput, type StyleProp, type TextStyle } from 'react-native'
import { dashboardFontFamily } from '../../../shared/dashboard-presentation'

type Typeface = Pick<TextStyle, 'fontFamily' | 'fontWeight'>
const regular = { fontFamily: dashboardFontFamily, fontWeight: '400' } as const
const TypefaceContext = createContext<Typeface>(regular)

function hasFont(style: StyleProp<TextStyle>): boolean {
  if (Array.isArray(style)) return style.some(hasFont)
  return Boolean(style && ('fontFamily' in style || 'fontWeight' in style))
}

function typeface(style: StyleProp<TextStyle>, parent: Typeface): Typeface {
  if (!hasFont(style)) return parent
  const resolved = Array.isArray(style) ? StyleSheet.flatten(style) : style || undefined
  const fontFamily = resolved?.fontFamily ?? parent.fontFamily
  const fontWeight = resolved?.fontWeight ?? parent.fontWeight
  return fontFamily === parent.fontFamily && fontWeight === parent.fontWeight ? parent : { fontFamily, fontWeight }
}

function hasComponents(children: ReactNode): boolean {
  return Array.isArray(children) ? children.some(hasComponents) : isValidElement(children)
}

function TypefaceProvider({ fontFamily, fontWeight, children }: Typeface & { children: ReactNode }) {
  const face = useMemo(() => ({ fontFamily, fontWeight }), [fontFamily, fontWeight])
  return <TypefaceContext.Provider value={face}>{children}</TypefaceContext.Provider>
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

export function Text({ style, children, ...props }: ComponentProps<typeof NativeText>) {
  const parent = useContext(TypefaceContext)
  const face = typeface(style, parent)
  const text = <NativeText {...props} style={[style, platformTypeface(face)]}>{children}</NativeText>
  return face !== parent && hasComponents(children) ? <TypefaceProvider {...face}>{text}</TypefaceProvider> : text
}

export function TextInput({ style, ...props }: ComponentProps<typeof NativeTextInput>) {
  return <NativeTextInput {...props} style={[style, platformTypeface(typeface(style, regular))]} />
}
