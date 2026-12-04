import React from 'react'
import { renderToString } from 'react-dom/server.edge'
import { StyleSheet } from 'react-native'
import type { TodayScreenResponse } from '../../../shared/today-screen'
import { Dashboard } from './Dashboard'
import type { DashboardHost } from './host'

/** Render the agenda tree that the authorized browser host will hydrate. */
export function renderToday(document: TodayScreenResponse, origin: string, documentPath: string, route: string) {
  const interactive = async () => { throw new Error('Dashboard actions require the browser host') }
  const host: DashboardHost = {
    apiBaseUrl: origin,
    embeddingOrigin: origin,
    language: '',
    request: interactive,
    openRoute: interactive,
    device: interactive,
    subscribeRefresh: () => () => {},
    subscribeDevice: () => () => {},
  }
  const html = renderToString(<Dashboard screen="today" initialDocument={document} documentPath={documentPath}
    route={route} host={host} colorScheme="light" />)
  // React Native Web exposes the compiled rules alongside its server-rendered markup.
  const sheet = (StyleSheet as typeof StyleSheet & { getSheet(): { id: string; textContent: string } }).getSheet()
  return { html, sheet }
}
