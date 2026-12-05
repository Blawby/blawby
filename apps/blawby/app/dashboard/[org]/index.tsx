import React from 'react'
import { useLocalSearchParams } from 'expo-router'
import { Screen } from '../../../src/Screen'

export default function Today() {
  const { org, range } = useLocalSearchParams<{ org: string; range?: string }>()
  const query = new URLSearchParams({ document: 'true', range: range === 'upcoming' ? 'upcoming' : 'today', org })
  return <Screen screen="today" documentPath={`/api/dashboard/today?${query}`} route={`/dashboard/${org}`} />
}
