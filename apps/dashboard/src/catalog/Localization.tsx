import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { Text, TextInput } from '../Typography'
import { ReadFailure } from '../ReadFailure'
import { Modal } from '../Dialog'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { useMessage, type CatalogInk } from './ink'
import { Backdrop } from '../Backdrop'
import { FieldScroll } from '../KeyboardSpace'
import { SelectField } from '../FormControls'

interface Language { locale: string; label: string | null; status: string; is_source: boolean | number }
type Values = Record<string, string | string[]>
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isLanguages = (value: unknown): value is { languages: Language[] } => isRecord(value) && Array.isArray(value.languages)
  && value.languages.every(item => isRecord(item) && typeof item.locale === 'string' && typeof item.status === 'string')
const isValues = (value: unknown): value is { values: Values; revision?: string } => isRecord(value) && isRecord(value.values)
const show = (value: string | string[] | undefined) => Array.isArray(value) ? value.join('\n') : value ?? ''

/** Translating one record: a button, and over the screen a sheet that holds a language and the record's text in it, saved through the one localization request. */
export function Localization({ doc, host, ink, route, saved, header }: { doc: CatalogScreenDocument; host: DashboardHost; ink: CatalogInk; route?: string; saved(): Promise<void>
  /** The pane's header draws the button that opens the translations. */
  header: boolean }) {
  const say = useMessage(undefined, host)
  const control = doc.localization
  const [path, query] = (route ?? '').split('?') as [string, string | undefined]
  const search = new URLSearchParams(query)
  const open = control !== undefined && search.get('editMode') === 'translations'
  const locale = open ? search.get('locale') ?? '' : ''
  const [languages, setLanguages] = useState<Language[]>()
  const [draft, setDraft] = useState<Values>({})
  const [baseline, setBaseline] = useState<Values>({})
  const [revision, setRevision] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [languageFailure, setLanguageFailure] = useState('')
  const [languagesAttempt, setLanguagesAttempt] = useState(0)
  const [valuesFailure, setValuesFailure] = useState('')
  const [failure, setFailure] = useState('')
  const latest = useRef(0)
  const labels = control?.labels
  const mode = useCallback((next: Record<string, string | undefined>, replace = false) => {
    const target = new URLSearchParams(query)
    target.delete('locale'); target.delete('editMode')
    for (const [key, value] of Object.entries(next)) if (value) target.set(key, value)
    return host.openRoute({ to: path + (target.size ? `?${target}` : ''), presentation: 'page', replace })
  }, [host, path, query])
  const request = useCallback((extra: Record<string, string>) => `${control!.endpoint!}&${new URLSearchParams({ resource_type: control!.page ? 'page' : control!.resource_type, resource_id: control!.resource_id, locale: extra.locale!,
    fields: JSON.stringify(control!.fields.map(({ key, kind }) => ({ key, kind }))) })}`, [control])
  useEffect(() => {
    if (!open || !control) return
    let current = true
    setLanguages(undefined); setLanguageFailure('')
    host.request(`/api/editor/organizations/${control.organization_id}/locales`).then(value => {
      if (!isLanguages(value)) throw new Error('Invalid translation languages')
      const sources = value.languages.filter(item => Boolean(item.is_source) && item.status === 'published')
      if (sources.length !== 1 || !sources[0]!.label || value.languages.some(item => !item.is_source && !item.label)) throw new Error('Invalid translation languages')
      if (current) setLanguages(value.languages)
    }).catch(cause => { if (current) setLanguageFailure(say(cause, 'read', labels?.failed_languages)) })
    return () => { current = false }
  }, [open, host, control, labels, languagesAttempt, say])
  const load = useCallback(async () => {
    const read = ++latest.current
    setLoaded(false); setValuesFailure('')
    if (!locale || !control || !languages) return
    if (!languages.some(item => !item.is_source && item.locale === locale)) { setValuesFailure(labels!.failed_load!); return }
    setLoading(true)
    try {
      const response = await host.request(request({ locale }))
      if (!isValues(response)) throw new Error('Invalid translation values')
      if (read !== latest.current) return
      const values = Object.fromEntries(control.fields.map(field => [field.key, field.kind === 'string-list' ? response.values[field.key] ?? [] : response.values[field.key] ?? '']))
      setDraft(values); setBaseline(values); setRevision(response.revision); setLoaded(true)
    } catch (cause) { if (read === latest.current) setValuesFailure(say(cause, 'read', labels?.failed_load)) } finally { if (read === latest.current) setLoading(false) }
  }, [locale, languages, control, host, request, labels, say])
  useEffect(() => { void load() }, [load])
  if (!control) return null
  const source = languages?.find(item => item.is_source)?.label ?? ''
  const options = languages?.filter(item => !item.is_source) ?? []
  const dirty = control.fields.some(field => show(draft[field.key]) !== show(baseline[field.key]))
  const close = () => { if (!saving) void mode({}, true).catch(cause => setFailure(say(cause))) }
  async function save() {
    setSaving(true); setFailure('')
    try {
      await host.request(control!.endpoint!, 'PUT', { resource_type: control!.page ? 'page' : control!.resource_type, resource_id: control!.resource_id, locale, revision,
        fields: control!.fields.map(({ key, kind }) => ({ key, kind })), values: draft }, undefined)
      host.changed?.()
      await mode({}, true)
      await saved()
    } catch (cause) { setFailure(say(cause)) } finally { setSaving(false) }
  }
  const button = (label: string, onPress: () => void, off = false, primary = false) => <Pressable key={label} accessibilityRole="button" disabled={off} onPress={onPress}
    style={{ padding: 12, borderRadius: 8, borderWidth: primary ? 0 : 1, borderColor: off ? ink.disabled_fill : ink.border, backgroundColor: primary ? off ? ink.disabled_fill : ink.text : undefined }}>
    <Text style={{ color: off ? ink.disabled : primary ? ink.background : ink.text }}>{label}</Text></Pressable>
  return <>
    {!control.row_trigger && !header && labels ? <View style={{ alignSelf: 'flex-start' }}>{button(labels.open!, () => void mode({ editMode: 'translations' }), !control.resource_id)}</View> : null}
    <Modal visible={Boolean(open && labels)} transparent animationType="fade" presentationStyle="overFullScreen" accessibilityLabel={labels?.title!.replace('{label}', control.resource_label)} onRequestClose={close}>{open && labels ? <>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <Backdrop onPress={close} color={ink.scrim} />
        <View accessibilityViewIsModal testID="translation-sheet" style={{ backgroundColor: ink.background, width: 720, maxWidth: '96%', maxHeight: '92%', borderRadius: 12, overflow: 'hidden' }}>
          <FieldScroll keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, gap: 16 }}>
            <Text accessibilityRole="header" style={{ color: ink.text, fontSize: 18, fontWeight: '600' }}>{labels.title!.replace('{label}', control.resource_label)}</Text>
            {source ? <Text style={{ color: ink.secondary }}>{labels.source!.replace('{language}', source)}</Text> : null}
            <Text style={{ color: ink.text }}>{labels.language}</Text>
            {languageFailure ? <ReadFailure message={languageFailure} retry={() => setLanguagesAttempt(count => count + 1)} color={ink.accent} label={labels.reload} /> : !languages ? <View style={{ flexDirection: 'row', gap: 8 }}><ActivityIndicator /><Text style={{ color: ink.secondary }}>{labels.loading_languages}</Text></View>
              : <SelectField label={labels.language!} value={locale} placeholder={labels.choose} disabled={saving || !options.length} ink={ink}
                choices={options.map(item => ({ value: item.locale, label: item.label! + (item.status === 'published' ? '' : labels.unpublished) }))}
                setValue={next => { void mode({ editMode: 'translations', locale: next }, true).catch(cause => setFailure(say(cause))) }} />}
            {languages && !options.length ? <Text style={{ color: ink.secondary }}>{labels.none}</Text> : null}
            {languages ? <Pressable accessibilityRole="link" disabled={saving} onPress={() => {
              void host.openRoute({ to: control.settings_path, presentation: 'page', replace: true }).catch(cause => setFailure(say(cause)))
            }}><Text style={{ color: ink.text, textDecorationLine: 'underline' }}>{labels.manage}</Text></Pressable> : null}
            {options.find(item => item.locale === locale)?.status === 'disabled' ? <Text style={{ color: ink.secondary }}>{labels.private}</Text> : null}
            {loading ? <View style={{ flexDirection: 'row', gap: 8 }}><ActivityIndicator /><Text style={{ color: ink.secondary }}>{labels.loading}</Text></View> : null}
            {loaded ? control.fields.map(field => <View key={field.key} style={{ gap: 6 }}>
              <Text style={{ color: ink.text, fontWeight: '600' }}>{field.label}</Text>
              <TextInput accessibilityLabel={field.label} testID={`localize-field-${field.key}`} editable={!saving} value={show(draft[field.key])} multiline={Boolean(field.multiline) || field.kind === 'string-list'}
                placeholder={field.kind === 'string-list' ? labels.list_hint : undefined} placeholderTextColor={ink.secondary}
                onChangeText={text => setDraft(current => ({ ...current, [field.key]: field.kind === 'string-list' ? text.split('\n') : text }))}
                style={{ color: ink.text, borderColor: ink.border, borderWidth: 1, borderRadius: 8, padding: 12, minHeight: field.multiline ? 96 : undefined }} />
              <Text style={{ color: ink.secondary }}>{labels.view_source!.replace('{language}', source)}: {Array.isArray(field.source) ? field.source.join('\n') : field.source?.trim() ? field.source : '—'}</Text>
            </View>) : null}
            {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
            {valuesFailure ? <ReadFailure message={valuesFailure} retry={() => void load()} color={ink.accent} label={labels.reload} /> : null}
            <View style={{ flexDirection: 'row', gap: 12, justifyContent: 'flex-end' }}>
              {button(labels.cancel!, close, saving)}
              {saving ? <ActivityIndicator /> : null}
              <Pressable testID="localize-save" accessibilityRole="button" disabled={!locale || loading || !loaded || !dirty || saving} onPress={() => void save()}
                style={{ padding: 12, borderRadius: 8, backgroundColor: !locale || loading || !loaded || !dirty || saving ? ink.disabled_fill : ink.text }}><Text style={{ color: !locale || loading || !loaded || !dirty || saving ? ink.disabled : ink.background }}>{labels.save}</Text></Pressable>
            </View>
          </FieldScroll>
        </View>
      </View>
    </> : null}</Modal>
  </>
}
