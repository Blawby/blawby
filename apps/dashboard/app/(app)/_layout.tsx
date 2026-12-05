import React from 'react'
import { ActivityIndicator, Text } from 'react-native'
import { Stack } from 'expo-router'
import { WorkspaceProvider } from '../../src/native/session'

export default function Workspace() {
  return <WorkspaceProvider loading={<ActivityIndicator />} failed={message => <Text accessibilityRole="alert">{message}</Text>}>
    <Stack screenOptions={{ headerShown: false }} />
  </WorkspaceProvider>
}
