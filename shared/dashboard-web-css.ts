import { dashboardPresentation } from './dashboard-presentation'
import { PLATFORM_THEME_STORAGE_KEY } from './platform-theme'

type InkKey = keyof typeof dashboardPresentation.light
const { light, dark } = dashboardPresentation

/** The colours that differ between the two modes: each is a custom property of the page. One that is the same in both is drawn as its own value. */
export const dashboardInkVariables = (Object.keys(light) as InkKey[]).filter(key => light[key] !== dark[key])
export const dashboardInkVariable = (key: InkKey) => `--ink-${key.replace(/_/g, '-')}`

const declarations = (mode: 'light' | 'dark') => dashboardInkVariables.map(key => `${dashboardInkVariable(key)}:${dashboardPresentation[mode][key]}`).join(';') + `;color-scheme:${mode}`

/** The dashboard's colours for the page: the system's mode, unless the reader chose one (the class `dashboardThemeScript` and the appearance setting put on the root). */
export const dashboardInkCss = `:root{${declarations('light')}}@media (prefers-color-scheme:dark){:root:not(.light){${declarations('dark')}}}:root.dark{${declarations('dark')}}`

/** Run in the page's head before anything is drawn: the mode the reader chose on this browser, as the root's class. A browser that refuses storage draws the system's mode. */
export const dashboardThemeScript = `try{var t=localStorage.getItem(${JSON.stringify(PLATFORM_THEME_STORAGE_KEY)});if(t==='dark'||t==='light')document.documentElement.classList.add(t)}catch(e){if(!(e instanceof DOMException))throw e}`

/** The widths the shell changes at: the theme's own `sm`, `md` and `lg`. */
export const dashboardWidthQueries = { sm: '(min-width: 40rem)', md: '(min-width: 48rem)', lg: '(min-width: 64rem)' } as const

const widths = Object.entries(dashboardWidthQueries)
/**
 * The shell's arrangement for the width. Below a width `--below-<width>` is unset and `--from-<width>` is empty, and from it the reverse, so a value
 * written `var(--below-md,none) var(--from-md,flex)` (apps/dashboard/src/shell/breakpoints.web.ts) is the one for the width before any script runs.
 */
export const dashboardWidthCss = `:root{${widths.map(([name]) => `--below-${name}:initial;--from-${name}: `).join(';')}}`
  + widths.map(([name, query]) => `@media ${query}{:root{--below-${name}: ;--from-${name}:initial}}`).join('')
