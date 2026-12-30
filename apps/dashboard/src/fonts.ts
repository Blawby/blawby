import type { TextStyle } from 'react-native'
import type { DashboardLayoutStyle } from '../../../shared/dashboard-layout'

/** Keep the published Poppins display tokens on the semibold face they were designed with. */
export function documentFont(style: DashboardLayoutStyle): TextStyle {
  const weight = style.font_family === 'Poppins' && style.font_weight === 700 ? 600 : style.font_weight
  return { fontFamily: style.font_family, fontWeight: weight === undefined ? undefined : String(weight) as TextStyle['fontWeight'] }
}
