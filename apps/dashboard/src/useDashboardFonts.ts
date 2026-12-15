import { useFonts } from 'expo-font'
import { Jost_400Regular } from '@expo-google-fonts/jost/400Regular'
import { Jost_600SemiBold } from '@expo-google-fonts/jost/600SemiBold'
import { Jost_700Bold } from '@expo-google-fonts/jost/700Bold'
import { Poppins_400Regular } from '@expo-google-fonts/poppins/400Regular'
import { Poppins_500Medium } from '@expo-google-fonts/poppins/500Medium'
import { Poppins_600SemiBold } from '@expo-google-fonts/poppins/600SemiBold'
import { Poppins_700Bold } from '@expo-google-fonts/poppins/700Bold'

/** Each alias identifies the native file selected by dashboard typography. */
export function useDashboardFonts(): [ready: boolean, error: Error | null] {
  return useFonts({
    'Jost-400': Jost_400Regular, 'Jost-600': Jost_600SemiBold, 'Jost-700': Jost_700Bold,
    'Poppins-400': Poppins_400Regular, 'Poppins-500': Poppins_500Medium, 'Poppins-600': Poppins_600SemiBold, 'Poppins-700': Poppins_700Bold,
  })
}
