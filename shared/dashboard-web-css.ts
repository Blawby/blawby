import { DASHBOARD_THREE_PANE_WIDTH, type DashboardPresentation } from './dashboard-presentation'
import { PLATFORM_THEME_STORAGE_KEY } from './platform-theme'

type Ink = DashboardPresentation['light']
type InkKey = keyof Ink

/** A colour's custom property on the page. */
export const dashboardInkVariable = (key: InkKey) => `--ink-${key.replace(/_/g, '-')}`

/** The colours drawn at an alpha whose colour changes with the mode, and the percents they are drawn at: each is a custom property of its own. */
const alphas: Partial<Record<InkKey, readonly number[]>> = { accent: [10, 15], rating_accent: [10], secondary: [10], warning_accent: [10] }
/** The custom property of `key` at `percent`. */
export const dashboardInkAlphaVariable = (key: InkKey, percent: number) => `${dashboardInkVariable(key)}-${percent}`
export const dashboardInkAlphaVariables: ReadonlySet<string> = new Set(Object.entries(alphas).flatMap(([key, percents]) => percents!.map(percent => dashboardInkAlphaVariable(key as InkKey, percent))))

/** A colour at an alpha, as the apps draw it: the colour's hex with the alpha as its last byte. */
export const inkAtAlpha = (hex: string, amount: number) => hex.slice(0, 7) + Math.round(amount * 255).toString(16).padStart(2, '0')

const declarations = (ink: Ink) => [
  ...(Object.keys(ink) as InkKey[]).map(key => `${dashboardInkVariable(key)}:${ink[key]}`),
  ...Object.entries(alphas).flatMap(([key, percents]) => percents!.map(percent => `${dashboardInkAlphaVariable(key as InkKey, percent)}:${inkAtAlpha(ink[key as InkKey], percent / 100)}`)),
].join(';')

/**
 * A workspace's colours for its page, from the presentation the server describes it with: the system's mode, unless the reader chose one (the class
 * `dashboardThemeScript` and the appearance setting put on the root). The page's own ground is the background before any script draws on it.
 */
/** A colour the page writes into its style element as it is, and tints by its last byte: #RRGGBB, or #RRGGBBAA with its alpha. Never other CSS. */
export const DASHBOARD_COLOR = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i

const colours = (ink: Ink) => {
  for (const [key, value] of Object.entries(ink)) if (!DASHBOARD_COLOR.test(value)) throw new Error(`The workspace colour ${key} is not a colour`)
  return ink
}

/** The id of the page's style element its colours are in: the Worker writes it, and the shell writes it again for another workspace. */
export const DASHBOARD_INK_STYLE = 'dashboard-ink'

export const dashboardInkCss = ({ light: lightInk, dark: darkInk }: Pick<DashboardPresentation, 'light' | 'dark'>) => {
  const light = colours(lightInk), dark = colours(darkInk)
  return `:root{${declarations(light)}}@media (prefers-color-scheme:dark){:root:not(.light){${declarations(dark)}}}:root.dark{${declarations(dark)}}`
    + `html,body{background:var(${dashboardInkVariable('background')})}`
}

/**
 * Run in the page's head before anything is drawn: the mode the reader chose on this browser, as the root's class. A browser that refuses the page
 * its storage (cookies or site data blocked, which makes reading it throw) has no choice to read, and the page draws the system's mode: that is
 * the whole of the catch.
 */
export const dashboardThemeScript = `try{var t=localStorage.getItem(${JSON.stringify(PLATFORM_THEME_STORAGE_KEY)});if(t==='dark'||t==='light')document.documentElement.classList.add(t)}catch(e){}`

/** The widths the shell changes at: the theme's own `sm`, `md` and `lg`, and the one that admits a third pane. */
export const dashboardWidthQueries = { sm: '(min-width: 40rem)', md: '(min-width: 48rem)', lg: '(min-width: 64rem)', wide: `(min-width: ${DASHBOARD_THREE_PANE_WIDTH}px)` } as const
export type DashboardWidth = keyof typeof dashboardWidthQueries

const widths = Object.entries(dashboardWidthQueries)
/**
 * The shell's arrangement for the width. Below a width `--below-<width>` is unset and `--from-<width>` is empty, and from it the reverse, so a value
 * written `var(--below-md,none) var(--from-md,flex)` (apps/dashboard/src/shell/breakpoints.web.ts) is the one for the width before any script runs.
 */
export const dashboardWidthCss = `:root{${widths.map(([name]) => `--below-${name}:initial;--from-${name}: `).join(';')}}`
  + widths.map(([name, query]) => `@media ${query}{:root{--below-${name}: ;--from-${name}:initial}}`).join('')
