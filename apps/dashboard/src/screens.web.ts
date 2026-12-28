import { createElement, lazy, useDeferredValue, type ComponentType } from 'react'
import { ActivityIndicator } from 'react-native'
import { calendarDocumentRenderers } from '../../../shared/dashboard-first-paint'
import type { DashboardProps } from './host'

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
type Code<M> = Promise<M> & { exports?: M }
const loaded = new Map<() => Promise<unknown>, Code<unknown>>()
const load = <M,>(loader: () => Promise<M>): Code<M> => {
  let code = loaded.get(loader) as Code<M> | undefined
  if (!code) {
    // Code that failed to download is asked for again by the next screen that needs it; this one still fails.
    const loading: Code<M> = loader().then(exports => loading.exports = exports, (cause: unknown) => {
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
  const code = load(loader)
  const exports = code.exports
  // React's lazy only calls `then` on what it is given (react/cjs lazyInitializer); its type asks for a whole Promise.
  return exports ? { then: (resolve: (module: { default: ComponentType<P> }) => void) => resolve({ default: component(exports) }) } as unknown as Promise<{ default: ComponentType<P> }>
    : code.then(module => ({ default: component(module) }))
})
const screen = <P extends object>(loader: () => Promise<ComponentType<P>>) => screenFrom(loader, component => component)
const loadTokenText = () => import('./catalog/TokenText.dom')
const loadReader = () => import('./layout-reader')
export const loadLayoutReader = () => load(loadReader)

const LayoutScreen = screenFrom(loaders.today, module => module.Screen)
export function Screen(props: DashboardProps) {
  const needsReader = props.initialDocument !== undefined && !props.served
  const pending = props.deferLayout && (!loaded.get(loaders.today)?.exports || needsReader && !loaded.get(loadReader)?.exports)
  // Commit the indicator inside the existing boundary so a deferred render can suspend without revealing its fallback.
  const show = useDeferredValue(true, pending ? false : undefined)
  return show ? createElement(LayoutScreen, props) : createElement(ActivityIndicator)
}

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
    return Promise.all([load(loaders.today), loadLayoutReader()])
  }
  const code = load<unknown>(loaders[kind as keyof typeof loaders] ?? loaders.today)
  if (routeId === 'product-agreement-template') return Promise.all([code, load(loadTokenText)])
  return kind === 'business_calendar' && document !== undefined
    ? Promise.all([code, ...calendarDocumentRenderers(document).map(renderer => load<unknown>(loaders[renderer]))]) : code
}
