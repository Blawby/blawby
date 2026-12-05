import React from 'react'
import { Tabs } from 'expo-router'
import { useWorkspace } from '../../../src/native/session'

export default function TabsLayout() {
  const { sections, organizationsLabel } = useWorkspace()
  return <Tabs screenOptions={{ headerShown: false }}>
    <Tabs.Screen name="index" options={{ title: sections.today?.label }} />
    <Tabs.Screen name="inbox" options={{ title: sections.messages?.label }} />
    <Tabs.Screen name="calendar" options={{ title: sections.calendar?.label }} />
    <Tabs.Screen name="organizations" options={{ title: organizationsLabel }} />
  </Tabs>
}
