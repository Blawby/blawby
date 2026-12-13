import React, { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Platform, Pressable, Text, View } from 'react-native'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { reportBrowserError } from '../../../../utils/browser-error-reporter'
import type { DashboardHost } from '../host'
import { SearchField } from '../FormControls'
import { FailureCard } from '../FailureCard'
import { Said, type CatalogInk } from './ink'

interface Suggestion { google_place_id: string; name: string; address_label: string }
const isSuggestions = (value: unknown): value is { suggestions: Suggestion[] } => typeof value === 'object' && value !== null && Array.isArray((value as { suggestions?: unknown }).suggestions)
/** Google's place sessions take any UUID; Hermes has no `crypto.randomUUID`. */
const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
  const random = Math.floor(Math.random() * 16)
  return (character === 'x' ? random : (random & 3) | 8).toString(16)
})

/** Find the place on Google Maps: predictions as the host types, and picking one connects it. */
export function PlaceSearch({ doc, host, ink, saved }: { doc: CatalogScreenDocument; host: DashboardHost; ink: CatalogInk; saved(): Promise<void> }) {
  const control = doc.place_search
  const [input, setInput] = useState(control?.initial ?? '')
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const session = useRef<string>(undefined)
  const latest = useRef(0)
  useEffect(() => {
    const request = ++latest.current
    setSuggestions([])
    setFailure('')
    if (!control || input.trim().length < 3) return
    const timer = setTimeout(async () => {
      session.current ??= uuid()
      try {
        const response = await host.request(control.autocomplete_path, 'POST', { input: input.trim(), session_token: session.current })
        if (!isSuggestions(response)) throw new Said(control.failure)
        if (request === latest.current) setSuggestions(response.suggestions)
      } catch (cause) {
        if (request === latest.current) setFailure(control.failure)
        if (Platform.OS === 'web') reportBrowserError(cause, 'browser_error', 'search Google Maps')
        else globalThis.reportError?.(cause)
      }
    }, 300)
    return () => { latest.current++; clearTimeout(timer) }
  }, [input, control, host, attempt])
  if (!control) return null
  async function choose(place: Suggestion) {
    setBusy(true)
    setFailure('')
    const token = session.current ?? uuid()
    session.current = undefined
    try {
      const result = await host.request(control!.sync_path, 'POST', { organization_id: control!.organization_id, location_id: control!.location_id, google_place_id: place.google_place_id, session_token: token })
      if (typeof result !== 'object' || result === null || (result as { success?: unknown }).success !== true) throw new Said(control!.failure)
      await saved()
    } catch (cause) {
      setFailure(control!.failure)
      if (Platform.OS === 'web') reportBrowserError(cause, 'browser_error', 'sync Google Maps place')
      else globalThis.reportError?.(cause)
    } finally { setBusy(false) }
  }
  return <View style={{ gap: 8 }}>
    <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600' }}>{control.label}</Text>
    <Text style={{ color: ink.secondary }}>{control.description}</Text>
    <SearchField label={control.label} value={input} setValue={setInput} ink={ink} autoFocus disabled={busy} />
    {busy ? <View style={{ flexDirection: 'row', gap: 8 }}><ActivityIndicator /><Text style={{ color: ink.secondary }}>{control.connecting_label}</Text></View> : null}
    {suggestions.map(place => <Pressable key={place.google_place_id} accessibilityRole="button" disabled={busy} onPress={() => void choose(place)} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.card }}>
      <Text style={{ color: ink.text }}>{place.name}</Text><Text style={{ color: ink.secondary }}>{place.address_label}</Text></Pressable>)}
    {failure && control.retry_label ? <FailureCard failure={{ title: control.label, message: failure, image: '/images/empty-states/error.webp',
      retry_label: control.retry_label, retry: () => setAttempt(value => value + 1) }} ink={ink} origin={host.apiBaseUrl} />
      : failure ? <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text> : null}
  </View>
}
