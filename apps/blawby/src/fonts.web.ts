import { Asset } from 'expo-asset'

// The dashboard's fonts for the browser (the apps' are src/fonts.ts), as WOFF2 in the subsets the apps' TTFs cover: the browser downloads a subset only once a page shows a
// character in its range, and draws with its own font until it arrives. Family names are the ones fontStyle (apps/dashboard/src/fonts.ts) gives.
const latin = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD'
const latinExt = 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF'
const cyrillic = 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116'
const devanagari = 'U+0900-097F,U+1CD0-1CF9,U+200C-200D,U+20A8,U+20B9,U+20F0,U+25CC,U+A830-A839,U+A8E0-A8FF,U+11B00-11B09'

// Jost is one variable font: each weight's family draws it at that weight.
const jost: [number, string][] = [
  [require('@fontsource-variable/jost/files/jost-latin-wght-normal.woff2'), latin],
  [require('@fontsource-variable/jost/files/jost-latin-ext-wght-normal.woff2'), latinExt],
  [require('@fontsource-variable/jost/files/jost-cyrillic-wght-normal.woff2'), cyrillic],
]
const poppins: Record<400 | 500 | 600, [number, string][]> = {
  400: [
    [require('@fontsource/poppins/files/poppins-latin-400-normal.woff2'), latin],
    [require('@fontsource/poppins/files/poppins-latin-ext-400-normal.woff2'), latinExt],
    [require('@fontsource/poppins/files/poppins-devanagari-400-normal.woff2'), devanagari],
  ],
  500: [
    [require('@fontsource/poppins/files/poppins-latin-500-normal.woff2'), latin],
    [require('@fontsource/poppins/files/poppins-latin-ext-500-normal.woff2'), latinExt],
    [require('@fontsource/poppins/files/poppins-devanagari-500-normal.woff2'), devanagari],
  ],
  600: [
    [require('@fontsource/poppins/files/poppins-latin-600-normal.woff2'), latin],
    [require('@fontsource/poppins/files/poppins-latin-ext-600-normal.woff2'), latinExt],
    [require('@fontsource/poppins/files/poppins-devanagari-600-normal.woff2'), devanagari],
  ],
}

const face = (family: string, weight: number, [source, range]: [number, string]) =>
  `@font-face{font-family:"${family}";font-weight:${weight};font-display:swap;src:url("${Asset.fromModule(source).uri}") format("woff2");unicode-range:${range}}`

const style = document.createElement('style')
style.textContent = [
  ...[400, 600, 700].flatMap(weight => jost.map(subset => face(`Jost-${weight}`, weight, subset))),
  ...([400, 500, 600] as const).flatMap(weight => poppins[weight].map(subset => face(`Poppins-${weight}`, weight, subset))),
].join('\n')
document.head.appendChild(style)

/** The browser draws with its own font until each face arrives, so it never waits for them. */
export function useDashboardFonts(): [ready: boolean, error: Error | null] {
  return [true, null]
}
