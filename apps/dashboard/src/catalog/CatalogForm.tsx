import React, { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, Switch, Text, TextInput, View } from 'react-native'
import type { CatalogField, CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { message, type CatalogInk } from './ink'

function setPath(target: Record<string, unknown>, path: string, value: unknown) {
  const keys = path.split('.')
  const last = keys.pop()!
  let node = target
  for (const key of keys) node = (isRecord(node[key]) ? node[key] : node[key] = {}) as Record<string, unknown>
  node[last] = value
}
function getPath(source: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((node, key) => isRecord(node) ? node[key] : undefined, source)
}
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const httpsUrl = (text: string) => { try { return new URL(text).protocol === 'https:' } catch { return false } }

function Tags({ field, values, setValues, disabled, ink }: { field: CatalogField; values: string[]; setValues(next: string[]): void; disabled: boolean; ink: CatalogInk }) {
  const [text, setText] = useState('')
  function commit(raw: string) {
    const added = [...new Set(raw.split(',').map(part => part.trim()).filter(part => part && !values.includes(part)))]
    if (added.length) setValues([...values, ...added].slice(0, field.max_items))
    setText('')
  }
  return <View style={{ gap: 8 }}>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {values.map(value => <Pressable key={value} accessibilityRole="button" accessibilityLabel={value} disabled={disabled} onPress={() => setValues(values.filter(entry => entry !== value))}
        style={{ paddingVertical: 6, paddingHorizontal: 10, borderRadius: 16, backgroundColor: ink.card }}><Text style={{ color: ink.text }}>{value} ×</Text></Pressable>)}
    </View>
    <TextInput accessibilityLabel={field.label} placeholder={field.placeholder} editable={!disabled && (!field.max_items || values.length < field.max_items)} value={text}
      onChangeText={next => next.endsWith(',') ? commit(next) : setText(next)} onSubmitEditing={() => commit(text)} onBlur={() => commit(text)}
      style={{ color: ink.text, borderColor: ink.border, borderWidth: 1, borderRadius: 8, padding: 12 }} />
  </View>
}

/** An editable catalog record — a section or a product's field — saved as one change and read back before it is reported saved. */
export function CatalogForm({ doc, host, ink, saved, go }: { doc: CatalogScreenDocument; host: DashboardHost; ink: CatalogInk; saved(): Promise<void>; go(to: string, replace?: boolean): void }) {
  const commit = doc.commit?.kind === 'save_catalog_fields' || doc.commit?.kind === 'save_organization_settings' ? doc.commit : undefined
  const initial = (source: CatalogScreenDocument) => Object.fromEntries(source.fields.map(field => [field.key, field.value]))
  const initialLists = (source: CatalogScreenDocument) => Object.fromEntries(source.fields.flatMap(field => field.kind === 'tags' && field.values ? [[field.key, field.values.slice()]] : []))
  const [draft, setDraft] = useState<Record<string, string>>(() => initial(doc))
  const [lists, setLists] = useState<Record<string, string[]>>(() => initialLists(doc))
  const [baseline, setBaseline] = useState(doc)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [unfinishedRefresh, setUnfinishedRefresh] = useState('')
  const previous = useRef(doc)
  const dirtyRef = useRef(false)
  const dirty = baseline.fields.some(field => field.kind === 'tags' ? JSON.stringify(lists[field.key]) !== JSON.stringify(field.values) : draft[field.key] !== field.value)
  dirtyRef.current = dirty
  useEffect(() => {
    const before = previous.current
    previous.current = doc
    const next = doc.commit, old = before.commit
    // A refresh of the record being edited keeps the reader's unsaved words.
    if (before !== doc && next?.kind === 'save_catalog_fields' && old?.kind === 'save_catalog_fields' && next.record_id && next.record_id === old.record_id && next.path === old.path
      && doc.fields.map(field => field.key).join(':') === before.fields.map(field => field.key).join(':') && dirtyRef.current && !busy) return
    setBaseline(doc)
    setDraft(initial(doc))
    setLists(initialLists(doc))
  }, [doc])
  if (!commit) return null
  const shown = (field: CatalogField) => field.visible_when?.every(rule => rule.values.includes(draft[rule.field] ?? '')) ?? true
  const toggles = doc.fields.filter(field => field.kind === 'toggle' && shown(field))
  const fields = doc.fields.filter(field => field.kind !== 'toggle' && shown(field))
  const valid = doc.fields.filter(shown).every(field => {
    const text = draft[field.key] ?? ''
    if (field.kind === 'tags') {
      const values = lists[field.key] ?? []
      return field.disabled || (field.optional || values.length > 0) && (!field.max_items || values.length <= field.max_items) && (!field.max_length || values.every(value => value.length <= field.max_length!))
    }
    return field.disabled || (field.optional || Boolean(text.trim())) && (!field.max_length || text.length <= field.max_length) && (field.kind !== 'url' || !text.trim() || httpsUrl(text.trim()))
  })
  const reset = () => { setBaseline(doc); setDraft(initial(doc)); setLists(initialLists(doc)); setFailure('') }
  /** A saved name leaves the social cards to regenerate; they are run to their end, and a failure keeps the retry in view. */
  async function finishSocialCards(path: string, refreshId: string) {
    let next: unknown
    do {
      const batch = await host.request(path, 'POST', { refresh_id: refreshId })
      if (!isRecord(batch) || !isRecord(batch.refresh) || batch.refresh.id !== refreshId) throw new Error('The social card refresh could not be verified.')
      next = batch.refresh.status === 'pending' ? batch.next_cursor : null
    } while (next)
  }
  async function save() {
    if (!commit || !dirty || !valid || busy) return
    setBusy(true)
    setFailure('')
    try {
      const sent = baseline.fields.filter(field => !field.disabled && shown(field)).map(field => {
        if (field.kind === 'tags') {
          const entries = lists[field.key] ?? []
          return { key: field.key, section: field.section, value: !entries.length && field.empty_as_null ? null : entries }
        }
        const text = draft[field.key] ?? ''
        const cleaned = field.trim ? text.trim() : text
        const value = cleaned && field.kind === 'url' ? new URL(cleaned).toString() : cleaned
        return { key: field.key, section: field.section, value: field.kind === 'toggle' ? value === 'true' : !value && field.empty_as_null ? null : value }
      })
      if (commit.kind === 'save_organization_settings') {
        const body: Record<string, unknown> = structuredClone(commit.base ?? {})
        for (const field of sent) setPath(body, field.key, field.value)
        const response = await host.request(commit.path, commit.method, body)
        const settings = isRecord(response) && response.success === true && isRecord(response.settings) ? response.settings : undefined
        if (!settings) throw new Error('The server did not confirm the change.')
        if (!sent.every(field => {
          const actual = getPath(settings, field.key)
          return Array.isArray(field.value) ? JSON.stringify(actual) === JSON.stringify(field.value) : (actual ?? '') === (field.value ?? '')
        })) throw new Error('The saved changes could not be verified.')
        const refresh = settings.social_card_refresh
        if (commit.social_cards && isRecord(refresh) && refresh.status !== 'complete' && typeof refresh.id === 'string') {
          setUnfinishedRefresh(refresh.id)
          await finishSocialCards(commit.social_cards.path, refresh.id)
          setUnfinishedRefresh('')
        }
        await saved()
        if (commit.return_to) go(commit.return_to, true)
        else if (doc.close_on_save) host.closed?.()
        return
      }
      const body: Record<string, unknown> = { ...commit.body }
      const details = Object.fromEntries(sent.filter(field => field.section === 'details').map(field => [field.key, field.value]))
      if (Object.keys(details).length) body.details = details
      for (const field of sent) if (!field.section) body[field.key] = field.value
      const response = await host.request(commit.path, commit.method, body)
      if (!isRecord(response) || response.success !== true) throw new Error('The server did not confirm the change.')
      const record = response[commit.resource]
      if (!isRecord(record) || typeof record.id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(record.id) || (commit.record_id && record.id !== commit.record_id)) throw new Error('The saved record could not be verified.')
      const target = commit.readback_row
      const rows = target ? record[target.collection] : undefined
      const found = target ? Array.isArray(rows) && rows.find(row => isRecord(row) && row[target.key] === target.id) : record
      if (!isRecord(found) || !sent.every(field => {
        const values = field.section ? found[field.section] : found
        if (!isRecord(values)) return false
        const actual = values[field.key] ?? null
        return Array.isArray(field.value) ? Array.isArray(actual) && JSON.stringify(actual) === JSON.stringify(field.value) : actual === field.value
      })) throw new Error('The saved changes could not be verified.')
      await saved()
      const to = commit.return_path_template?.replace('{record_id}', record.id)
      if (to) go(to, true)
      else if (doc.close_on_save) host.closed?.()
    } catch (cause) { setFailure(message(cause)) } finally { setBusy(false) }
  }
  const input = { color: ink.text, borderColor: ink.border, borderWidth: 1, borderRadius: 8, padding: 12 }
  return <View style={{ gap: doc.presentation.gap }}>
    {toggles.map(field => <View key={field.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: ink.border }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: ink.text, fontWeight: '500' }}>{field.label}</Text>
        {field.hint ? <Text style={{ color: ink.secondary }}>{field.hint}</Text> : null}
      </View>
      <Switch accessibilityLabel={field.label} disabled={busy || field.disabled} value={draft[field.key] === 'true'} onValueChange={on => setDraft(current => ({ ...current, [field.key]: String(on) }))} />
    </View>)}
    {fields.map(field => <View key={field.key} style={{ gap: 6 }}>
      <Text style={{ color: ink.text, fontWeight: '500' }}>{field.label}{field.optional ? '' : ' *'}</Text>
      {field.hint ? <Text style={{ color: ink.secondary }}>{field.hint}</Text> : null}
      {field.max_length && field.remaining_label ? <Text style={{ color: ink.secondary, fontWeight: '600' }}>{field.max_length - (draft[field.key]?.length ?? 0)}/{field.max_length} {field.remaining_label}</Text> : null}
      {field.kind === 'tags' ? <Tags field={field} values={lists[field.key] ?? []} setValues={next => setLists(current => ({ ...current, [field.key]: next }))} disabled={busy || Boolean(field.disabled)} ink={ink} />
        : field.kind === 'select' || field.kind === 'radio' ? <View accessibilityRole="radiogroup" accessibilityLabel={field.label} style={{ gap: 8 }}>
          {field.choices?.map(choice => <Pressable key={choice.value} accessibilityRole="radio" accessibilityLabel={choice.label} aria-checked={draft[field.key] === choice.value}
            disabled={busy || field.disabled} onPress={() => setDraft(current => ({ ...current, [field.key]: choice.value }))}
            style={{ padding: 14, borderRadius: 12, borderWidth: 1, borderColor: draft[field.key] === choice.value ? ink.text : ink.border }}>
            <Text style={{ color: ink.text }}>{choice.label}</Text></Pressable>)}
        </View>
          : <TextInput accessibilityLabel={field.label} editable={!busy && !field.disabled} multiline={field.kind === 'textarea'} maxLength={field.max_length} placeholder={field.placeholder}
            inputMode={field.kind === 'url' ? 'url' : 'text'} autoCapitalize={field.kind === 'url' ? 'none' : undefined} value={draft[field.key] ?? ''}
            onChangeText={next => setDraft(current => ({ ...current, [field.key]: next }))} style={input} />}
    </View>)}
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
    {unfinishedRefresh && commit.kind === 'save_organization_settings' && commit.social_cards ? <View style={{ gap: 8 }}>
      <Text style={{ color: ink.secondary }}>{busy ? commit.social_cards.updating_label : commit.social_cards.label_failed}</Text>
      <Pressable accessibilityRole="button" disabled={busy} onPress={() => { setBusy(true); setFailure(''); finishSocialCards(commit.social_cards!.path, unfinishedRefresh).then(() => { setUnfinishedRefresh(''); return saved() }).catch(cause => setFailure(message(cause))).finally(() => setBusy(false)) }}
        style={{ alignSelf: 'flex-start', padding: 12, borderRadius: 8, borderWidth: 1, borderColor: ink.border }}><Text style={{ color: ink.text }}>{commit.social_cards.retry_label}</Text></Pressable>
    </View> : null}
    {doc.save_label ? <View style={{ flexDirection: 'row', gap: 12 }}>
      {doc.cancel_label ? <Pressable accessibilityRole="button" disabled={busy} onPress={() => { reset(); host.closed?.() }} style={{ padding: 12 }}><Text style={{ color: ink.text }}>{doc.cancel_label}</Text></Pressable> : null}
      <Pressable testID="catalog-save" accessibilityRole="button" aria-disabled={!dirty || !valid || busy} disabled={!dirty || !valid || busy} onPress={() => void save()}
        style={{ padding: 12, borderRadius: 8, backgroundColor: ink.text, opacity: dirty && valid ? 1 : 0.4 }}>
        {busy ? <ActivityIndicator /> : <Text style={{ color: ink.background }}>{doc.save_label}</Text>}</Pressable>
    </View> : null}
  </View>
}
