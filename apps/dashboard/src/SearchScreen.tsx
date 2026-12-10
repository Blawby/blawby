import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, useColorScheme, View } from 'react-native'
import { Modal } from './Dialog'
import { catalogScreenDocumentSchema, type CatalogScreenDocument } from '../../../shared/catalog-screen'
import type { DashboardProps } from './host'
import { Search, X } from './Glyphs'
import { Backdrop } from './Backdrop'
import { dashboardPresentation } from '../../../shared/dashboard-presentation'

interface Result { id: string; title: string; snippet?: string; path: string; type: string }
interface Entry { id: string; label: string; detail?: string; to: string }
const isResults = (value: unknown): value is { results: Result[] } => typeof value === 'object' && value !== null && Array.isArray((value as { results?: unknown }).results)
const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause)

/** The search palette: the business's records from the server as the reader types, then the Menu's rows that match. */
export function SearchScreen({ host, documentPath, colorScheme }: DashboardProps) {
  const [doc, setDoc] = useState<CatalogScreenDocument>()
  const [more, setMore] = useState<CatalogScreenDocument[]>([])
  const [term, setTerm] = useState('')
  const [results, setResults] = useState<Result[]>([])
  const [loading, setLoading] = useState(false)
  const [failure, setFailure] = useState('')
  const latest = useRef(0)
  const systemScheme = useColorScheme()
  const scheme = colorScheme ?? systemScheme
  useEffect(() => {
    let current = true
    host.request(documentPath).then(value => { if (current) setDoc(catalogScreenDocumentSchema.parse(value)) }, cause => { if (current) setFailure(message(cause)) })
    return () => { current = false }
  }, [host, documentPath])
  const palette = doc?.palette
  useEffect(() => {
    let current = true
    Promise.all((palette?.documents ?? []).map(path => host.request(path).then(value => catalogScreenDocumentSchema.parse(value)))).then(
      value => { if (current) setMore(value) }, cause => { if (current) setFailure(message(cause)) })
    return () => { current = false }
  }, [host, palette])
  useEffect(() => {
    const query = term.trim()
    const request = ++latest.current
    if (!palette?.results_path || !query) { setResults([]); setLoading(false); setFailure(''); return }
    setLoading(true)
    setFailure('')
    const timer = setTimeout(() => {
      host.request(`${palette.results_path!}&q=${encodeURIComponent(query)}`).then(value => {
        if (!isResults(value)) throw new Error(palette.failure_label)
        if (request === latest.current) { setResults(value.results); setLoading(false) }
      }, cause => { if (request === latest.current) { setResults([]); setFailure(message(cause)); setLoading(false) } })
    }, 120)
    return () => clearTimeout(timer)
  }, [term, palette, host])
  const groups = useMemo(() => {
    if (!palette) return []
    const byLabel = new Map<string, Entry[]>()
    for (const result of results) {
      const label = palette.groups[result.type] ?? palette.fallback_group
      byLabel.set(label, [...byLabel.get(label) ?? [], { id: result.id, label: result.title, detail: result.snippet === result.title ? undefined : result.snippet, to: result.path }])
    }
    const query = term.trim().toLowerCase()
    const matching = (screen: CatalogScreenDocument) => screen.rows.filter(row => row.to && (!query || `${row.label} ${row.summary ?? ''}`.toLowerCase().includes(query)))
      .map((row): Entry => ({ id: row.id, label: row.label, detail: row.summary, to: row.to! }))
    const menus = [doc!, ...more].map(screen => [screen.title, matching(screen)] as const).filter(([, entries]) => entries.length)
    return [...byLabel.entries(), ...menus]
  }, [palette, results, doc, more, term])
  const ink = doc?.presentation[scheme === 'dark' ? 'dark' : 'light']
  const close = () => host.closed?.()
  async function open(entry: Entry) {
    try { await host.openRoute({ to: entry.to, presentation: 'page' }); close() } catch (cause) { setFailure(message(cause)) }
  }
  return <Modal visible transparent animationType="fade" presentationStyle="overFullScreen" accessibilityLabel={palette?.title} onRequestClose={close}>
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'flex-start', paddingTop: 72 }}>
      <Backdrop onPress={close} color={(ink ?? dashboardPresentation[scheme === 'dark' ? 'dark' : 'light']).scrim} />
      {ink && palette ? <View accessibilityViewIsModal testID="dashboard-search-palette" style={{ backgroundColor: ink.background, width: 640, maxWidth: '96%', maxHeight: '80%', borderRadius: 12, overflow: 'hidden', borderColor: ink.border, borderWidth: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderBottomColor: ink.border, borderBottomWidth: 1 }}>
          <Search size={18} color={ink.secondary} />
          <TextInput autoFocus accessibilityLabel={palette.title} placeholder={palette.placeholder} placeholderTextColor={ink.secondary} value={term} onChangeText={setTerm}
            autoCapitalize="none" autoCorrect={false} style={{ flex: 1, color: ink.text, fontSize: 16, paddingVertical: 8 }} />
          {loading ? <ActivityIndicator /> : null}
          <Pressable accessibilityRole="button" accessibilityLabel={palette.close_label} onPress={close} style={{ height: 36, width: 36, alignItems: 'center', justifyContent: 'center' }}><X size={18} color={ink.text} /></Pressable>
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 8 }}>
          {groups.map(([label, entries]) => <View key={label}>
            <Text accessibilityRole="header" style={{ color: ink.secondary, fontSize: 12, fontWeight: '600', paddingHorizontal: 8, paddingVertical: 6 }}>{label}</Text>
            {entries.map(entry => <Pressable key={entry.id} accessibilityRole="link" onPress={() => void open(entry)} style={{ paddingHorizontal: 8, paddingVertical: 10, borderRadius: 8 }}>
              <Text style={{ color: ink.text, fontSize: 15 }}>{entry.label}</Text>
              {entry.detail ? <Text numberOfLines={1} style={{ color: ink.secondary, fontSize: 13 }}>{entry.detail}</Text> : null}
            </Pressable>)}
          </View>)}
          {term.trim() && !loading && !failure && !results.length && !groups.length ? <Text style={{ color: ink.secondary, padding: 16 }}>{palette.empty_label.replace('{value}', term.trim())}</Text> : null}
          {failure ? <Text accessibilityRole="alert" testID="dashboard-search-error" style={{ color: ink.accent, padding: 16 }}>{palette.failure_label}: {failure}</Text> : null}
        </ScrollView>
      </View> : failure ? <Text accessibilityRole="alert" style={{ color: 'white', padding: 16 }}>{failure}</Text> : null}
    </View>
  </Modal>
}
