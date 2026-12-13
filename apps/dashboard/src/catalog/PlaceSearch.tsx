import { ReadFailure } from '../ReadFailure'
import React, { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { useMessage, Said, type CatalogInk } from './ink'

interface Suggestion { google_place_id: string; name: string; address_label: string }
const isSuggestions = (value: unknown): value is { suggestions: Suggestion[] } => typeof value === 'object' && value !== null && Array.isArray((value as { suggestions?: unknown }).suggestions)
/** Google's place sessions take any UUID; Hermes has no `crypto.randomUUID`. */
const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
  const random = Math.floor(Math.random() * 16)
  return (character === 'x' ? random : (random & 3) | 8).toString(16)
})

/** Find the place on Google Maps: predictions as the host types, and picking one connects it. */
export function PlaceSearch({ doc, host, ink, saved }: { doc: CatalogScreenDocument; host: DashboardHost; ink: CatalogInk; saved(): Promise<void> }) {
  const say = useMessage(undefined, host)
  const control = doc.place_search
  const [input, setInput] = useState(control?.initial ?? '')
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [busy, setBusy] = useState(false)
  const [readError, setReadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [failure, setFailure] = useState('')
  const session = useRef<string>(undefined)
  const latest = useRef(0)
  useEffect(() => {
    setReadError('')
    const request = ++latest.current
    if (!control || input.trim().length < 3) { setSuggestions([]); return }
    const timer = setTimeout(async () => {
      session.current ??= uuid()
      try {
        const response = await host.request(control.autocomplete_path, 'POST', { input: input.trim(), session_token: session.current })
        if (!isSuggestions(response)) throw new Error('Invalid address suggestions')
        if (request === latest.current) setSuggestions(response.suggestions)
      } catch (cause) { if (request === latest.current) { setSuggestions([]); setReadError(say(cause, 'read', control.failure)) } }
    }, 300)
    return () => clearTimeout(timer)
  }, [input, control, host, attempt, say])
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
    } catch (cause) { setFailure(say(cause)) } finally { setBusy(false) }
  }
  return <View style={{ gap: 8 }}>
    <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600' }}>{control.label}</Text>
    <Text style={{ color: ink.secondary }}>{control.description}</Text>
    <TextInput accessibilityLabel={control.label} value={input} onChangeText={setInput} editable={!busy} autoCapitalize="none"
      style={{ color: ink.text, borderColor: ink.border, borderWidth: 1, borderRadius: 8, padding: 12 }} />
    {busy ? <View style={{ flexDirection: 'row', gap: 8 }}><ActivityIndicator /><Text style={{ color: ink.secondary }}>{control.connecting_label}</Text></View> : null}
    {suggestions.map(place => <Pressable key={place.google_place_id} accessibilityRole="button" disabled={busy} onPress={() => void choose(place)} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.card }}>
      <Text style={{ color: ink.text }}>{place.name}</Text><Text style={{ color: ink.secondary }}>{place.address_label}</Text></Pressable>)}
    {readError && <ReadFailure message={readError} retry={() => setAttempt(count => count + 1)} color={ink.accent} />}
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
  </View>
}
