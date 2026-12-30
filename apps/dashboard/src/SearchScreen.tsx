import { ReadFailure } from './ReadFailure'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useMessage } from './catalog/ink'
import { ActivityIndicator, Pressable, ScrollView, useColorScheme, View } from 'react-native'
import { Text, TextInput } from './Typography'
import { Modal } from './Dialog'
import { catalogScreenDocumentSchema, type CatalogScreenDocument } from '../../../shared/catalog-screen'
import type { DashboardProps } from './host'
import { Search, X } from './Glyphs'
import { Backdrop } from './Backdrop'
import { dashboardPresentation } from '../../../shared/dashboard-presentation'
import { inkOf } from './ink'

interface Result { id: string; title: string; snippet?: string; path: string; type: string }
interface Entry { id: string; label: string; detail?: string; to: string }

/** The search palette: the business's records from the server as the reader types, then the Menu's rows that match. */
export function SearchScreen({ host, documentPath, colorScheme }: DashboardProps) {
  const say = useMessage(undefined, host)
  const [doc, setDoc] = useState<CatalogScreenDocument>()
  const [more, setMore] = useState<CatalogScreenDocument[]>([])
  const [term, setTerm] = useState('')
  const [results, setResults] = useState<Result[]>([])
  const [loading, setLoading] = useState(false)
  const [failure, setFailure] = useState('')
  const [attempt, setAttempt] = useState(0)
  const retry = () => setAttempt(count => count + 1)
  const latest = useRef(0)
  const currentHost = useRef(host)
  currentHost.current = host
  const systemScheme = useColorScheme()
  const scheme = colorScheme ?? systemScheme
  useEffect(() => {
    let current = true
    currentHost.current.request(documentPath).then(value => catalogScreenDocumentSchema.parse(value)).then(
      value => { if (current) { setDoc(value); setFailure('') } }, cause => { if (current) setFailure(say(cause, 'document')) })
    return () => { current = false }
  }, [documentPath, attempt, say])
  const palette = doc?.palette
  useEffect(() => {
    let current = true
    Promise.all((palette?.documents ?? []).map(path => currentHost.current.request(path).then(value => catalogScreenDocumentSchema.parse(value)))).then(
      value => { if (current) setMore(value) }, cause => { if (current) setFailure(say(cause, 'read')) })
    return () => { current = false }
  }, [palette, attempt, say])
  useEffect(() => {
    const query = term.trim()
    const request = ++latest.current
    if (!palette?.results_path || !query) { setResults([]); setLoading(false); return }
    setLoading(true)
    setFailure('')
    const timer = setTimeout(() => {
      currentHost.current.request(`${palette.results_path!}&q=${encodeURIComponent(query)}`).then(value => {
        if (request === latest.current) { setResults((value as { results: Result[] }).results); setLoading(false) }
      }, cause => { if (request === latest.current) { setResults([]); setFailure(say(cause, 'read', palette.failure_label)); setLoading(false) } })
    }, 120)
    return () => clearTimeout(timer)
  }, [term, palette, attempt, say])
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
  const ink = doc && inkOf(doc.presentation, scheme === 'dark' ? 'dark' : 'light')
  const close = () => host.closed?.()
  async function open(entry: Entry) {
    try { await host.openRoute({ to: entry.to, presentation: 'page' }); close() } catch (cause) { setFailure(say(cause)) }
  }
  return <Modal visible transparent animationType="fade" presentationStyle="overFullScreen" accessibilityLabel={palette?.title} onRequestClose={close}>
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'flex-start', paddingTop: 72 }}>
      <Backdrop onPress={close} color={(ink ?? inkOf(dashboardPresentation, scheme === 'dark' ? 'dark' : 'light')).scrim} />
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
          {failure ? <View testID="dashboard-search-error" style={{ padding: 16 }}><ReadFailure message={failure} retry={retry} color={ink.accent} /></View> : null}
        </ScrollView>
      </View> : failure ? <ReadFailure message={failure} retry={retry} color="white" /> : null}
    </View>
  </Modal>
}
