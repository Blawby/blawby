import { ReadFailure } from '../ReadFailure'
import React, { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { Text } from '../Typography'
import { SearchField } from '../FormControls'
import { Navigation } from '../ScreenGlyphs'
import type { CatalogField } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { readPin, writePin } from './pinShared'
import { newRequestId } from '../requestId'
import { useMessage, Said, type CatalogInk } from './ink'

type Suggestion = { google_place_id: string; name: string; address_label: string; business: boolean }
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * A search of Google Maps places through the server's Autocomplete and Place Details operations. One session token covers a search and the
 * details of the chosen prediction; choosing a place fills the address fields the document names.
 */
export function PlaceControl({ field, value, host, setValues, opened, open, disabled, ink }: { field: CatalogField; value: string; host: DashboardHost; setValues(next: Record<string, string>): void
  /** Whether the address fields the search fills are on the form, and what puts them there. */
  opened: boolean; open(): void; disabled: boolean; ink: CatalogInk }) {
  const say = useMessage(undefined, host)
  const place = field.place!
  // Only a search for the business itself names a listing to import from. An address search fills the address, even where Google knows a business there.
  const listing = place.purpose !== 'address'
  const [text, setText] = useState(value)
  const [suggestions, setSuggestions] = useState<Suggestion[]>()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ message: string; retry(): void }>()
  const [locationMessage, setLocationMessage] = useState('')
  const [streetless, setStreetless] = useState(false)
  const token = useRef<string | null>(null)
  const latest = useRef(0)
  const chosen = useRef<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { latest.current++; if (timer.current) clearTimeout(timer.current) }, [])
  function type(next: string) {
    setText(next)
    setValues({ [field.key]: next.slice(0, 200), ...Object.fromEntries([listing ? place.targets.place_id : undefined, place.targets.pin].filter((key): key is string => Boolean(key)).map(key => [key, ''])) })
    if (next === chosen.current) return
    chosen.current = null
    if (timer.current) clearTimeout(timer.current)
    const request = ++latest.current
    setSuggestions(undefined); setFailure(undefined); setStreetless(false)
    if (next.trim().length < place.min_length) { setBusy(false); return }
    setBusy(true)
    timer.current = setTimeout(() => void search(next.trim(), request), 250)
  }
  async function search(input: string, request: number) {
    token.current ??= newRequestId()
    try {
      const response = await host.request(place.autocomplete_path, 'POST', { input, session_token: token.current, purpose: place.purpose })
      if (!isRecord(response) || !Array.isArray(response.suggestions)) throw new Error('Invalid place suggestions')
      if (request === latest.current) setSuggestions(response.suggestions as Suggestion[])
    } catch (cause) { if (request === latest.current) setFailure({ message: say(cause, 'read', place.search_failed_label), retry: () => { setFailure(undefined); setBusy(true); void search(input, ++latest.current) } }) } finally { if (request === latest.current) setBusy(false) }
  }
  /** Fill the address from a suggestion, or from where the reader is: there the pin is their own position, and the search text stays. */
  async function choose(suggestion: Suggestion | { latitude: number; longitude: number }) {
    const here = 'latitude' in suggestion ? suggestion : null
    const name = 'latitude' in suggestion ? text : suggestion.name
    const session = token.current ?? newRequestId()
    token.current = null
    chosen.current = name
    if (timer.current) clearTimeout(timer.current)
    const request = ++latest.current
    setSuggestions(undefined); setFailure(undefined); setStreetless(false); setBusy(true); setText(name)
    try {
      const details = await host.request(place.details_path, 'POST', { ...'latitude' in suggestion ? suggestion : { google_place_id: suggestion.google_place_id }, session_token: session, purpose: place.purpose })
      if (!isRecord(details)) throw new Said(place.details_failed_label)
      const postalAddress = isRecord(details.address) ? details.address : null
      const lines = Array.isArray(postalAddress?.addressLines) ? postalAddress.addressLines.map(String) : []
      // A place with no street address (a road, an area) still fills its country, town and pin, and the reader enters the street.
      const complete = typeof postalAddress?.regionCode === 'string' && lines.length > 0
      if (!complete && !place.fields) throw new Said(place.no_address_label)
      const address = postalAddress ?? (isRecord(details.address_area) ? details.address_area : {})
      const t = place.targets
      const fill: Record<string, string> = { [field.key]: name }
      if (t.country) fill[t.country] = typeof address.regionCode === 'string' ? address.regionCode : ''
      if (t.address) fill[t.address] = t.address_line_2 ? lines[0] ?? '' : lines.join(', ')
      if (t.address_line_2) fill[t.address_line_2] = lines.slice(1).join(', ')
      // Only a business is a place to import from; an address, or the reader's position, leaves none behind.
      if (t.place_id) fill[t.place_id] = listing && 'business' in suggestion && suggestion.business ? suggestion.google_place_id : ''
      if (t.city) fill[t.city] = typeof address.locality === 'string' ? address.locality : ''
      if (t.state) fill[t.state] = typeof address.administrativeArea === 'string' ? address.administrativeArea : ''
      if (t.zip_code) fill[t.zip_code] = typeof address.postalCode === 'string' ? address.postalCode : ''
      if (t.sublocality) fill[t.sublocality] = typeof address.sublocality === 'string' ? address.sublocality : ''
      if (t.language_code) fill[t.language_code] = typeof address.languageCode === 'string' ? address.languageCode : ''
      if (t.timezone && typeof details.timezone === 'string') fill[t.timezone] = details.timezone
      if (t.latitude && t.longitude) {
        fill[t.latitude] = ''
        fill[t.longitude] = ''
      }
      const { latitude, longitude } = here ?? details
      if (typeof latitude === 'number' && typeof longitude === 'number') {
        const candidate = writePin(latitude, longitude)
        if (readPin(candidate)) {
          if (t.pin) fill[t.pin] = candidate
          if (t.latitude && t.longitude) {
            fill[t.latitude] = String(latitude)
            fill[t.longitude] = String(longitude)
          }
        }
      }
      if (request === latest.current) { setValues(fill); setStreetless(!complete); open() }
    } catch (cause) { chosen.current = null; if (request === latest.current) setFailure({ message: say(cause, 'read', place.details_failed_label), retry: () => void choose(suggestion) }) } finally { if (request === latest.current) setBusy(false) }
  }
  async function currentLocation() {
    const control = place.current_location!
    const request = ++latest.current
    setLocationMessage(''); setBusy(true)
    try {
      const point = await host.currentLocation?.()
      if (request !== latest.current) return
      if (point) await choose(point)
      else setLocationMessage(point === null ? control.denied : control.failed)
    } catch { if (request === latest.current) setLocationMessage(control.failed) } finally { if (request === latest.current) setBusy(false) }
  }
  return <View style={{ gap: 8 }}>
    <SearchField label={field.label} placeholder={field.placeholder} value={text} setValue={type} autoFocus={!listing && !field.display_only} disabled={disabled} ink={ink} />
    {busy ? <ActivityIndicator /> : null}
    {place.current_location && !suggestions?.length && !(place.fields && opened) ? <Pressable accessibilityRole="button" disabled={disabled || busy} onPress={() => void currentLocation()} style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View style={{ width: 48, height: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.card }}><Navigation size={20} color={ink.text} /></View>
      <Text style={{ flex: 1, color: ink.text }}>{place.current_location.label}</Text></Pressable> : null}
    {locationMessage ? <Text accessibilityLiveRegion="polite" style={{ color: ink.secondary }}>{locationMessage}</Text> : null}
    {suggestions?.map(suggestion => <Pressable key={suggestion.google_place_id} accessibilityRole="button" accessibilityLabel={`${suggestion.name} ${suggestion.address_label}`} disabled={disabled} onPress={() => void choose(suggestion)}
      style={{ paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: ink.border }}>
      <Text style={{ color: ink.text, fontWeight: '500' }}>{suggestion.name}</Text><Text style={{ color: ink.secondary }}>{suggestion.address_label}</Text></Pressable>)}
    {!opened && place.manual_label && text.trim() ? <Pressable testID="place-manual" accessibilityRole="button" disabled={disabled} onPress={() => { type(''); open() }} style={{ minHeight: 48, justifyContent: 'center' }}>
      <Text style={{ color: ink.text, fontWeight: '500' }}>{place.manual_label}</Text></Pressable> : null}
    {!busy && suggestions !== undefined && !suggestions.length && !failure && text.trim().length >= place.min_length && text !== chosen.current ? <Text style={{ color: ink.secondary }}>{place.empty_label}</Text> : null}
    {suggestions?.length ? <Text style={{ color: ink.secondary, textAlign: 'right', fontSize: 12 }}>{place.attribution}</Text> : null}
    {!!failure && <ReadFailure {...failure} color={ink.accent} />}
    {streetless ? <Text accessibilityRole="alert" style={{ color: ink.accent }}>{place.no_address_label}</Text> : null}
  </View>
}
