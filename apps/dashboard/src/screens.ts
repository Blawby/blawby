// The screens the dashboard draws, by the module that draws them (the browser's are loaded per screen: screens.web.ts).
export { Screen } from './Screen'
export { AllHomesScreen } from './calendar/AllHomesScreen'
export { BusinessCalendarScreen } from './calendar/BusinessCalendarScreen'
export { PlacesScreen } from './calendar/PlacesScreen'
export { CatalogDocumentView, CatalogScreen, FormSheet } from './catalog/CatalogScreen'
export { InsightsScreen } from './insights/InsightsScreen'
export { AgreementPrepareScreen } from './agreement/PrepareScreen'
export { SearchScreen } from './SearchScreen'
export { PreviewScreen } from './PreviewScreen'
export { AgreementSignScreen } from './agreement/SignScreen'

type LayoutReader = typeof import('./layout-reader')
let layoutReader: Promise<LayoutReader> | undefined
export const loadLayoutReader = (): Promise<LayoutReader> & { exports?: LayoutReader } => layoutReader ??= import('./layout-reader').catch((cause: unknown) => {
  layoutReader = undefined
  throw cause
})

/** The apps carry every screen in their one bundle. */
export function preloadScreen(_screen: string, _document?: unknown, _routeId?: string): Promise<unknown> {
  return Promise.resolve()
}
