import React from 'react'
import { renderToString } from 'react-dom/server.edge'
import { StyleSheet } from 'react-native'
import { DashboardShell } from './shell/Shell'
import type { DashboardHost, ShellProps } from './host'

/** A capability of the browser host: present, so the screen draws what it offers, and failing if anything calls it on the server. */
const browserOnly = <T extends object>() => new Proxy({}, { get: () => async () => { throw new Error('Dashboard actions require the browser host') } }) as T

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
    // The browser host's capabilities, so what a screen offers by them is drawn the same on the server and at hydration; none runs here.
    selectCalendarMode: interactive,
    printItinerary: () => { throw new Error('Dashboard actions require the browser host') },
    organizationCreated: () => { throw new Error('Dashboard actions require the browser host') },
    download: interactive,
    upload: interactive,
    account: browserOnly<NonNullable<DashboardHost['account']>>(),
    billing: browserOnly<NonNullable<DashboardHost['billing']>>(),
    clipboard: browserOnly<NonNullable<DashboardHost['clipboard']>>(),
    photos: browserOnly<NonNullable<DashboardHost['photos']>>(),
    pdf: browserOnly<NonNullable<DashboardHost['pdf']>>(),
  }
  const html = renderToString(<DashboardShell {...props} host={host} colorScheme="light" />)
  // React Native Web exposes the compiled rules alongside its server-rendered markup.
  const sheet = (StyleSheet as typeof StyleSheet & { getSheet(): { id: string; textContent: string } }).getSheet()
  return { html, sheet }
}
