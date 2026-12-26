import React, { useState } from 'react'
import { Platform } from 'react-native'
import { Navigator } from 'expo-router/build/views/Navigator'
import { Stack } from 'expo-router/stack'
import { useLocalSearchParams } from 'expo-router/build/hooks/useLocalSearchParams'
import { createWriting, dashboardAddress, screenId } from '../../src/host'
import { dashboardPageUnavailable } from '../../src/web/dashboard-page'
import { DashboardRoute, WebVisit } from './[...path]'

export default function DashboardLayout() {
  if (Platform.OS !== 'web') return <Stack screenOptions={{ headerShown: false }}>
    <Stack.Screen name="[...path]" dangerouslySingular={screenId} />
  </Stack>
  return <Navigator><WorkspaceLayout /></Navigator>
}

function WorkspaceLayout() {
  const { state } = Navigator.useContext()
  const href = dashboardAddress(useLocalSearchParams())
  const unavailable = dashboardPageUnavailable(href)
  const [writing] = useState(createWriting)
  // A dialog and its opener are separate visits to the same layout. Reconcile their panes here so a shared pane keeps its controls and DOM.
  return <WebVisit.Provider value={{ state, writing, unavailable }}>
    {unavailable ? null : <DashboardRoute url={href} state={state} writing={writing} />}
    <Navigator.Slot />
  </WebVisit.Provider>
}
