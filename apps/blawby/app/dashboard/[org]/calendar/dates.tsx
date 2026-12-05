import React from 'react'
import { useLocalSearchParams } from 'expo-router'
import { Screen } from '../../../../src/Screen'

/** The dates form the Places selection opens: its places, days and weekdays, from the server's document. */
export default function PlaceDates() {
  const { org, places, from, to, weekdays } = useLocalSearchParams<{ org: string; places?: string; from?: string; to?: string; weekdays?: string }>()
  const query = new URLSearchParams({ org, ...(places ? { places } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}), ...(weekdays ? { weekdays } : {}) })
  return <Screen screen="catalog" documentPath={`/api/dashboard/places/dates?${query}`} route={`/dashboard/${org}/calendar`} />
}
