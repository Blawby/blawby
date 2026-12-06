import React from 'react'
import { renderToString } from 'react-dom/server.edge'
import { StyleSheet } from 'react-native'
import { DashboardShell } from './shell/Shell'
import type { DashboardHost, ShellProps } from './host'

/** Render the shell that the authorized browser host will hydrate: its tabs, its panes and the documents the server read for them. */
export function renderShell(props: Omit<ShellProps, 'host' | 'colorScheme'>, origin: string) {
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
  const html = renderToString(<DashboardShell {...props} host={host} colorScheme="light" />)
  // React Native Web exposes the compiled rules alongside its server-rendered markup.
  const sheet = (StyleSheet as typeof StyleSheet & { getSheet(): { id: string; textContent: string } }).getSheet()
  return { html, sheet }
}
