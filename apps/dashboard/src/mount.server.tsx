import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server.browser'
import { StyleSheet, View } from 'react-native'
import type { TodayScreenResponse } from '../../../shared/today-screen'
import { Layout } from './Layout'

/** Render the same authorized nodes into the initial HTML, before the browser host mounts. */
export function renderToday(document: TodayScreenResponse, origin: string) {
  const { layout, presentation } = document.screen
  const ink = { ...presentation.light, error: presentation.light.accent }
  const interactive = () => { throw new Error('Dashboard actions require the browser host') }
  const html = renderToStaticMarkup(<View style={{ alignItems: 'center' }}>
    {[layout.header, layout.body].map(node => <Layout key={node.id} node={node} styles={layout.styles}
      ink={ink} origin={origin} offer={document.notification_offer} busy={false} action={interactive} deviceAction={interactive} />)}
  </View>)
  // React Native Web exposes the compiled rules alongside its server-rendered markup.
  const sheet = (StyleSheet as typeof StyleSheet & { getSheet(): { id: string; textContent: string } }).getSheet()
  return { html, sheet }
}
