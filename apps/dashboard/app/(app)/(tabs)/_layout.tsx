import React from 'react'
import { Tabs } from 'expo-router'
import { useWorkspace } from '../../../src/native/session'

export default function TabsLayout() {
  const { sections, organizationsLabel } = useWorkspace()
  return <Tabs screenOptions={{ headerShown: false }}>
    <Tabs.Screen name="index" options={{ title: sections.today?.label, href: sections.today ? undefined : null }} />
    <Tabs.Screen name="inbox" options={{ title: sections.messages?.label, href: sections.messages ? undefined : null }} />
    <Tabs.Screen name="calendar" options={{ title: sections.calendar?.label, href: sections.calendar ? undefined : null }} />
    <Tabs.Screen name="organizations" options={{ title: organizationsLabel }} />
  </Tabs>
}
