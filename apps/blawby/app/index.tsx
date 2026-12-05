import React from 'react'
import { useLocalSearchParams } from 'expo-router'
import { Screen } from '../src/Screen'

export default function AccountToday() {
  const { range } = useLocalSearchParams<{ range?: string }>()
  const query = new URLSearchParams({ document: 'true', range: range === 'upcoming' ? 'upcoming' : 'today' })
  return <Screen screen="today" documentPath={`/api/account/today?${query}`} route="/dashboard/account" />
}
