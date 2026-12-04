import type { TextStyle } from 'react-native'
export function fontStyle(family?: string, weight?: number): TextStyle {
  if (!family) return {}
  return { fontFamily: family + '-' + (weight ?? 400) }
}
