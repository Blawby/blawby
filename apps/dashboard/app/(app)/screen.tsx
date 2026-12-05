import React from 'react'
import { useLocalSearchParams } from 'expo-router'
import { Page } from '../../src/native/Page'

/** Any server layout document a screen opens. */
export default function Screen() {
  const { endpoint } = useLocalSearchParams<{ endpoint: string }>()
  return <Page key={endpoint} screen="layout" documentPath={endpoint} />
}
