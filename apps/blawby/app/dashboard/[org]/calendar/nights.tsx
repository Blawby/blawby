import React from 'react'
import { useLocalSearchParams } from 'expo-router'
import { Screen } from '../../../../src/Screen'

/** The nights form the All Homes selection opens: its homes, dates and weekdays, from the server's document. */
export default function StayNights() {
  const { org, product_ids, from, to, weekdays } = useLocalSearchParams<{ org: string; product_ids?: string; from?: string; to?: string; weekdays?: string }>()
  const query = new URLSearchParams({ org, ...(product_ids ? { product_ids } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}), ...(weekdays ? { weekdays } : {}) })
  return <Screen screen="catalog" documentPath={`/api/dashboard/stay-homes/nights?${query}`} route={`/dashboard/${org}/calendar`} />
}
