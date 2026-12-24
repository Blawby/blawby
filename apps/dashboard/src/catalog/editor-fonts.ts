import { Poppins_400Regular } from '@expo-google-fonts/poppins/400Regular'
import { Poppins_600SemiBold } from '@expo-google-fonts/poppins/600SemiBold'
import { Poppins_700Bold } from '@expo-google-fonts/poppins/700Bold'

/** The dashboard's Poppins for an editor in a web view on iOS and Android, from the files the app carries beside its page; the browser's page has it. */
export const editorFontCss = 'ReactNativeWebView' in globalThis
  ? ([[400, Poppins_400Regular], [600, Poppins_600SemiBold], [700, Poppins_700Bold]] as const)
      .map(([weight, source]) => `@font-face{font-family:Poppins;font-weight:${weight};src:url(${String(source)}) format("truetype")}`).join('')
  : ''
