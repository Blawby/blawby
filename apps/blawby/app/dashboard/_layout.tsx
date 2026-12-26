import React, { useState } from 'react'
import { Platform } from 'react-native'
import { Head } from 'expo-router/head'
import { Navigator } from 'expo-router/build/views/Navigator'
import { Stack } from 'expo-router/stack'
import type { NativeStackNavigationOptions } from 'expo-router'
import { useNavigationState } from 'expo-router/build/react-navigation/core/useNavigationState'
import { useRoute } from 'expo-router/build/react-navigation/core/useRoute'
import { DashboardTitle } from '@blawby/dashboard/native'
import { createWriting, dashboardVisitAddress, sheetOpener } from '../../src/host'
import { dashboardPageUnavailable } from '../../src/web/dashboard-page'
import { DashboardRoute, WebVisit } from '../../src/DashboardRoute'

export default function DashboardLayout() {
  return Platform.OS === 'web' ? <Navigator><WorkspaceLayout /></Navigator> : <NativeWorkspaceLayout />
}

function NativeWorkspaceLayout() {
  const { key } = useRoute()
  // Expo Router seeds the child stack on its parent route before either layout renders.
  const state = useNavigationState(state => state.routes.find(route => route.key === key)?.state)
  if (!state) throw new Error('Dashboard layout has no stack state')
  const routes = state.routes.filter(route => !route.isPreloaded)
  const sheets = routes.map((visit, index) => {
    const address = dashboardVisitAddress(visit)
    return index > 0 && address !== undefined && sheetOpener(routes[index - 1], address) !== undefined
  })
  // Keep one stack of visits. Singular pushes move old keys, which can reshuffle UIKit's presented controllers.
  return <Stack screenOptions={({ route }): NativeStackNavigationOptions => {
    const index = routes.findIndex(visit => visit.key === route.key)
    // Keep the native presentation stable on rotation. The pane owns its layout at the new width.
    if (sheets[index]) return { headerShown: false, presentation: 'transparentModal', animation: 'slide_from_bottom', gestureEnabled: false, gestureDirection: 'horizontal' }
    // UIKit pushes a card behind any presented modal. Present a full screen above that part of the same history.
    const aboveSheet = Platform.OS === 'ios' && index > 0 && sheets.slice(0, index).some(Boolean)
    return { headerShown: false, presentation: aboveSheet ? 'fullScreenModal' : 'card' }
  }} />
}

function BrowserTitle({ title }: { title: string }) {
  return <Head><title>{title}</title></Head>
}

function WorkspaceLayout() {
  const { state } = Navigator.useContext()
  const [writing] = useState(createWriting)
  const visit = state.routes[state.index]
  const href = dashboardVisitAddress(visit)
  if (!href) throw new Error('Dashboard layout has no focused visit')
  // Expo keeps the incoming URL on the visit. Rebuilding it from params escapes a malformed percent sequence again.
  const unavailable = dashboardPageUnavailable(visit?.path ?? href)
  // A dialog and its opener are separate visits to the same layout. Reconcile their panes here so a shared pane keeps its controls and DOM.
  return <WebVisit.Provider value={{ state, writing, unavailable }}>
    {unavailable ? null : <DashboardTitle.Provider value={BrowserTitle}>
      <DashboardRoute url={href} state={state} writing={writing} />
    </DashboardTitle.Provider>}
    <Navigator.Slot />
  </WebVisit.Provider>
}
