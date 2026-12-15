import { Platform, type TextStyle } from 'react-native'
export function fontStyle(family?: string, weight?: number): TextStyle {
  if (!family) return {}
  const loaded = family === 'Poppins' && weight === 700 ? 600 : weight ?? 400
  return { fontFamily: family + '-' + loaded, ...(Platform.OS === 'web' ? { fontWeight: loaded as TextStyle['fontWeight'] } : {}) }
}
