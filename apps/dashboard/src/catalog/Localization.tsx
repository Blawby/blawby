import React, { useCallback, useEffect, useEffectEvent, useMemo, useState } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { Text, TextInput } from '../Typography'
import { ReadFailure } from '../ReadFailure'
import { DocumentSheet } from '../DocumentSheet'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { refusedField, type DashboardHost } from '../host'
import { useMessage, type CatalogInk } from './ink'
import { SaveBar, TextStep } from '../SaveBar'
import { Button } from '../agreement/ui'
import { OutlineButton, SelectField } from '../FormControls'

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
  const [choices, setChoices] = useState<{ organization: string; languages: Language[] }>()
  const [translation, setTranslation] = useState<{ url: string; draft: Values; baseline: Values; revision?: string }>()
  const [saving, setSaving] = useState(false)
  const [languageFailure, setLanguageFailure] = useState('')
  const [languagesAttempt, setLanguagesAttempt] = useState(0)
  const [valuesFailure, setValuesFailure] = useState('')
  const [failure, setFailure] = useState('')
  // The text a save was refused for: the refusal is said until it has a value.
  const [missing, setMissing] = useState<string>()
  const [valuesAttempt, setValuesAttempt] = useState(0)
  const labels = control?.labels
  const mode = useCallback((next: Record<string, string | undefined>, replace = false) => {
    const target = new URLSearchParams(query)
    target.delete('locale'); target.delete('editMode')
    for (const [key, value] of Object.entries(next)) if (value) target.set(key, value)
    return host.openRoute({ to: path + (target.size ? `?${target}` : ''), presentation: 'page', replace })
  }, [host, path, query])
  // Changing the app language replaces the labels and host. The draft belongs to the requested record and translation language.
  const organization = open ? control?.organization_id : undefined
  const languages = choices?.organization === organization ? choices?.languages : undefined
  const request = useEffectEvent((url: string) => host.request(url))
  const languageError = useEffectEvent((cause: unknown) => say(cause, 'read', labels?.failed_languages))
  useEffect(() => {
    if (!organization) { setChoices(undefined); return }
    let current = true
    setLanguageFailure('')
    request(`/api/editor/organizations/${organization}/locales`).then(value => {
      if (!isLanguages(value)) throw new Error('Invalid translation languages')
      const sources = value.languages.filter(item => Boolean(item.is_source) && item.status === 'published')
      if (sources.length !== 1 || !sources[0]!.label || value.languages.some(item => !item.is_source && !item.label)) throw new Error('Invalid translation languages')
      if (current) setChoices({ organization, languages: value.languages })
    }).catch(cause => { if (current) setLanguageFailure(languageError(cause)) })
    return () => { current = false }
  }, [organization, languagesAttempt])
  const target = useMemo(() => locale && control ? `${control.endpoint!}&${new URLSearchParams({
    resource_type: control.page ? 'page' : control.resource_type, resource_id: control.resource_id, locale,
    fields: JSON.stringify(control.fields.map(({ key, kind }) => ({ key, kind }))),
  })}` : undefined, [control, locale])
  const readValues = useEffectEvent((url: string) => {
    let current = true
    request(url).then(response => {
      if (!isValues(response)) throw new Error('Invalid translation values')
      if (!current) return
      const values = Object.fromEntries(control!.fields.map(field => [field.key, field.kind === 'string-list' ? response.values[field.key] ?? [] : response.values[field.key] ?? '']))
      setTranslation({ url, draft: values, baseline: values, revision: response.revision })
    }).catch(cause => { if (current) setValuesFailure(say(cause, 'read', labels?.failed_load)) })
    return () => { current = false }
  })
  const allowed = languages?.some(item => !item.is_source && item.locale === locale)
  const loaded = target && translation?.url === target ? translation : undefined
  const loadedUrl = loaded?.url
  useEffect(() => { setFailure(''); setMissing(undefined) }, [target])
  useEffect(() => {
    setValuesFailure('')
    if (!target) { setTranslation(undefined); return }
    if (allowed && !loadedUrl) return readValues(target)
  }, [target, allowed, loadedUrl, valuesAttempt])
  if (!control) return null
  const source = languages?.find(item => item.is_source)?.label ?? ''
  const options = languages?.filter(item => !item.is_source) ?? []
  const draft = loaded?.draft ?? {}
  const dirty = loaded && control.fields.some(field => show(draft[field.key]) !== show(loaded.baseline[field.key]))
  const close = () => { if (!saving) void mode({}, true).catch(cause => setFailure(say(cause))) }
  async function save() {
    if (!loaded || !allowed) return
    setSaving(true); setFailure(''); setMissing(undefined)
    try {
      await host.request(control!.endpoint!, 'PUT', { resource_type: control!.page ? 'page' : control!.resource_type, resource_id: control!.resource_id, locale, revision: loaded.revision,
        fields: control!.fields.map(({ key, kind }) => ({ key, kind })), values: draft }, undefined)
      host.changed?.()
      await mode({}, true)
      await saved()
    } catch (cause) { setFailure(say(cause)); setMissing(refusedField(cause)) } finally { setSaving(false) }
  }
  const title = labels?.title!.replace('{label}', control.resource_label) ?? ''
  return <>
    {!control.row_trigger && !header && labels ? <View style={{ alignSelf: 'flex-start' }}><OutlineButton ink={ink} label={labels.open!} disabled={!control.resource_id} onPress={() => void mode({ editMode: 'translations' })} /></View> : null}
    <DocumentSheet visible={Boolean(open && labels)} sheet={labels && { id: 'translation-sheet', accessibility_label: title, close_label: labels.close!, compact_below: 768, max_width: 720, corner_radius: 20 }}
      ink={ink} busy={saving} dismiss={close} footer={() => <View style={{ paddingHorizontal: 24 }}>
        {failure && !(missing && show(draft[missing]).trim()) ? <Text accessibilityRole="alert" style={{ color: ink.accent, paddingVertical: 12 }}>{failure}</Text> : null}
        <SaveBar ink={ink} save={<Button ink={ink} primary testID="localize-save" label={labels!.save!} busy={saving} disabled={!allowed || !dirty || saving} onPress={() => void save()} />}>
          <TextStep ink={ink} label={labels!.cancel!} disabled={saving} onPress={close} />
        </SaveBar>
      </View>}>
      {() => {
        const words = labels!
        return <View style={{ width: '100%', paddingHorizontal: 24, paddingTop: 8, paddingBottom: 24, gap: 16 }}>
          {source ? <Text style={{ color: ink.secondary }}>{words.source!.replace('{language}', source)}</Text> : null}
          <Text style={{ color: ink.text }}>{words.language}</Text>
          {languageFailure ? <ReadFailure message={languageFailure} retry={() => setLanguagesAttempt(count => count + 1)} color={ink.accent} label={words.reload} /> : !languages ? <View style={{ flexDirection: 'row', gap: 8 }}><ActivityIndicator /><Text style={{ color: ink.secondary }}>{words.loading_languages}</Text></View>
            : <SelectField label={words.language!} value={locale} placeholder={words.choose} disabled={saving || !options.length} ink={ink}
              choices={options.map(item => ({ value: item.locale, label: item.label! + (item.status === 'published' ? '' : words.unpublished) }))}
              setValue={next => { void mode({ editMode: 'translations', locale: next }, true).catch(cause => setFailure(say(cause))) }} />}
          {languages && !options.length ? <Text style={{ color: ink.secondary }}>{words.none}</Text> : null}
          {languages ? <Pressable accessibilityRole="link" disabled={saving} onPress={() => {
            void host.openRoute({ to: control.settings_path, presentation: 'page', replace: true }).catch(cause => setFailure(say(cause)))
          }}><Text style={{ color: ink.text, textDecorationLine: 'underline' }}>{words.manage}</Text></Pressable> : null}
          {options.find(item => item.locale === locale)?.status === 'disabled' ? <Text style={{ color: ink.secondary }}>{words.private}</Text> : null}
          {target && allowed && !loaded && !valuesFailure ? <View style={{ flexDirection: 'row', gap: 8 }}><ActivityIndicator /><Text style={{ color: ink.secondary }}>{words.loading}</Text></View> : null}
          {loaded && allowed ? control.fields.map(field => <View key={field.key} style={{ gap: 6 }}>
            <Text style={{ color: ink.text, fontWeight: '600' }}>{field.label}</Text>
            <TextInput accessibilityLabel={field.label} testID={`localize-field-${field.key}`} editable={!saving} value={show(draft[field.key])} multiline={Boolean(field.multiline) || field.kind === 'string-list'}
              placeholder={field.kind === 'string-list' ? words.list_hint : undefined} placeholderTextColor={ink.secondary}
              onChangeText={text => setTranslation(current => current?.url === loaded.url
                ? { ...current, draft: { ...current.draft, [field.key]: field.kind === 'string-list' ? text.split('\n') : text } } : current)}
              style={{ color: ink.text, borderColor: ink.border, borderWidth: 1, borderRadius: 8, padding: 12, minHeight: field.multiline ? 96 : undefined }} />
            <Text style={{ color: ink.secondary }}>{words.view_source!.replace('{language}', source)}: {Array.isArray(field.source) ? field.source.join('\n') : field.source?.trim() ? field.source : '—'}</Text>
          </View>) : null}
          {valuesFailure || (target && allowed === false) ? <ReadFailure message={valuesFailure || words.failed_load!} retry={() => allowed ? setValuesAttempt(count => count + 1) : setLanguagesAttempt(count => count + 1)} color={ink.accent} label={words.reload} /> : null}
        </View>
      }}
    </DocumentSheet>
  </>
}
