import React, { useState } from 'react'
import { Platform } from 'react-native'
import { Head } from 'expo-router/head'
import { Navigator } from 'expo-router/build/views/Navigator'
import { Stack } from 'expo-router/stack'
import { DashboardTitle } from '@blawby/dashboard/native'
import { createWriting, dashboardVisitAddress, screenId } from '../../src/host'
import { dashboardPageUnavailable } from '../../src/web/dashboard-page'
import { DashboardRoute, WebVisit } from '../../src/DashboardRoute'

export default function DashboardLayout() {
  if (Platform.OS !== 'web') return <Stack screenOptions={{ headerShown: false }}>
    <Stack.Screen name="[scope]/index" dangerouslySingular={screenId} />
    <Stack.Screen name="[scope]/calendar" dangerouslySingular={screenId} />
    <Stack.Screen name="[scope]/products" dangerouslySingular={screenId} />
    <Stack.Screen name="[scope]/messages" dangerouslySingular={screenId} />
    <Stack.Screen name="[scope]/menu" dangerouslySingular={screenId} />
    <Stack.Screen name="[scope]/[...path]" dangerouslySingular={screenId} />
  </Stack>
  return <Navigator><WorkspaceLayout /></Navigator>
}

function BrowserTitle({ title }: { title: string }) {
  return <Head><title>{title}</title></Head>
}

function WorkspaceLayout() {
  const { state } = Navigator.useContext()
  const [writing] = useState(createWriting)
  const href = dashboardVisitAddress(state.routes[state.index])
  if (!href) throw new Error('Dashboard layout has no focused visit')
  const unavailable = dashboardPageUnavailable(href)
  // A dialog and its opener are separate visits to the same layout. Reconcile their panes here so a shared pane keeps its controls and DOM.
  return <WebVisit.Provider value={{ state, writing, unavailable }}>
    {unavailable ? null : <DashboardTitle.Provider value={BrowserTitle}>
      <DashboardRoute url={href} state={state} writing={writing} />
    </DashboardTitle.Provider>}
    <Navigator.Slot />
  </WebVisit.Provider>
}
