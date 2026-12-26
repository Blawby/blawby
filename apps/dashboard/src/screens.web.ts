import { lazy, type ComponentType } from 'react'
import { calendarDocumentRenderers } from '../../../shared/dashboard-first-paint'

// The browser downloads a screen's code when it first draws that screen or reads its document ahead (shell/Shell.tsx), not with the page: the first
// screen's own chunk is named in the page the server sends (server/routes/dashboard).
const loaders = {
  today: () => import('./Screen'),
  all_homes: () => import('./calendar/AllHomesScreen').then(module => module.AllHomesScreen),
  business_calendar: () => import('./calendar/BusinessCalendarScreen').then(module => module.BusinessCalendarScreen),
  places: () => import('./calendar/PlacesScreen').then(module => module.PlacesScreen),
  catalog: () => import('./catalog/CatalogScreen'),
  insights: () => import('./insights/InsightsScreen').then(module => module.InsightsScreen),
  agreement_prepare: () => import('./agreement/PrepareScreen').then(module => module.AgreementPrepareScreen),
  search: () => import('./SearchScreen').then(module => module.SearchScreen),
  preview: () => import('./PreviewScreen').then(module => module.PreviewScreen),
  agreement_sign: () => import('./agreement/SignScreen').then(module => module.AgreementSignScreen),
}
type Code = Promise<unknown> & { exports?: unknown }
const loaded = new Map<() => Promise<unknown>, Code>()
const load = (loader: () => Promise<unknown>) => {
  let code = loaded.get(loader)
  if (!code) {
    // Code that failed to download is asked for again by the next screen that needs it; this one still fails.
    const loading: Code = loader().then(exports => loading.exports = exports, (cause: unknown) => {
      loaded.delete(loader)
      throw cause
    })
    loaded.set(loader, code = loading)
  }
  return code
}
// React draws a lazy screen on the render that asks for it only when the thenable it gets has settled by then; a promise settles a turn later, so
// a screen whose code is already here is handed over at once. A screen drawn ahead of its tab (shell/Shell.tsx) then really draws.
const screenFrom = <M, P extends object>(loader: () => Promise<M>, component: (module: M) => ComponentType<P>) => lazy(() => {
  const code = load(loader) as Promise<M> & { exports?: M }
  const exports = code.exports
  // React's lazy only calls `then` on what it is given (react/cjs lazyInitializer); its type asks for a whole Promise.
  return exports ? { then: (resolve: (module: { default: ComponentType<P> }) => void) => resolve({ default: component(exports) }) } as unknown as Promise<{ default: ComponentType<P> }>
    : code.then(module => ({ default: component(module) }))
})
const screen = <P extends object>(loader: () => Promise<ComponentType<P>>) => screenFrom(loader, component => component)
const loadTokenText = () => import('./catalog/TokenText.dom')

export const Screen = screenFrom(loaders.today, module => module.Screen)
export const AllHomesScreen = screen(loaders.all_homes)
export const BusinessCalendarScreen = screen(loaders.business_calendar)
export const PlacesScreen = screen(loaders.places)
export const FormSheet = screenFrom(loaders.catalog, module => module.FormSheet)
export const CatalogScreen = screenFrom(loaders.catalog, module => module.CatalogScreen)
export const CatalogDocumentView = screenFrom(loaders.catalog, module => module.CatalogDocumentView)
export const TokenText = screenFrom(loadTokenText, module => module.default)
export const InsightsScreen = screen(loaders.insights)
export const AgreementPrepareScreen = screen(loaders.agreement_prepare)
export const SearchScreen = screen(loaders.search)
export const PreviewScreen = screen(loaders.preview)
export const AgreementSignScreen = screen(loaders.agreement_sign)

/** Downloads a screen's code, as its document is read ahead; a screen with no code of its own draws as Today does. */
export function preloadScreen(kind: string, document?: unknown, routeId?: string): Promise<unknown> {
  if ((kind === 'today' || kind === 'layout') && document === undefined) {
    return (load(loaders.today) as ReturnType<typeof loaders.today>).then(module => module.loadLayoutReader())
  }
  const code = load(loaders[kind as keyof typeof loaders] ?? loaders.today)
  if (routeId === 'product-agreement-template') return Promise.all([code, load(loadTokenText)])
  return kind === 'business_calendar' && document !== undefined
    ? Promise.all([code, ...calendarDocumentRenderers(document).map(renderer => load(loaders[renderer]))]) : code
}
