import React from 'react'
import { useLocalSearchParams } from 'expo-router'
import { Screen } from '../../../../../src/Screen'

/** A session's form (or `new`), as the calendar and a conversation open it: the server's document for that offering, time and place. */
export default function CalendarSession() {
  const { org, session, product_id, location_id, date, month, view } = useLocalSearchParams<{ org: string; session: string; product_id?: string; location_id?: string; date?: string; month?: string; view?: string }>()
  const query = new URLSearchParams({ org, ...(session === 'new' ? {} : { session_id: session }),
    ...Object.fromEntries(Object.entries({ product_id, location_id, date, month, view }).filter((entry): entry is [string, string] => Boolean(entry[1]))) })
  return <Screen screen="catalog" documentPath={`/api/dashboard/sessions/form?${query}`} route={`/dashboard/${org}/calendar`} />
}
