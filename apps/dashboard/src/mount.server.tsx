import React from 'react'
import { renderToString } from 'react-dom/server.edge'
import { StyleSheet } from 'react-native'
import { Screen } from './Screen'
import { CatalogScreen } from './catalog/CatalogScreen'
import type { DashboardHost, DashboardProps } from './host'

/** Render the screen tree that the authorized browser host will hydrate. */
export function renderScreen(screen: Exclude<DashboardProps['screen'], 'all_homes' | 'places' | 'insights' | 'form' | 'preview'>, document: unknown, origin: string, documentPath: string, route: string) {
  const interactive = async () => { throw new Error('Dashboard actions require the browser host') }
  const host: DashboardHost = {
    apiBaseUrl: origin,
    embeddingOrigin: origin,
    request: interactive,
    openRoute: interactive,
    dismiss: interactive,
    device: interactive,
    subscribeRefresh: () => () => {},
    subscribeDevice: () => () => {},
  }
  const html = renderToString(screen === 'catalog'
    ? <CatalogScreen initialDocument={document} endpoint={documentPath} route={route} host={host} colorScheme="light" />
    : <Screen screen={screen} initialDocument={document} documentPath={documentPath} route={route} host={host} colorScheme="light" />)
  // React Native Web exposes the compiled rules alongside its server-rendered markup.
  const sheet = (StyleSheet as typeof StyleSheet & { getSheet(): { id: string; textContent: string } }).getSheet()
  return { html, sheet }
}
