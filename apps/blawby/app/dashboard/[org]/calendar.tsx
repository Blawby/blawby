import React from 'react'
import { useLocalSearchParams } from 'expo-router'
import { Screen } from '../../../src/Screen'

export default function AllHomes() {
  const { org, location_id, from } = useLocalSearchParams<{ org: string; location_id?: string; from?: string }>()
  const query = new URLSearchParams({ view: 'scope', org })
  if (location_id) query.set('location_id', location_id)
  if (from) query.set('from', from)
  return <Screen screen="all_homes" documentPath={`/api/dashboard/bookings/calendar?${query}`} route={`/dashboard/${org}/calendar`} />
}
