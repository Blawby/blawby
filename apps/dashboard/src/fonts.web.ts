import type { TextStyle } from 'react-native'
export function fontStyle(family?: string, weight?: number): TextStyle {
  return { fontFamily: family, fontWeight: weight as TextStyle['fontWeight'] }
}
