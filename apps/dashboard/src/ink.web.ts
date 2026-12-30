import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import { useLayoutEffect } from 'react'
import { DASHBOARD_INK_STYLE, dashboardInkCss, dashboardInkVariable } from '../../../shared/dashboard-web-css'

type Ink = DashboardPresentation['light']
type InkKey = keyof Ink

// The page's CSS holds the workspace's colours in each mode, written by the Worker from the presentation it describes the workspace with
// (server/routes/dashboard). A colour that changes with the mode is drawn as its property, so the browser fills in the mode; one that does not is its value.
const drawn = new WeakMap<{ light: Ink; dark: Ink }, Ink>()

/** A presentation's colours as the page draws them, in whichever mode it is in. */
export function inkOf(presentation: { light: Ink; dark: Ink }, _scheme: 'light' | 'dark'): Ink {
  let ink = drawn.get(presentation)
  if (!ink) {
    const { light, dark } = presentation
    ink = Object.freeze(Object.fromEntries((Object.keys(light) as InkKey[]).map(key => [key, light[key] === dark[key] ? light[key] : `var(${dashboardInkVariable(key)})`])) as Ink)
    drawn.set(presentation, ink)
  }
  return ink
}

/**
 * The workspace's colours on the page. The Worker wrote the first workspace's into the head; a workspace opened later in the same page (the app
 * navigates without loading a document) writes its own over them, from the same generator.
 */
export function useWorkspaceInk(presentation: { light: Ink; dark: Ink } | undefined) {
  useLayoutEffect(() => {
    if (!presentation) return
    const style = document.getElementById(DASHBOARD_INK_STYLE)
    if (!style) throw new Error('The page has no style element for its colours')
    const css = dashboardInkCss(presentation)
    if (style.textContent !== css) style.textContent = css
  }, [presentation])
}
