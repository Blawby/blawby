import { lazy, type ComponentType } from 'react'
import { calendarDocumentRenderers } from '../../../shared/dashboard-first-paint'

// The browser downloads a screen's code when it first draws that screen or reads its document ahead (shell/Shell.tsx), not with the page: the first
// screen's own chunk is named in the page the server sends (server/routes/dashboard).
const loaders = {
  today: () => import('./Screen').then(module => module.Screen),
  all_homes: () => import('./calendar/AllHomesScreen').then(module => module.AllHomesScreen),
  business_calendar: () => import('./calendar/BusinessCalendarScreen').then(module => module.BusinessCalendarScreen),
  places: () => import('./calendar/PlacesScreen').then(module => module.PlacesScreen),
  form: () => import('./catalog/CatalogScreen').then(module => module.FormSheet),
  catalog: () => import('./catalog/CatalogScreen').then(module => module.CatalogScreen),
  catalog_document: () => import('./catalog/CatalogScreen').then(module => module.CatalogDocumentView),
  insights: () => import('./insights/InsightsScreen').then(module => module.InsightsScreen),
  agreement_prepare: () => import('./agreement/PrepareScreen').then(module => module.AgreementPrepareScreen),
  search: () => import('./SearchScreen').then(module => module.SearchScreen),
  preview: () => import('./PreviewScreen').then(module => module.PreviewScreen),
  agreement_sign: () => import('./agreement/SignScreen').then(module => module.AgreementSignScreen),
}
type Code = Promise<unknown> & { component?: unknown }
const loaded = new Map<() => Promise<unknown>, Code>()
const load = (loader: () => Promise<unknown>) => {
  let code = loaded.get(loader)
  if (!code) {
    // Code that failed to download is asked for again by the next screen that needs it; this one still fails.
    const loading: Code = loader().then(component => loading.component = component, (cause: unknown) => {
      loaded.delete(loader)
      throw cause
    })
    loaded.set(loader, code = loading)
  }
  return code
}
// React draws a lazy screen on the render that asks for it only when the thenable it gets has settled by then; a promise settles a turn later, so
// a screen whose code is already here is handed over at once. A screen drawn ahead of its tab (shell/Shell.tsx) then really draws.
const screen = <P extends object>(loader: () => Promise<ComponentType<P>>) => lazy(() => {
  const code = load(loader) as Promise<ComponentType<P>> & { component?: ComponentType<P> }
  const component = code.component
  // React's lazy only calls `then` on what it is given (react/cjs lazyInitializer); its type asks for a whole Promise.
  return component ? { then: (resolve: (module: { default: ComponentType<P> }) => void) => resolve({ default: component }) } as unknown as Promise<{ default: ComponentType<P> }>
    : code.then(each => ({ default: each }))
})

export const Screen = screen(loaders.today)
export const AllHomesScreen = screen(loaders.all_homes)
export const BusinessCalendarScreen = screen(loaders.business_calendar)
export const PlacesScreen = screen(loaders.places)
export const FormSheet = screen(loaders.form)
export const CatalogScreen = screen(loaders.catalog)
export const CatalogDocumentView = screen(loaders.catalog_document)
export const InsightsScreen = screen(loaders.insights)
export const AgreementPrepareScreen = screen(loaders.agreement_prepare)
export const SearchScreen = screen(loaders.search)
export const PreviewScreen = screen(loaders.preview)
export const AgreementSignScreen = screen(loaders.agreement_sign)

/** Downloads a screen's code, as its document is read ahead; a screen with no code of its own draws as Today does. */
export function preloadScreen(kind: string, document?: unknown): Promise<unknown> {
  const code = load(loaders[kind as keyof typeof loaders] ?? loaders.today)
  return kind === 'business_calendar' && document !== undefined
    ? Promise.all([code, ...calendarDocumentRenderers(document).map(renderer => load(loaders[renderer]))]) : code
}
