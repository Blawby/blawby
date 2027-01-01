import { parsePostInput, PostValidationError, providerCaption } from '../../../../shared/posts'
import React, { Suspense, lazy, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import * as z from 'zod/mini'
import { newRequestId } from '../requestId'
import { resolveDashboardRoute } from '../../../../shared/dashboard-route'
import { AccessibilityInfo, ActivityIndicator, findNodeHandle, Image, Platform, Pressable, View } from 'react-native'
import { Text, TextInput } from '../Typography'
import { catalogStepsSchema, type CatalogField, type CatalogRow, type CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { applyClears, catalogExitIsEmpty, catalogListField, catalogRequestBody, getPath, setPath } from '../../../../shared/catalog-form-request'
import { errorFromTelemetry, responseStatus } from '../../../../shared/error-telemetry'
import { approvalRoute, receiveRouteDraft, refusal, refusedField, type DashboardHost, type EditorControls, type FormCommit, type PickedPhoto } from '../host'
import { paletteContrast, type SitePalette } from '../../../../shared/site-palette'
import { getOptimalForeground } from '../../../../utils/color-utils'
import { localDateTimeToInstant, localNow } from '../../../../utils/timezone'
import { responseRefusal, useMessage, Said, type CatalogInk } from './ink'
import { Picture } from '../Picture'
import { FieldScroll } from '../KeyboardSpace'
import { slugifyTitle } from '../../../../shared/slug'
import { youTubeVideoId } from '../../../../shared/youtube-video'
import { isSiteLink, isInternalRoute } from '../../../../shared/site-link'
import { WebsitePreview } from '../WebsitePreview'
import { OptionsControl } from './Options'
import type { DocumentChange } from '../../../../shared/dashboard-document-change'
import { TextLeafEditor, textCount } from './TextLeafEditor'
import { enteredFigureAmount, HeroValueEditor } from './HeroValueEditor'
import { formatMinorAmount, localizeMajorAmount, minorAmount, minorAmountToMajor } from '../../../../shared/prices'
import { currencyFractionDigits, isCurrencyCode } from '../../../../shared/currencies'
import { useAt, useBreakpoints } from '../shell/breakpoints'
import { ChoiceCards } from './ChoiceCards'
import { GroupedFields } from './GroupedFields'
import RichText from './RichText'
import TokenText from './TokenText'
import { ColorField } from '../ColorField'
import { NavigationControl, navigationValid, navigationValue } from './Navigation'
import { PhotosControl } from './Photos'
import { LibraryButton } from './MediaLibrary'
import { EditorBoundary } from './EditorBoundary'
import { pinFrame } from './pinShared'
import { PinControl } from './Pin'
import { PlaceControl } from './Place'
import { WebsiteAddress } from './WebsiteAddress'
import { RecordsControl, recordsValid, recordsValue } from './Records'
import { DateTimeField, dateKind, dateTimeValid } from '../DateTimeField'
import { Plus, Search, X } from '../Glyphs'
import { Check } from '../ScreenGlyphs'
import { Chip, ChipRow } from '../Chips'
import { SaveBar, SurfaceBack, SurfaceInset, TextStep } from '../SaveBar'
import { DocumentSheet } from '../DocumentSheet'
import { SheetFooter } from './SheetFooter'
import { SetupStepHeading, SetupStepProgress } from './SetupStepShell'
import { BoxedTextField, FieldError, FieldFocus, FieldLabel, IconButton, NumberStepper, OutlineButton, SectionHeading, type Problem, SelectField, TextField, ToggleRow, fieldFrame, focusRing, problemProps, spacePresses } from '../FormControls'
import { Button } from '../agreement/ui'
import { Avatar, RowButton } from './Rows'
import type { Confirm } from './Actions'
import { CloseLabel, useImage, useLink } from './link'
import { isEmailAddress } from '../../../../shared/email-address'
import { articleBlocksRequest, articleOf, blockProblem, parseArticleBlocks, reconcileBlocks, withTrailingText, type ArticleBlock, type ArticleBlockProblem } from '../../../../shared/article-blocks'

const ArticleCanvas = lazy(() => import('./ArticleCanvas'))
const PhoneControl = lazy(() => import('./Phone'))

const sectionDraftSchema = z.object({ before: z.string(), after: z.string(), revision: z.string() })

function suggestedEnd(field: CatalogField, values: Record<string, string>): string | undefined {
  const rule = field.suggested_end
  const choice = field.per_choice
  if (!rule || !field.date_from || !choice) return
  const date = values[field.date_from] ?? '', time = values[rule.start_time_field] ?? ''
  const zone = choice.values[values[choice.field] ?? '']?.timezone
  if (!zone || !dateTimeValid('date', date) || !dateTimeValid('time', time)) return
  try {
    const start = localDateTimeToInstant(date, time, zone)
    const end = localNow(zone, new Date(start.getTime() + rule.duration_minutes * 60_000))
    // A repeated hour has no unambiguous end to enter in a datetime field.
    localDateTimeToInstant(end.date, end.time, zone)
    return `${end.date}T${end.time}`
  } catch (cause) {
    if (cause instanceof RangeError) return undefined
    throw cause
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const httpsUrl = (text: string) => { try { return new URL(text).protocol === 'https:' } catch { return false } }

/**
 * Free words, Vue's `UInputTags` at `lg`: the chosen words sit inside the field as small chips, each with its own remove mark, and the text box
 * fills the rest of the line. A comma, Return or leaving the field adds what was typed; the field rings while it is being typed in.
 */
function Tags({ field, values, setValues, disabled, ink }: { field: CatalogField; values: string[]; setValues(next: string[]): void; disabled: boolean; ink: CatalogInk }) {
  const [text, setText] = useState('')
  const [focused, setFocused] = useState(false)
  function commit(raw: string) {
    const added = [...new Set(raw.split(',').map(part => part.trim()).filter(part => part && !values.includes(part)))]
    if (added.length) setValues([...values, ...added].slice(0, field.max_items))
    setText('')
  }
  const full = Boolean(field.max_items && values.length >= field.max_items)
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 12, paddingVertical: 8,
    ...fieldFrame(ink), ...focused && focusRing(ink) }}>
    {values.map(value => <View key={value} style={{ flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4,
      borderWidth: 1, borderColor: ink.border, backgroundColor: ink.muted }}>
      <Text style={{ color: disabled ? ink.disabled : ink.text, fontSize: 12, lineHeight: 16, fontWeight: '500' as const }}>{value}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={value} disabled={disabled} hitSlop={15}
        onPress={() => setValues(values.filter(entry => entry !== value))} style={({ hovered }: { hovered?: boolean }) => ({ borderRadius: 2, backgroundColor: hovered ? ink.border : undefined })}>
        <X size={14} color={disabled ? ink.disabled : ink.secondary} /></Pressable>
    </View>)}
    <TextInput accessibilityLabel={field.label} placeholder={field.placeholder} placeholderTextColor={ink.secondary} editable={!disabled && !full} value={text}
      onChangeText={next => next.endsWith(',') ? commit(next) : setText(next)} onSubmitEditing={() => commit(text)} onFocus={() => setFocused(true)} onBlur={() => { setFocused(false); commit(text) }}
      style={{ flexGrow: 1, flexBasis: 80, minWidth: 80, color: ink.text, fontSize: 16, lineHeight: 20, paddingVertical: 3, ...Platform.OS === 'web' && { outlineColor: 'transparent' } }} />
  </View>
}

/** A tags field that names its choices is picked from them: a searchable list in its groups, each choice with its picture and a round add or chosen mark. */
export function ChoicePicker({ field, values, setValues, disabled, ink }: { field: CatalogField; values: string[]; setValues(next: string[]): void; disabled: boolean; ink: CatalogInk }) {
  const [query, setQuery] = useState('')
  const [only, setOnly] = useState(field.initial_group ?? '')
  useEffect(() => setOnly(field.initial_group ?? ''), [field.key, field.initial_group])
  const [searching, setSearching] = useState(false)
  if (field.choice_style === 'chips') {
    const choices = field.choices ?? []
    return <View role="group" accessibilityLabel={field.label} style={{ gap: 12 }}>
      {field.hint ? <Text style={{ color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{field.hint}</Text> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {choices.map(choice => {
          const on = values.includes(choice.value)
          return <Pressable key={choice.value} role="checkbox" accessibilityLabel={choice.label} aria-checked={on} disabled={disabled || choice.disabled}
            onPress={() => setValues(choices.filter(item => item.value === choice.value ? !on : values.includes(item.value)).map(item => item.value))}
            style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, borderRadius: 999,
              borderWidth: on ? 2 : 1, borderColor: on ? ink.text : ink.border, backgroundColor: on ? ink.muted : undefined }}>
            {on ? <Check size={14} color={ink.text} /> : null}
            <Text style={{ color: disabled ? ink.disabled : ink.text, fontSize: 16 }}>{choice.label}</Text>
          </Pressable>
        })}
      </View>
    </View>
  }
  const needle = query.trim().toLocaleLowerCase()
  // A search looks through every group; the pills narrow the list only while nothing is searched for, as Vue's did.
  const every = [...new Set((field.choices ?? []).map(choice => choice.group ?? '').filter(Boolean))]
  const pills = field.all_label && every.length > 1 ? [{ value: '', label: field.all_label }, ...every.map(group => ({ value: group, label: group }))] : []
  const shown = (field.choices ?? []).filter(choice => needle ? choice.label.toLocaleLowerCase().includes(needle) : !only || choice.group === only)
  const groups = [...new Set(shown.map(choice => choice.group ?? ''))]
  // A list long enough to search names what is searched for; a short one is read at a glance.
  return <View>
    {field.placeholder ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingHorizontal: 16, borderColor: ink.border, borderWidth: 1, borderRadius: 999, marginBottom: 16, ...searching && focusRing(ink) }}>
      <Search size={20} color={ink.secondary} />
      <TextInput accessibilityLabel={field.placeholder} placeholder={field.placeholder} placeholderTextColor={ink.secondary} value={query} onChangeText={setQuery}
        onFocus={() => setSearching(true)} onBlur={() => setSearching(false)} style={[{ flex: 1, minWidth: 0, color: ink.text, fontSize: 16, paddingVertical: 12 }, Platform.OS === 'web' && { outlineStyle: 'solid', outlineWidth: 0 }]} />
    </View> : null}
    {pills.length && !needle ? <ChipRow role="radiogroup" aria-label={field.label} style={{ marginBottom: 8 }}>
      {pills.map(pill => <Chip key={pill.value} role="radio" aria-checked={only === pill.value} label={pill.label} selected={only === pill.value} ink={ink} onPress={() => setOnly(pill.value)} />)}
    </ChipRow> : null}
    {field.select_every && !needle ? (() => {
      const every = (field.choices ?? []).map(choice => choice.value), all = every.every(value => values.includes(value))
      return <View style={{ alignItems: 'flex-start' }}><TextStep ink={ink} disabled={disabled} label={all ? field.select_every.none : field.select_every.all} onPress={() => setValues(all ? [] : every)} /></View>
    })() : null}
    {!shown.length && field.empty_label ? <Text testID="choice-picker-empty" style={{ color: ink.secondary, fontSize: 16, lineHeight: 24, textAlign: 'center', paddingVertical: 32 }}>{field.empty_label}</Text> : null}
    {groups.map(group => <View key={group}>
      {group ? <Text accessibilityRole="header" aria-level={3} style={{ color: ink.secondary, fontSize: 14, fontWeight: '600', paddingTop: 16 }}>{group}</Text> : null}
      {shown.filter(choice => (choice.group ?? '') === group).map(choice => {
        const on = values.includes(choice.value)
        const person = field.choice_style === 'person'
        return <Pressable key={choice.value} role="checkbox" accessibilityLabel={choice.label} aria-checked={on} disabled={disabled}
          onPress={() => setValues(on ? values.filter(value => value !== choice.value) : [...values, choice.value])}
          style={{ flexDirection: 'row', alignItems: 'center', gap: person ? 12 : 20, paddingVertical: person ? 10 : 20, ...person && { borderBottomWidth: 1, borderColor: ink.border } }}>
          {choice.icon ? <Picture name={choice.icon} size={28} color={disabled ? ink.disabled : ink.text} /> : null}
          {person ? <Avatar image={choice.image} label={choice.label} size={36} ink={ink} /> : choice.image ? <Image source={{ uri: choice.image }} accessibilityIgnoresInvertColors style={{ width: 64, height: 48, borderRadius: 6 }} /> : null}
          {/* A person is one line of name and one of address, shortened in the middle rather than broken inside a word. */}
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text numberOfLines={person ? 1 : undefined} style={{ color: disabled ? ink.disabled : ink.text, fontSize: 16 }}>{choice.label}</Text>
            {choice.description ? <Text numberOfLines={person ? 1 : undefined} ellipsizeMode={person ? 'middle' : undefined} style={{ color: disabled ? ink.disabled : ink.secondary, fontSize: 14 }}>{choice.description}</Text> : null}
          </View>
          {/* Several can be chosen, so each is the checkbox the other multi-select lists draw: an 18 px box, filled with a check when chosen. */}
          <View style={{ width: 18, height: 18, borderRadius: 4, alignItems: 'center', justifyContent: 'center', borderWidth: on ? 0 : 1, borderColor: disabled ? ink.disabled : ink.field_border,
            backgroundColor: on ? disabled ? ink.disabled : ink.text : ink.background }}>
            {on ? <Check size={14} color={ink.background} /> : null}</View>
        </Pressable>
      })}
    </View>)}
  </View>
}


/** A photo or PDF chosen on the device: it is posted when chosen, and the field holds the asset id the upload answers with. */
function UploadControl({ field, value, setValue, host, disabled, ink }: { field: CatalogField; value: string; setValue(next: string): void; host: DashboardHost; disabled: boolean; ink: CatalogInk }) {
  const say = useMessage()
  const upload = field.upload!
  const [shown, setShown] = useState<{ url: string | null; name: string | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const preview = shown ? shown.url : value === field.value ? field.display_url ?? null : null
  const name = shown ? shown.name : value === field.value ? upload.file_name ?? null : null
  async function choose() {
    setBusy(true); setFailure('')
    try {
      const response = await host.upload!(upload.path, upload.field, upload, upload.accept) as { asset_id: string; thumbnail_url?: string; url?: string; file_name?: string } | undefined
      if (response === undefined) return
      setValue(response.asset_id)
      setShown({ url: response.thumbnail_url ?? response.url ?? null, name: response.file_name ?? null })
    } catch (cause) { setFailure(say(cause)) } finally { setBusy(false) }
  }
  const button = (label: string, onPress: () => void) => <OutlineButton label={label} onPress={onPress} disabled={disabled || busy} ink={ink} />
  if (upload.accept === 'image' && upload.tile) return <PhotosControl field={{ ...field, max_items: 1, display_urls: preview && value ? { [value]: preview } : {} }} values={value ? [value] : []} setValues={next => setValue(next[0] ?? '')} host={host} disabled={disabled} ink={ink} />
  return <View style={{ gap: 8 }}>
    {preview && upload.accept === 'image' ? <Image accessibilityLabel={field.label} source={{ uri: preview }} style={{ width: 96, height: 96, borderRadius: 8 }} /> : null}
    {value && upload.accept === 'pdf' ? <Text style={{ color: ink.text }}>{name ?? field.label}</Text> : null}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
      {host.upload ? button(value ? upload.replace_label : upload.choose_label, () => { void choose() }) : null}
      <LibraryButton host={host} uploadPath={upload.path} accept={upload.accept} disabled={disabled || busy} ink={ink} pick={choice => { setValue(choice.asset_id); setShown({ url: choice.url, name: null }) }} />
      {value && field.optional ? button(upload.remove_label, () => { setValue(''); setShown({ url: null, name: null }) }) : null}
      {busy ? <ActivityIndicator color={ink.text} /> : null}
    </View>
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
  </View>
}

const HEX = /^#[0-9a-f]{6}$/i

/** A control made of several parts carries its field's problem on the group that holds them, as Vue's `UFormField` does on a fieldset. */
const COMPOSITE = new Set<CatalogField['kind']>(['navigation', 'palette', 'records', 'options', 'upload', 'pin', 'place', 'photos', 'tags', 'article_blocks'])
const grouped = (field: CatalogField, problem: Problem | undefined, control: React.ReactNode) =>
  COMPOSITE.has(field.kind) ? <View role="group" accessibilityLabel={field.label} {...problemProps(problem)} style={{ flexGrow: pinFrame(field).fills ? 1 : 0 }}>{control}</View> : control
const initialValue = (field: CatalogField) => field.article_blocks ? JSON.stringify(withTrailingText(parseArticleBlocks(field.value))) : field.figure?.money ? localizeMajorAmount(field.value, field.figure.money.locale) : field.value
const articleBlocks = (field: CatalogField, values: Record<string, string>) => parseArticleBlocks(values[field.key] ?? initialValue(field))
/** Whether a field's value in the form is another than its saved one. An article's is told by what would be sent. */
const changedFrom = (field: CatalogField, value: string) => field.article_blocks
  ? JSON.stringify(articleBlocksRequest(parseArticleBlocks(value))) !== JSON.stringify(articleBlocksRequest(parseArticleBlocks(initialValue(field)))) : value !== initialValue(field)
// The pair each role is judged by: text against the ground, the action color as a control boundary, and the labels on action and accent fills.
const ROLE_PAIRS: Record<string, string[]> = {
  text: ['text on ground', 'text on surface'], muted: ['secondary text on ground', 'secondary text on surface'],
  action: ['action on ground', 'button label on action'], accent: ['button label on accent'],
}
const fill = (template: string, values: Record<string, string>) => template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '')

/** A site's starter palettes, colour controls, and live light and dark previews. */
function PaletteControl({ field, value, setValue, disabled, ink, reset }: { field: CatalogField; value: string; setValue(next: string): void; disabled: boolean; ink: CatalogInk; reset?: () => void }) {
  const control = field.palette!
  const palette = JSON.parse(value) as Record<string, Record<string, string>>
  const complete = control.modes.every(mode => control.roles.every(entry => HEX.test(palette[mode]?.[entry.role] ?? '')))
  const checks = complete ? paletteContrast(palette as unknown as SitePalette) : []
  const set = (mode: string, role: string, color: string) => setValue(JSON.stringify({ ...palette, [mode]: { ...palette[mode], [role]: color } }))
  return <View style={{ gap: 24 }}>
    <View style={{ gap: 8 }}>
      <Text style={{ color: ink.text, fontWeight: '600' }}>{control.labels.starters}</Text>
      <Text style={{ color: ink.secondary }}>{control.labels.starters_hint}</Text>
      <View testID="starter-palettes" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
        {control.starters.map(starter => <Pressable key={starter.id} accessibilityRole="button" accessibilityLabel={fill(control.labels.use_starter, { role: starter.label })} disabled={disabled}
          onPress={() => setValue(JSON.stringify(starter.palette))} style={{ padding: 8, borderRadius: 8, borderWidth: 1, borderColor: ink.border, gap: 6, width: 120 }}>
          <View style={{ flexDirection: 'row', height: 40, borderRadius: 6, overflow: 'hidden' }}>
            {control.modes.map(mode => <View key={mode} style={{ flex: 1, flexDirection: 'row', backgroundColor: starter.palette[mode]?.ground }}>
              <View style={{ flex: 1, margin: 6, borderRadius: 3, backgroundColor: starter.palette[mode]?.action }} />
              <View style={{ width: 8, marginVertical: 6, marginRight: 6, borderRadius: 3, backgroundColor: starter.palette[mode]?.accent }} /></View>)}
          </View>
          <Text style={{ color: ink.text }}>{starter.label}</Text></Pressable>)}
      </View>
    </View>
    <View testID="palette-table" style={{ gap: 12 }}>
      <Text style={{ color: ink.text, fontWeight: '600' }}>{control.labels.colors}</Text>
      {control.roles.map(entry => <View key={entry.role} style={{ gap: 8, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: ink.border }}>
        <Text style={{ color: ink.text, fontWeight: '500' }}>{entry.label}</Text>
        <Text style={{ color: ink.secondary }}>{entry.rule}</Text>
        {control.modes.map(mode => {
          const modeLabel = control.mode_labels[mode]!
          const color = palette[mode]?.[entry.role] ?? ''
          const choices = [...new Set(control.starters.map(starter => starter.palette[mode]![entry.role]!))]
          const relevant = checks.filter(check => check.mode === mode && (ROLE_PAIRS[entry.role] ?? []).includes(check.pair))
          const worst = relevant.length ? relevant.reduce((low, check) => check.ratio / check.minimum < low.ratio / low.minimum ? check : low) : undefined
          return <View key={mode} style={{ gap: 4 }}>
            <Text style={{ color: ink.secondary }}>{modeLabel}</Text>
            <ColorField label={fill(control.labels.color, { role: entry.label, mode: modeLabel })} value={color}
              setValue={next => set(mode, entry.role, next)} choices={choices} disabled={disabled} ink={ink} />
            {worst ? <Text style={{ color: worst.ratio >= worst.minimum ? ink.secondary : ink.accent }}>{worst.ratio}:1{worst.ratio < worst.minimum ? ' ' + fill(control.labels.below, { minimum: String(worst.minimum) }) : ''}</Text> : null}
          </View>
        })}
      </View>)}
      <Text style={{ color: ink.secondary }}>{control.labels.note}</Text>
    </View>
    {complete ? <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600' }}>{control.preview.label}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
        {control.modes.map(mode => {
          const colors = (palette as unknown as SitePalette)[mode as keyof SitePalette]
          return <View key={mode} testID={`palette-preview-${mode}`} style={{ flexGrow: 1, flexBasis: 216, gap: 10, padding: 16, borderRadius: 12, backgroundColor: colors.ground }}>
            <Text style={{ color: colors.muted, fontSize: 13 }}>{control.mode_labels[mode]}</Text>
            <View style={{ gap: 8, padding: 12, borderRadius: 8, borderLeftWidth: 3, borderColor: colors.accent, backgroundColor: colors.surface }}>
              <Text style={{ color: colors.text, fontSize: 22, fontWeight: '600' }}>{control.preview.heading}</Text>
              {control.preview.detail ? <Text style={{ color: colors.text }}>{control.preview.detail}</Text> : null}
              <Text style={{ alignSelf: 'flex-start', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6, overflow: 'hidden', color: getOptimalForeground(colors.action), backgroundColor: colors.action }}>{control.preview.action}</Text>
            </View>
          </View>
        })}
      </View>
    </View> : null}
    {reset && control.reset ? <Pressable accessibilityRole="button" disabled={disabled} onPress={reset} style={{ alignSelf: 'flex-start', padding: 12, borderRadius: 8, borderWidth: 1, borderColor: ink.border }}>
      <Text style={{ color: ink.text }}>{control.reset.label}</Text></Pressable> : null}
  </View>
}

/** A yes-or-no answer as Vue's house rules: its label beside a round × and ✓, the chosen one filled; pressing it again leaves the answer unset. */
function PairControl({ field, value, disabled, problem, choose, ink }: { field: CatalogField; value: string; disabled: boolean; problem: Problem | undefined; choose(value: string): void; ink: CatalogInk }) {
  const none = field.pair!.none
  return <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 24 }}>
    <View style={{ flex: 1, gap: 2 }}>
      <Text style={{ color: ink.text, fontSize: 16, lineHeight: 24 }}>{field.label}</Text>
      {field.hint ? <Text style={{ color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{field.hint}</Text> : null}
    </View>
    <View accessibilityRole="radiogroup" accessibilityLabel={field.label} {...problemProps(problem)} style={{ flexDirection: 'row', gap: 12 }}>
      {(field.choices ?? []).filter(choice => choice.value !== none).map(choice => { const on = value === choice.value
        return <Pressable key={choice.value} accessibilityRole="radio" accessibilityLabel={choice.label} aria-checked={on} disabled={disabled} onPress={() => choose(on ? none : choice.value)}
          {...spacePresses(() => choose(on ? none : choice.value), disabled)}
          style={{ width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: disabled ? ink.disabled_fill : on ? ink.text : problem ? ink.accent : ink.border, backgroundColor: on ? disabled ? ink.disabled_fill : ink.text : 'transparent' }}>
          {choice.icon ? <Picture name={choice.icon} size={20} color={disabled ? ink.disabled : on ? ink.background : ink.text} /> : null}</Pressable> })}
    </View>
  </View>
}

/**
 * Choices sorted under headings, as a booking's open times under each day: each heading's choices are pills that wrap, and with nothing to choose the
 * field says so with its `empty_label`.
 */
function ChoiceGroups({ field, value, disabled, problem, choose, ink }: { field: CatalogField; value: string; disabled: boolean; problem: Problem | undefined; choose(value: string): void; ink: CatalogInk }) {
  const choices = field.choices ?? []
  if (!choices.length) return <Text style={{ color: ink.secondary, fontSize: 16, lineHeight: 24 }}>{field.empty_label}</Text>
  const groups = [...new Set(choices.map(choice => choice.group ?? ''))]
  return <View accessibilityRole="radiogroup" accessibilityLabel={field.label} {...problemProps(problem)} style={{ gap: 20 }}>
    {groups.map(group => <View key={group} role="group" aria-label={group || field.label} style={{ gap: 10 }}>
      {group ? <Text style={{ color: ink.text, fontSize: 16, lineHeight: 24, fontWeight: '600' as const }}>{group}</Text> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {choices.filter(choice => (choice.group ?? '') === group).map(choice => { const on = value === choice.value
          return <Pressable key={choice.value} accessibilityRole="radio" accessibilityLabel={group ? `${choice.label}, ${group}` : choice.label} aria-checked={on} disabled={disabled} onPress={() => choose(choice.value)}
            {...spacePresses(() => choose(choice.value), disabled)}
            style={{ height: 40, paddingHorizontal: 16, borderRadius: 999, justifyContent: 'center', borderWidth: 1, borderColor: on ? ink.text : problem ? ink.accent : ink.border, backgroundColor: on ? ink.text : undefined }}>
            <Text style={{ color: on ? ink.background : ink.text, fontSize: 14, lineHeight: 20, fontWeight: '500' as const }}>{choice.label}</Text></Pressable> })}
      </View>
    </View>)}
  </View>
}

/** The text with its variables, and Airbnb's "Add details" over it: the details under their headings, those chosen put in the text on Done. It opens from the button under the text or, on a writing canvas, from the form's footer. */
function TokenField({ insertions, chrome, open, setOpen, ...editor }: Omit<React.ComponentProps<typeof TokenText>, 'variables' | 'insert'> & {
  insertions: NonNullable<CatalogField['insertions']>; chrome: CatalogInk; open: boolean; setOpen(open: boolean): void }) {
  const [insert, setInsert] = useState<React.ComponentProps<typeof TokenText>['insert']>()
  const variables = insertions.groups.flatMap(group => group.choices)
  // In the order they were chosen, which is the order they are written in.
  const [chosen, setChosen] = useState<typeof variables>([])
  const { value, maxLength, editable } = editor
  const room = maxLength === undefined ? Infinity : maxLength - value.length - chosen.reduce((length, variable) => length + variable.value.length + 1, 0)
  const close = () => { setOpen(false); setChosen([]) }
  return <View style={{ gap: 12 }}>
    <TokenText {...editor} variables={variables} insert={insert} />
    {editor.canvas ? null : <OutlineButton ink={chrome} icon={Plus} label={insertions.add_label} disabled={!editable} onPress={() => setOpen(true)} />}
    <DocumentSheet visible={open} sheet={{ id: 'token-choices', accessibility_label: insertions.add_label, close_label: insertions.close_label, compact_below: 768, max_width: 560, corner_radius: 20 }}
      ink={chrome} busy={false} dismiss={close} footer={() => <View style={{ paddingHorizontal: 24 }}>
        <SaveBar ink={chrome} save={<Button ink={chrome} primary label={insertions.done_label} onPress={() => {
          if (chosen.length) setInsert(current => ({ variables: chosen, number: (current?.number ?? 0) + 1 }))
          close()
        }} />}><TextStep ink={chrome} label={insertions.cancel_label} onPress={close} /></SaveBar>
      </View>}>
      {() => <View style={{ width: '100%', paddingHorizontal: 24, paddingTop: 8, paddingBottom: 24, gap: 32 }}>
        <Text style={{ color: chrome.secondary, fontSize: 16, lineHeight: 24 }}>{insertions.help}</Text>
        {insertions.groups.map((group, index) => <View key={group.label} role="group" aria-label={group.label} style={{ gap: 16, ...index ? { borderTopWidth: 1, borderColor: chrome.border, paddingTop: 32 } : {} }}>
          <Text accessibilityRole="header" aria-level={3} style={{ color: chrome.text, fontSize: 18, lineHeight: 24, fontWeight: '600' as const }}>{group.label}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{group.choices.map(variable => {
            const on = chosen.some(entry => entry.value === variable.value)
            return <Chip key={variable.value} tinted accessibilityRole="button" aria-pressed={on} selected={on} label={variable.label} note={variable.note} ink={chrome} disabled={!on && variable.value.length > room}
              onPress={() => setChosen(on ? chosen.filter(entry => entry.value !== variable.value) : [...chosen, variable])} />
          })}</View>
        </View>)}
      </View>}
    </DocumentSheet>
  </View>
}

/** The longest pause the platforms still read as one double tap. */
const DOUBLE_TAP_MS = 300

function formCommit(doc: CatalogScreenDocument) {
  const commit = doc.commit
  return commit?.kind === 'save_catalog_fields' || commit?.kind === 'save_notification_preferences' || commit?.kind === 'save_organization_settings' || commit?.kind === 'submit_request' || commit?.kind === 'start_checkout' ? commit : undefined
}

/** An editable catalog record, saved as one change and read back before it is reported saved. */
export function CatalogForm({ route, doc, host, ink, saved, savedBefore, go, announce, confirm, retitle, unsaved, runSave, reveal, toTop, footerAction, render }: { route?: string; toTop(): void; footerAction?(row: CatalogRow): void; reveal(target: React.ComponentRef<typeof View>): void; doc: CatalogScreenDocument; host: DashboardHost; ink: CatalogInk; saved(change?: DocumentChange): Promise<void>; savedBefore(to: string | undefined, change?: DocumentChange): Promise<(() => void) | undefined>; go(to: string, replace?: boolean, resume?: () => void): void; announce(response: unknown, next: () => void): boolean; confirm: Confirm; retitle?(title: string | undefined): void; unsaved?(unsaved: boolean): void; runSave(run: () => Promise<boolean>): Promise<boolean>; render(fields?: React.ReactNode, footer?: React.ReactNode): React.ReactNode }) {
  const say = useMessage()
  const at = useAt()
  const link = useLink()
  const commit = formCommit(doc)
  const insertion = commit?.kind === 'submit_request' ? commit.section_insert : undefined
  const needsSectionDraft = Boolean(insertion)
  const [sectionDraft, setSectionDraft] = useState<{ route: string | undefined; value: string }>()
  useEffect(() => {
    setSectionDraft(undefined)
    if (needsSectionDraft) return receiveRouteDraft(route, value => setSectionDraft({ route, value }))
  }, [route, needsSectionDraft])
  const photoParts = commit?.kind === 'submit_request' ? commit.photo_parts : undefined
  const photoPath = commit?.kind === 'submit_request' && photoParts ? commit.path : undefined
  const initial = (source: CatalogScreenDocument) => Object.fromEntries([...source.fields, ...source.steps?.flatMap(entry => entry.controls ?? []) ?? []].map(field => [field.key, initialValue(field)]))
  // An end set on another day than the form's date keeps that day: it is pinned until its day is set to the form's date again.
  const pinned = useRef(new Set<string>())
  const manualEnds = useRef(new Set<string>())
  const resetDateFields = (source: CatalogScreenDocument) => {
    const value = (key: string) => source.fields.find(field => field.key === key)?.value ?? ''
    pinned.current = new Set(source.fields.filter(field => field.date_from && field.value && !field.value.startsWith(`${value(field.date_from)}T`)).map(field => field.key))
    manualEnds.current = new Set(source.fields.filter(field => field.suggested_end && field.value).map(field => field.key))
  }
  const initialLists = (source: CatalogScreenDocument) => Object.fromEntries(source.fields.flatMap(field => (field.kind === 'tags' || field.kind === 'photos') && field.values ? [[field.key, field.values.slice()]] : []))
  const [draft, setDraft] = useState<Record<string, string>>(() => initial(doc))
  // One request identity for the form, so a save repeated after a lost response is the same operation.
  const [requestId] = useState(newRequestId)
  const [lists, setLists] = useState<Record<string, string[]>>(() => initialLists(doc))
  const [sheetDraft, setSheetDraft] = useState<{ row: string; draft: typeof draft; lists: typeof lists } | null>(null)
  const cancelFieldSheet = () => {
    if (!sheetDraft) return
    setDraft(sheetDraft.draft)
    setLists(sheetDraft.lists)
    setSheetDraft(null)
  }
  const [steps, setSteps] = useState(doc.steps)
  const [stepId, setStepId] = useState(doc.active_step ?? doc.steps?.[0]?.id)
  // The steps the reader came through: Back returns to them, so a step the server skipped is skipped again.
  const [visited, setVisited] = useState<string[]>([])
  // Beside its review, the first step is written where the review reads it, and the form is on its last step throughout.
  const { md, lg } = useBreakpoints()
  const beside = lg && doc.steps_beside && steps ? steps[0] : undefined
  const back = useContext(SurfaceBack)
  const closeLabel = useContext(CloseLabel)
  const inset = useContext(SurfaceInset)
  const stepIndex = beside ? steps!.length - 1 : Math.max(0, steps?.findIndex(entry => entry.id === stepId) ?? 0)
  const step = doc.setup_step ?? steps?.[stepIndex]
  const image = useImage()
  const [introduced, setIntroduced] = useState<string[]>([])
  const introduction = step?.introduction && !introduced.includes(step.id) ? step.introduction : undefined
  const finishing = step?.finish?.when.every(rule => rule.values.includes(draft[rule.field] ?? '')) ?? false
  const stepBackLabel = step?.back_label
  // A second tap on a footer button lands on whatever the next step puts in its place, so a step's footer waits out a double tap before it can be pressed.
  // A setup step is a document of its own, which can open under the second tap of the step before, so its form opens waiting.
  const stage = introduction ? `${step!.id}:introduction` : step?.id
  const [settled, setSettled] = useState(doc.setup_step ? undefined : stage)
  useEffect(() => {
    if (settled === stage) return
    const wait = setTimeout(() => setSettled(stage), DOUBLE_TAP_MS)
    return () => clearTimeout(wait)
  }, [stage, settled])
  const settling = settled !== stage
  // Each step starts at its top, not where the step before was left.
  useEffect(() => { if (stage) toTop() }, [stage])
  const lastStep = !steps || stepIndex === steps.length - 1 || finishing
  // The page is named for what is on screen: a stage's introduction before the step it introduces.
  const title = beside?.title ?? introduction?.title ?? step?.title
  useEffect(() => { retitle?.(title) }, [retitle, title])
  const [fileNames, setFileNames] = useState<Record<string, string>>({})
  const formFields = [...doc.fields, ...steps?.flatMap(entry => entry.controls ?? []) ?? []]
  const touched = useRef(new Set<string>())
  const [focused, setFocused] = useState<string>()
  const keepDraft = <T,>(source: Record<string, T>, values: Record<string, T>, focus?: string) => {
    const next = { ...source }
    for (const key of touched.current) if (key in values) next[key] = values[key]!
    if (focus && focus in values) next[focus] = values[focus]!
    return next
  }
  const [busy, setBusy] = useState(false)
  // A photo on its way up is part of what is saved: everything that ends the form waits for it, and the writing goes on.
  const [uploads, setUploads] = useState(0)
  async function during(run: () => Promise<void>) {
    setUploads(count => count + 1)
    try { await run() } finally { setUploads(count => count - 1) }
  }
  const unready = busy || uploads > 0
  const idle = useRef<(() => void)[]>([])
  const [, redraw] = useState(0)
  /** Resolves once the form is drawn as it now stands, with nothing being saved or uploaded. */
  const settledForm = () => new Promise<void>(resolve => { idle.current.push(resolve); redraw(count => count + 1) })
  useEffect(() => { if (!unready) for (const resolve of idle.current.splice(0)) resolve() })
  const [failure, setFailure] = useState('')
  // The searches whose address fields the reader has opened.
  const [opened, setOpened] = useState<string[]>([])
  const [addingChoice, setAddingChoice] = useState<string>()
  const [choiceName, setChoiceName] = useState('')
  const [addedChoices, setAddedChoices] = useState<Record<string, { value: string; label: string }[]>>({})
  const [photoDraft, setPhotoDraft] = useState<{ path: string; photos: PickedPhoto[] } | null>(null)
  const pendingPhotos = photoDraft && photoDraft.path === photoPath ? photoDraft.photos : []
  const activePhotoPath = useRef(photoPath)
  activePhotoPath.current = photoPath
  /** A refusal that says where each thing it lacks is put right, with the values it refused: shown until one of them changes. */
  const [remediable, setRemedies] = useState<{ message: string; links: { label: string; to: string }[]; sent: string } | null>(null)
  /** The lines of a refusal the reader may override, with the values it refused: it stands, and may be overridden, only while none of them has changed. */
  const [overridable, setOverride] = useState<{ lines: string[]; sent: string } | null>(null)
  // The refusal appears under the form's last field: it is brought into view and read, and its override is the next control.
  const refusalView = useRef<React.ComponentRef<typeof View>>(null)
  // Rich text fields kept as their Markdown source, and those whose editor failed to start, by key.
  const [source, setSource] = useState<Set<string>>(new Set())
  const [broken, setBroken] = useState<Record<string, true>>({})
  const [addingTo, setAddingTo] = useState<string>()
  function editorFailed(key: string, cause: unknown) {
    void host.reportError(cause, 'Rich text editor')
    setBroken(current => ({ ...current, [key]: true }))
  }
  // What the server said of a field it refused, with the values it refused, shown until the reader changes any of them: another stay holding these nights
  // stops being true of the form once its home or either date changes.
  const [refused, setRefused] = useState<Record<string, { message: string; sent: string }>>({})
  // The field the server refused last is brought into view: the reader pressed a button that may be far below it.
  const fieldViews = useRef(new Map<string, React.ComponentRef<typeof View>>())
  const refusedLast = useRef<string>(undefined)
  useEffect(() => { const view = refusedLast.current && fieldViews.current.get(refusedLast.current); if (view) reveal(view) }, [refused, reveal])
  // Fields the reader changed or tried to submit keep their validation feedback.
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const [refusedBlock, setRefusedBlock] = useState<{ key: string; sent: string; message: string }>()
  const check = (...keys: string[]) => setChecked(current => keys.every(key => current.has(key)) ? current : new Set([...current, ...keys]))
  const formId = useId()
  const [unfinishedRefresh, setUnfinishedRefresh] = useState('')
  const dirty = Object.keys(fileNames).length > 0 || pendingPhotos.length > 0 || doc.fields.some(field => touched.current.has(field.key) && (field.kind === 'tags' || field.kind === 'photos'
    ? JSON.stringify(lists[field.key] ?? []) !== JSON.stringify(field.values ?? [])
    : changedFrom(field, field.slug_preview ? slugifyTitle(draft[field.key] ?? '') : draft[field.key]!)))
  useEffect(() => { unsaved?.(dirty) }, [unsaved, dirty])
  const synced = useRef({ doc, focused })
  // Someone else changed what is being written here: it is saved over theirs only when the writer says so. A change to anything else on the record is no conflict.
  const [conflict, setConflict] = useState(false)
  const startedFrom = useRef(new Map<string, CatalogField['value']>())
  useLayoutEffect(() => {
    const previous = synced.current
    synced.current = { doc, focused }
    // A field is held against the value its writer started from; one not being written keeps up with the record.
    for (const field of doc.fields) if (!touched.current.has(field.key) && (field.article_blocks || field.key !== focused || !startedFrom.current.has(field.key))) startedFrom.current.set(field.key, field.value)
    if (previous.doc !== doc) setConflict(Boolean(doc.save_status) && doc.fields.some(field => touched.current.has(field.key) && field.value !== startedFrom.current.get(field.key)))
    if (!doc.fields.length || previous.doc === doc && (!previous.focused || previous.focused === focused)) return
    setDraft(current => ({ ...keepDraft(initial(doc), current, focused),
      ...Object.fromEntries(doc.fields.filter(field => field.article_blocks && !touched.current.has(field.key) && current[field.key] !== undefined)
        .map(field => [field.key, JSON.stringify(reconcileBlocks(parseArticleBlocks(current[field.key]!), parseArticleBlocks(field.value)))])) }))
    setLists(current => keepDraft(initialLists(doc), current, focused))
  }, [doc, focused])
  useEffect(() => { if (!touched.current.size) resetDateFields(doc) }, [doc])
  const choiceAllowed = (choice: NonNullable<CatalogField['choices']>[number] | undefined, values = draft, choices = lists) => {
    const rule = choice?.visible_when
    return !rule || (choices[rule.field] ?? [values[rule.field] ?? '']).some(value => rule.values.includes(value))
  }
  const selectedList = (field: CatalogField, values = draft, choices = lists) =>
    (choices[field.key] ?? []).filter(value => choiceAllowed(field.choices?.find(choice => choice.value === value), values, choices))
  // A rule on a list of choices holds while any of its chosen values is one the rule names.
  // A line of a joined box also shows while it is filled, as an address's third line, or a neighbourhood a search found: what is saved is what is on screen.
  const shown = (field: CatalogField, values = draft, choices = lists) => Boolean(field.joined && values[field.key]?.trim()) || (field.visible_when?.every(rule => 'min_count' in rule ? (choices[rule.field] ?? []).length >= rule.min_count
    : 'filled' in rule ? Boolean(values[rule.field]?.trim())
      : [rule, ...rule.or ? [rule.or] : []].some(either => (choices[either.field] ?? [values[either.field] ?? '']).some(value => either.values.includes(value)))) ?? true)
  // An address's fields wait for its search: they open on a result, on entering it manually, or where one already holds something. They are
  // still the form's fields while they wait, so a required one keeps the form from being sent.
  const addressOpen = (search: CatalogField) => opened.includes(search.key) || formFields.some(field => field.joined && search.place!.fields!.includes(field.key) && Boolean(draft[field.key]?.trim()))
  const waits = (field: CatalogField) => formFields.some(search => search.place?.fields?.includes(field.key) && !addressOpen(search))
  // A form in steps shows only the fields of the step the reader is on.
  // A joined line stays while it is being typed in, even emptied: it goes once the reader leaves it.
  const here = (field: CatalogField) => (shown(field) || field.joined && focused === field.key) && (!step || step.fields.includes(field.key))
  const toggles = step?.controls ? [] : formFields.filter(field => field.kind === 'toggle' && !field.inline_toggle && here(field))
  // A field that follows another field's choice: its label, note and today for the value chosen there.
  const following = (field: CatalogField) => field.per_choice?.values[draft[field.per_choice.field] ?? '']
  const fields = formFields.filter(field => (field.kind !== 'toggle' || step?.controls || field.inline_toggle) && here(field))
    .map(field => { const label = following(field)?.label; return label ? { ...field, label } : field })
  // Checkout needs a chosen plan and a host that can bill; until then the button stays off.
  const checkoutReady = commit?.kind !== 'start_checkout' || Boolean(draft.plan && host.billing)
  // What another field's value asks of this one: a size its unit, a floor no higher than its building.
  const unmet = (field: CatalogField, values = draft) => {
    const own = (values[field.key] ?? '').trim()
    const other = (key: string) => (values[key] ?? '').trim()
    if (field.required_with && !own && other(field.required_with.field)) return field.required_with.label
    if (field.at_most && own && other(field.at_most.field) && Number(own) > Number(other(field.at_most.field))) return field.at_most.label
    return undefined
  }
  // An amount the field refuses between its bounds, with what to enter instead.
  const refusedAmount = (field: CatalogField, text = draft[field.key] ?? '') => {
    const amount = field.excluded_ranges || field.amount_step ? minorAmount(text.trim(), field.minor_digits ?? 2) : null
    if (amount === null) return undefined
    return field.amount_step && amount % field.amount_step.minor ? field.amount_step : field.excluded_ranges?.find(range => amount >= range.from && amount <= range.to)
  }
  const fieldValid = (field: CatalogField, draftValues = draft, listValues = lists) => {
    if (!field.disabled && unmet(field, draftValues)) return false
    const text = field.slug_preview ? slugifyTitle(draftValues[field.key] ?? '') : draftValues[field.key] ?? ''
    if (field.accepted_value !== undefined) return field.disabled || text === field.accepted_value
    if (field.kind === 'tags' || field.kind === 'photos') {
      const values = selectedList(field, draftValues, listValues)
      return field.disabled || (field.optional || values.length >= (field.min_items ?? 1)) && (!field.max_items || values.length <= field.max_items) && (!field.max_length || values.every(value => value.length <= field.max_length!))
    }
    if (field.kind === 'palette') { try { const value = JSON.parse(text) as Record<string, Record<string, string>>; return field.palette!.modes.every(mode => field.palette!.roles.every(entry => HEX.test(value[mode]?.[entry.role] ?? ''))) } catch { return false } }
    if (field.kind === 'options') return text !== 'invalid'
    if (field.kind === 'article_blocks') return true
    if (field.kind === 'records') return recordsValid(field, text)
    if (field.kind === 'navigation') return navigationValid(text)
    if (field.figure?.money) {
      const amount = enteredFigureAmount(field, text)
      return field.disabled || !text.trim() && Boolean(field.optional) || amount !== null && (field.kind !== 'number' ||
        (field.min === undefined || amount >= field.min || field.zero_allowed && amount === 0) && (field.max === undefined || amount <= field.max))
    }
    if (field.kind === 'number') return field.disabled || !text.trim() && Boolean(field.optional) || Number.isFinite(Number(text)) && Boolean(text.trim()) && (!field.whole_number || (field.signed ? /^[+-]?\d+$/ : /^\d+$/).test(text.trim())) && (field.min === undefined || Number(text) >= field.min || field.zero_allowed && Number(text) === 0) && (field.max === undefined || Number(text) <= field.max) && !field.excluded_numbers?.values.includes(Number(text))
    if (field.kind === 'date' || field.kind === 'time' || field.kind === 'datetime') return Boolean(field.disabled) || !text && Boolean(field.optional) || dateTimeValid(field.kind, text)
    if (field.kind === 'money') {
      const amount = minorAmount(text.trim(), field.minor_digits ?? 2, field.signed, field.min === 0)
      return Boolean(field.disabled) || !text.trim() && Boolean(field.optional) || amount !== null
        && (field.min === undefined || amount >= field.min) && (field.max === undefined || amount <= field.max) && !refusedAmount(field, text)
    }
    return field.disabled || (field.optional || Boolean(text.trim())) && (!field.max_length || text.length <= field.max_length) && (field.kind !== 'url' || !text.trim() || (field.video_url ? Boolean(youTubeVideoId(text.trim())) : field.allow_internal_path ? isSiteLink(text.trim()) : httpsUrl(text.trim()))) && (field.kind !== 'email' || !text.trim() || isEmailAddress(text.trim()))
  }
  const hasContent = (keys: string[] | undefined) => !keys || keys.some(key => Boolean(draft[key]?.trim() || lists[key]?.length))
  const valid = hasContent(doc.require_one_of) && checkoutReady && !Object.keys(broken).length && formFields.filter(here).every(field => fieldValid(field))
  const current = (field: CatalogField) => field.kind === 'tags' || field.kind === 'photos' ? JSON.stringify(selectedList(field)) : field.slug_preview ? slugifyTitle(draft[field.key] ?? '') : draft[field.key] ?? ''
  const submission = () => JSON.stringify(doc.fields.filter(field => shown(field)).map(field => [field.key, current(field)]))
  const remedies = remediable?.sent === submission() ? remediable : null
  const override = commit && overridable && overridable.sent === submission() ? overridable : null
  useEffect(() => {
    const view = refusalView.current
    if (!override || !view) return
    reveal(view)
    if (Platform.OS === 'web') (view as unknown as HTMLElement).focus({ preventScroll: true })
    else { const node = findNodeHandle(view); if (node) AccessibilityInfo.setAccessibilityFocus(node) }
  }, [override])
  // A command or a guide can submit its displayed values. An editor saves a change.
  const sends = commit?.kind === 'submit_request' && (doc.allow_unchanged ?? (commit.method === 'POST' || Boolean(step) || !formFields.length))
    || commit?.kind === 'start_checkout'
  const requireValid = !sends || doc.require_valid_save || step?.controls || commit?.kind === 'submit_request' && commit.method === 'POST'
  // A failed submission can be retried when the server already persisted the edit.
  const canSubmit = sends || dirty || Boolean(failure)
  // Without a step to send, Next only turns to the step after it.
  const turning = Boolean(step && !lastStep && commit?.kind === 'submit_request' && !commit.step_key)
  const saveDisabled = Boolean(doc.save_blocked) || Boolean(Object.keys(broken).length) || Boolean(requireValid && !valid) || !canSubmit && !turning
  const saveLabel = (finishing ? step?.finish?.label : step && !lastStep ? step.next_label : undefined) ?? doc.save_label
  const publish = doc.publish
  function countField(field: CatalogField) {
    const body = draft[field.key] ?? ''
    const limits = field.selected_limits
    const providerLimits = limits ? (limits.choices ?? lists[limits.field] ?? []).flatMap(key => limits.values[key] ?? []) : []
    if (!limits?.call_to_action || !providerLimits.length) return { length: body.length, limit: field.max_length ?? Infinity }
    const label = draft[limits.call_to_action.label]?.trim() ?? ''
    const url = draft[limits.call_to_action.url]?.trim() ?? ''
    try {
      const post = parsePostInput({ body, call_to_action: { label, url } }, 'create')
      const length = providerCaption(post.body ?? null, post.call_to_action ?? null).length
      return { length, limit: Math.min(...providerLimits) }
    } catch (error) {
      if (!(error instanceof PostValidationError)) throw error
      return { length: body.length, limit: Math.min(...providerLimits), invalid: true }
    }
  }
  const canPublish = hasContent(publish?.any_content) && valid && !busy && (!publish?.required_field || Boolean(draft[publish.required_field])) &&
    (!publish?.targets || Boolean(lists[publish.targets.field]?.length)) &&
    formFields.every(field => { const count = countField(field); return !count.invalid && count.length <= count.limit })
  const headerSave = doc.save_in_header ? host.formCommit : undefined
  const footerSaveLabel = headerSave ? undefined : saveLabel
  // The number of each variable editor's last change, drawn back with the value it set, so the editor tells its own text from a value set elsewhere.
  // It is state set with the draft, so a render never pairs a value with the number of a later change.
  const [echoes, setEchoes] = useState<Record<string, number>>({})
  const submit = useRef(() => {})
  submit.current = () => { void save() }
  const publishNow = useRef(() => {})
  publishNow.current = () => { void save(false, false, true) }
  // An editor's bar opens a screen about what is written: a new record is made first.
  const [writing, setWriting] = useState<EditorControls>()
  const openFromBar = useRef<NonNullable<FormCommit['editor']>['open']>(() => {})
  openFromBar.current = to => {
    if (!to.includes('{id}')) go(to)
    else if (canSubmit) void save(false, false, false, to)
    else check(titleField)
  }
  const titleField = doc.fields.find(field => field.article_blocks)?.article_blocks?.title_field ?? ''
  const writtenTitle = doc.editor_bar ? draft[titleField] ?? '' : ''
  useEffect(() => {
    if (!commit || !headerSave || !saveLabel) return
    headerSave({ label: saveLabel, disabled: saveDisabled, busy: unready, run: () => submit.current(),
      ...doc.editor_bar && writing && { editor: { ...writing, title: writtenTitle, open: to => openFromBar.current(to) } },
      ...publish && { publish: { label: publish.label, disabled: !canPublish, run: () => publishNow.current() } } })
    return () => headerSave(undefined)
  }, [headerSave, Boolean(commit), saveLabel, saveDisabled, unready, publish?.label, canPublish, Boolean(doc.editor_bar), writing, writtenTitle])
  // What is written here is saved, or given up, before the reader is taken from it.
  const settle = useRef<(to: string | undefined) => Promise<boolean>>(async () => true)
  const resave = useRef<typeof save>(save)
  resave.current = save
  settle.current = async to => {
    const status = doc.save_status, own = doc.editor_bar?.path
    if (!dirty || !status) return true
    const [path, query] = (to ?? '').split('?')
    if (own && (path === own || path!.startsWith(`${own}/`))) {
      // The browser goes on drawing this writing beside or under its own screens; the apps draw it again from the saved record.
      return Platform.OS === 'web' && path === own && !new URLSearchParams(query).get('editMode') || save(false, false, false, false)
    }
    const kept = await confirm({ title: status.leave_title, description: status.leave_detail, confirmLabel: status.leave_save ?? doc.save_label!, cancelLabel: status.discard, closeLabel })
    if (kept === undefined) return false
    if (kept) return resave.current(false, false, false, false)
    // A pushed visit can leave this editor mounted underneath it.
    reset()
    return true
  }
  const holds = Boolean(doc.save_status) && (dirty || uploads > 0)
  const { holdWriting } = host
  useLayoutEffect(() => {
    if (!holds) return
    holdWriting?.(async to => { await settledForm(); return settle.current(to) })
    return () => holdWriting?.(undefined)
  }, [holds, holdWriting])
  const changedElsewhere = useRef(false)
  const exit = commit?.kind === 'submit_request' ? commit.exit : undefined
  const exitLabel = exit && (catalogExitIsEmpty(exit.empty, { ...draft, ...lists }) ? exit.empty?.label ?? exit.label : exit.label)
  const leave = useRef(() => {})
  leave.current = () => { void save(true) }
  useEffect(() => {
    if (!exitLabel) return
    host.formExit?.({ label: exitLabel, disabled: busy || settling, run: () => leave.current() })
    return () => host.formExit?.(undefined)
  }, [host.formExit, exitLabel, busy, settling])
  if (!commit) return render()
  /** Show invalid saved input immediately and validate new input after interaction. */
  const fieldMessage = (field: CatalogField) => {
    // A set of options says what is wrong inside itself.
    if (field.kind === 'options') return undefined
    // The editor that could not start says why.
    if (field.key in broken) return field.rich_text?.labels.unavailable ?? field.article_blocks?.rich_text.unavailable ?? field.insertions?.unavailable
    const refusal = refused[field.key]
    if (refusal && refusal.sent === submission()) return refusal.message
    if (fieldValid(field)) return undefined
    const rule = unmet(field)
    if (rule) return rule
    const empty = field.kind === 'tags' || field.kind === 'photos' ? !selectedList(field).length : !(draft[field.key] ?? '').trim()
    if (!checked.has(field.key) && (empty || field.accepted_value !== undefined || doc.creates_record || step?.controls)) return undefined
    // The server finishes every catalog document with these words, and refuses to send one that lacks them.
    if (field.excluded_numbers?.values.includes(Number(draft[field.key]))) return field.excluded_numbers.label
    const amount = refusedAmount(field)
    if (amount) return amount.label
    return empty && !field.optional ? doc.required_label : field.invalid_label
  }
  const problemOf = (field: CatalogField): Problem | undefined => { const words = fieldMessage(field); return words ? { id: `${formId}-${field.key}-error`, message: words } : undefined }
  const reset = () => {
    const { doc } = synced.current
    touched.current.clear()
    startedFrom.current = new Map(doc.fields.map(field => [field.key, field.value]))
    setConflict(false)
    setSheetDraft(null)
    setFocused(undefined)
    setFileNames({})
    setDraft(initial(doc))
    resetDateFields(doc)
    setLists(initialLists(doc))
    setPhotoDraft(null)
    setFailure('')
    setRefused({})
    setChecked(new Set())
  }
  // A full-page editor has no sheet to close. Cancel follows its declared Back address.
  // A sheet normally closes over its index, unless it was opened from another sheet.
  const cancel = () => {
    reset()
    if (doc.back_to && (resolveDashboardRoute(doc.back_to)?.index === false || route && resolveDashboardRoute(route)?.index === true)) {
      void host.dismiss(doc.back_to).catch((cause: unknown) => setFailure(say(cause)))
    } else host.closed?.()
  }
  async function pickPhotos() {
    if (!photoPath || !photoParts || !host.photos || busy) return
    const remaining = photoParts.max_files - pendingPhotos.length
    if (remaining <= 0) return
    setBusy(true)
    setFailure('')
    try {
      const picked = await host.photos.pick(photoParts, remaining)
      if (activePhotoPath.current !== photoPath) return
      if (picked.photos.length) setPhotoDraft({ path: photoPath, photos: [...pendingPhotos, ...picked.photos.slice(0, remaining)] })
      setFailure([...picked.refused, ...picked.photos.length > remaining ? [photoParts.limit_label] : []].join(' '))
    } catch (cause) {
      if (activePhotoPath.current === photoPath) setFailure(say(cause))
    } finally { setBusy(false) }
  }
  /**
   * A saved name leaves the social cards to regenerate; they are run to their end. Resolves false when one failed, which keeps the retry in view.
   * One still pending with no cursor is being drawn by the server's own run of the same refresh, which finishes it.
   */
  async function finishSocialCards(path: string, refreshId: string): Promise<boolean> {
    for (;;) {
      const batch = await host.request(path, 'POST', { refresh_id: refreshId }) as { refresh: { status: string }; next_cursor?: unknown }
      if (batch.refresh.status !== 'pending' || !batch.next_cursor) return batch.refresh.status !== 'failed'
    }
  }
  async function resetPalette() {
    const control = doc.fields.find(field => field.kind === 'palette')?.palette?.reset
    if (!control || busy) return
    setBusy(true); setFailure('')
    try {
      await host.request(control.path, 'PATCH', { palette: null })
      await saved()
    } catch (cause) { setFailure(say(cause)) } finally { setBusy(false) }
  }
  /** Resolves true when the change was saved; a failure is said on the form and resolves false. */
  async function save(leaving = false, overriding = false, publishing = false, opens?: string | false, again = false): Promise<boolean> {
    if (!commit || Object.keys(broken).length || (!publishing && !canSubmit && !turning) || unready || publishing && !canPublish) return false
    if (conflict) {
      const status = doc.save_status!
      const mine = await confirm({ title: status.conflict, description: status.conflict_detail, confirmLabel: status.keep, cancelLabel: status.load })
      if (mine === undefined) return false
      for (const field of synced.current.doc.fields) startedFrom.current.set(field.key, field.value)
      setConflict(false)
      if (!mine) { reset(); return false }
      await settledForm()
      return resave.current(leaving, overriding, publishing, opens)
    }
    changedElsewhere.current = false
    const done = await runSave(() => performSave(commit, leaving, overriding, publishing, opens, again))
    if (done || !changedElsewhere.current) return done
    await settledForm()
    return resave.current(leaving, overriding, publishing, opens, true)
  }

  /** An article's block that cannot be saved, said at the block until what it holds is another. */
  function refuseBlock(field: CatalogField, block: ArticleBlock, problem: ArticleBlockProblem) {
    const message = field.article_blocks!.labels[problem]
    setRefusedBlock({ key: block.key ?? block.id!, sent: JSON.stringify(block), message })
    setFailure(message)
  }

  async function performSave(commit: NonNullable<ReturnType<typeof formCommit>>, leaving: boolean, overriding: boolean, publishing: boolean, opens: string | false | undefined, again: boolean): Promise<boolean> {
    setBusy(true)
    setFailure('')
    setOverride(null)
    setRemedies(null)
    const editedDraft = draft, editedLists = lists
    const savedForm = (change?: DocumentChange, to?: string) => {
      touched.current.clear()
      // What was typed is saved: the emptied form is a new one, checked again as it is filled in.
      setChecked(new Set())
      return savedBefore(to, change)
    }
    try {
      const draft = keepDraft(initial({ ...doc, steps }), editedDraft)
      const lists = keepDraft(initialLists(doc), editedLists)
      const activeFields = [...doc.fields, ...step?.controls ?? []].filter(field => shown(field, draft, lists) && (!step || step.fields.includes(field.key)))
      const filled = !doc.require_one_of || doc.require_one_of.some(key => Boolean(draft[key]?.trim() || lists[key]?.length))
      if (!leaving && (!filled || !activeFields.every(field => fieldValid(field, draft, lists)))) {
        check(...activeFields.map(field => field.key))
        return false
      }
      if (turning && step && !leaving) {
        setVisited(current => [...current, step.id])
        setStepId(steps![stepIndex + 1]!.id)
        return true
      }
      const insertion = commit.kind === 'submit_request' ? commit.section_insert : undefined
      const photoParts = commit.kind === 'submit_request' ? commit.photo_parts : undefined
      const publish = doc.publish
      const article = activeFields.find(field => field.article_blocks)
      const unfinished = article && articleOf(articleBlocks(article, draft)).find(blockProblem)
      if (unfinished) {
        refuseBlock(article, unfinished, blockProblem(unfinished)!)
        return false
      }
      if (commit.kind === 'start_checkout') {
        if (!host.billing || !draft.plan) return false
        const next = await host.billing.startCheckout(draft.plan, commit.return_to)
        if (next) await host.openRoute({ to: next, presentation: 'page', replace: true })
        return true
      }
      const sourceFields = step?.controls ? [...doc.fields, ...steps?.slice(0, stepIndex + 1).flatMap(entry => entry.controls ?? []) ?? []] : doc.fields
      const visibleFields = sourceFields.filter(field => !field.disabled && !field.display_only && shown(field, draft, lists))
      const sent = visibleFields.filter(field => !field.article_blocks || commit.kind !== 'submit_request' || commit.method !== 'PATCH'
        || changedFrom(field, draft[field.key] ?? initialValue(field))).map(field => {
        if (field.kind === 'tags' || field.kind === 'photos') return catalogListField(field, selectedList(field, draft, lists))
        const text = draft[field.key] ?? ''
        if (field.kind === 'article_blocks') return { key: field.key, section: field.section, value: articleBlocksRequest(parseArticleBlocks(text)) as unknown }
        if (field.kind === 'navigation') return { key: field.key, section: field.section, value: navigationValue(text) as unknown }
        if (field.kind === 'pin') return { key: field.key, section: field.section, value: text ? JSON.parse(text) as unknown : null }
        if (field.kind === 'records') return { key: field.key, section: field.section, value: recordsValue(field, text) as unknown }
        if (field.kind === 'palette' || field.kind === 'options') return { key: field.key, section: field.section, value: JSON.parse(text) as unknown }
        const cleaned = field.slug_preview ? slugifyTitle(text) : field.trim ? text.trim() : text
        const value = cleaned && field.kind === 'url' && !(field.allow_internal_path && isInternalRoute(cleaned)) ? new URL(cleaned).toString() : cleaned
        if (field.figure?.money) {
          const amount = enteredFigureAmount(field, value)
          const currency = field.figure.money.currency
          // Guides already accept decimal strings, whereas a money commit sends minor units.
          return { key: field.key, section: field.section, value: field.kind === 'text' ? amount !== null && isCurrencyCode(currency) ? minorAmountToMajor(amount, currency) : value : amount }
        }
        return { key: field.key, section: field.section, value: field.kind === 'toggle' ? value === 'true' : field.kind === 'number' || field.numeric ? (value ? Number(value) : null) : field.kind === 'money' ? (value.trim() ? minorAmount(value.trim(), field.minor_digits ?? 2, field.signed, field.min === 0) : null) : !value && field.empty_as_null ? null : value }
      }).filter(entry => !(sourceFields.find(field => field.key === entry.key)?.omit_empty && (entry.value === '' || entry.value === null)))
      if (commit.kind === 'submit_request') {
        const body = catalogRequestBody({ ...commit.base, ...step?.base }, sourceFields, sent, draft, shown)
        if (insertion) {
          if (!sectionDraft || sectionDraft.route !== route) throw new Said(insertion.failed)
          const text = z.parse(sectionDraftSchema, JSON.parse(sectionDraft.value))
          if (!text.before.trim() || text.revision !== insertion.revision || !Array.isArray(body.blocks)) throw new Said(insertion.failed)
          setPath(body, `blocks.${insertion.index - 1}.data.markdown`, text.before)
          if (text.after) {
            const rest = structuredClone(insertion.rest)
            setPath(rest, 'data.markdown', text.after)
            body.blocks.splice(insertion.index + 1, 0, rest)
            body.blocks = body.blocks.map((block, position) => ({ ...block, position }))
          }
        }
        if (commit.idempotency_key) body[commit.idempotency_key] = requestId
        if (commit.step_key && step) body[commit.step_key] = step.id
        if (leaving && commit.exit) Object.assign(body, commit.exit.base)
        if (overriding && commit.override) Object.assign(body, commit.override.base)
        let response: unknown
        if (photoParts && pendingPhotos.length) {
          if (commit.method !== 'POST' || !host.photos) throw new Error('Photo parts require a POST and a photo transport')
          const fields: Record<string, string> = {}
          for (const [key, value] of Object.entries(body)) {
            if (typeof value !== 'string') throw new Error('A multipart photo form needs text fields')
            fields[key] = value
          }
          response = await host.photos.post(commit.path, fields, pendingPhotos.map(photo => [photoParts.field, photo]))
          setPhotoDraft(current => current?.path === commit.path ? null : current)
        } else response = await host.request(commit.path, commit.method, body).catch(async (cause: unknown) => {
          // An earlier send of this form made the record and its answer was lost: what is written now is saved to that record.
          const made = commit.resume && refusal(cause)
          if (!made || made.code !== commit.resume!.code) throw cause
          const { [commit.idempotency_key!]: _key, ...changes } = body
          const { id, updated_at } = made.data
          const updated = await host.request(commit.resume!.path.replace('{id}', encodeURIComponent(String(id))), 'PATCH', { ...changes, updated_at })
          return { ...updated as object, id }
        })
        if (publishing && publish) {
          const id = isRecord(response) ? getPath(response, publish.id_key) : undefined
          const revision = isRecord(response) ? getPath(response, publish.revision_key) : undefined
          if (typeof id !== 'string' || typeof revision !== 'string') throw new Error(commit.path)
          const result = await host.request(publish.path.replace('{id}', encodeURIComponent(id)), 'POST', {
            updated_at: revision,
            ...(publish.targets ? { targets: (lists[publish.targets.field] ?? []).map(key => publish.targets!.values[key]!) } : {}),
          // Each destination's outcome is stored with the post, whose own screen opens next and says it.
          }).catch(async (cause: unknown) => {
            // The record itself was saved: it is read again, so trying again starts from the saved one.
            if (commit.method === 'PATCH') await saved()
            throw cause
          })
          if (isRecord(result) && result.ok === false) {
            if (typeof result.failure_path !== 'string' || !result.failure_path.startsWith('/dashboard/')) throw new Error(publish.path)
            await saved()
            go(result.failure_path, true)
            return false
          }
        }
        // A step that is not the last is sent to be checked; the response names the step that follows.
        if (commit.step_key && step && !lastStep && !leaving) {
          const following = isRecord(response) ? response[commit.next_key ?? 'next'] : undefined
          const planned = commit.steps_key ? z.safeParse(catalogStepsSchema, isRecord(response) ? response[commit.steps_key] : undefined) : undefined
          if (planned && !planned.success) throw commit.next_failed_label ? new Said(commit.next_failed_label) : new Error(commit.path)
          const nextPlan = planned?.data ?? steps!
          const next = nextPlan.find(entry => entry.id === following)
          if (!next) throw commit.next_failed_label ? new Said(commit.next_failed_label) : new Error(commit.path)
          const applied = step.apply && isRecord(response) ? response[step.apply.response_key] : undefined
          if (step.apply && typeof applied === 'string' && !draft[step.apply.field]) {
            touched.current.add(step.apply.field)
            setDraft(current => ({ ...current, [step.apply!.field]: applied }))
          }
          if (next.controls) setDraft(current => ({ ...current, ...Object.fromEntries(next.controls!.filter(field => !touched.current.has(field.key)).map(field => [field.key, initialValue(field)])) }))
          setSteps(nextPlan)
          if (next.id !== step.id) setVisited(current => [...current, step.id].filter(id => nextPlan.some(entry => entry.id === id)))
          setStepId(next.id)
          return true
        }
        // A record this request created is named in the response; its screen's path says where with `{id}`.
        const created = isRecord(response) ? commit.id_key ? getPath(response, commit.id_key) : isRecord(response.product) ? response.product.id : response.id : undefined
        const named = commit.return_key && isRecord(response) ? response[commit.return_key] : undefined
        const createdOrganization = commit.created_organization_key && isRecord(response) ? response[commit.created_organization_key] : undefined
        if (typeof createdOrganization === 'string') host.organizationCreated?.(createdOrganization)
        if (commit.return_key && typeof named !== 'string') throw commit.next_failed_label ? new Said(commit.next_failed_label) : new Error(commit.path)
        const to = opens === false ? undefined : typeof named === 'string' ? named : (opens ?? commit.return_to)?.replace('{id}', typeof created === 'string' ? encodeURIComponent(created) : '{id}')
        // What the bar opens over a saved record is left with Back; a record just created takes the place of its blank form.
        const replaces = !opens || opens.includes('{id}')
        const resume = await savedForm(commit.refresh_documents && { documents: commit.refresh_documents }, replaces ? to : undefined)
        // A form that leads out of the app, to Stripe, is under it on the way back as the record now stands: read from its top, not where the button was.
        if (to && !to.startsWith('/dashboard/')) toTop()
        if (!announce(response, () => { if (to) go(to, replaces, resume) }) && to) go(to, replaces, resume)
        return true
      }
      if (commit.kind === 'save_notification_preferences') {
        const channels = Object.fromEntries(doc.fields.filter(field => field.kind === 'toggle').map(field =>
          [field.key, (field.disabled ? initialValue(field) : draft[field.key]) === 'true']))
        await host.request(commit.path, commit.method, { ...commit.body, ...channels })
        await savedForm()
        if (doc.close_on_save) host.closed?.()
        return true
      }
      if (commit.kind === 'save_organization_settings') {
        const body: Record<string, unknown> = structuredClone(commit.base ?? {})
        for (const field of sent) setPath(body, field.key, field.value)
        const answer = await host.request(commit.path, commit.method, body) as { settings: Record<string, unknown> }
        // The server draws the social cards by itself too, and one that fails is said, with Retry, where the sharing image is set.
        const refresh = answer.settings.social_card_refresh
        if (commit.social_cards && isRecord(refresh) && refresh.status !== 'complete' && typeof refresh.id === 'string') {
          setUnfinishedRefresh(refresh.id)
          if (!await finishSocialCards(commit.social_cards.path, refresh.id)) {
            await savedForm()
            return false
          }
          setUnfinishedRefresh('')
        }
        const resume = await savedForm(undefined, commit.return_to)
        if (commit.return_to) go(commit.return_to, true, resume)
        else if (doc.close_on_save) host.closed?.()
        return true
      }
      const body: Record<string, unknown> = { ...commit.body }
      const details = Object.fromEntries(sent.filter(field => field.section === 'details').map(field => [field.key, field.value]))
      if (Object.keys(details).length) body.details = details
      for (const field of sent) if (!field.section) body[field.key] = field.value
      const response = await host.request(commit.path, commit.method, body) as Record<string, { id: string }>
      const to = commit.return_path_template?.replace('{record_id}', response[commit.resource]!.id)
      const resume = await savedForm(undefined, to)
      if (to) go(to, true, resume)
      else if (doc.close_on_save) host.closed?.()
      return true
    } catch (cause) {
      // A paid cancellation is refused until its refund is approved: the owner is taken to approve it.
      const approval = approvalRoute(cause)
      if (approval) { go(approval); return false }
      // A refusal the document lets the reader override is said with its own lines, beside the button that overrides it.
      const refused = refusal(cause)
      if (commit.kind === 'submit_request' && commit.completion_failed_label && refused?.data.committed === true
        && ['POST_WRITE_COMPLETION_FAILED', 'CHANNEL_PUSH_FAILED'].includes(refused.code)) {
        void host.reportError(cause, 'Saved form completion')
        host.changed?.()
        setFailure(commit.completion_failed_label)
        return false
      }
      if (commit.kind === 'submit_request' && refused && commit.refresh_on_refusal?.includes(refused.code)) {
        setFailure(doc.error_messages?.[refused.code] ?? say(cause))
        await saved(commit.refresh_documents && { documents: commit.refresh_documents })
        return false
      }
      if (commit.kind === 'submit_request' && commit.override && refused?.code === commit.override.code && responseRefusal(cause)) {
        const items = refused.data[commit.override.items_key]
        const { item_name: name, item_dates: dates } = commit.override
        const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
        setOverride({ lines: Array.isArray(items) ? items.flatMap((item) => {
          if (!isRecord(item)) return []
          const [from, to] = dates ? [item[dates[0]], item[dates[1]]] : []
          if (name && typeof item[name] === 'string' && typeof from === 'string' && typeof to === 'string') return [`${item[name]} · ${day.format(new Date(`${from}T00:00:00Z`))} – ${day.format(new Date(`${to}T00:00:00Z`))}`]
          return typeof item.label === 'string' ? [item.label] : []
        }) : [], sent: submission() })
        return false
      }
      // A refusal that names where to put it right is said with a link to each place.
      if (refused && Array.isArray(refused.data.links)) {
        setRemedies({ message: say(cause), sent: submission(), links: refused.data.links.flatMap(entry => isRecord(entry) && typeof entry.label === 'string' && typeof entry.to === 'string' ? [{ label: entry.label, to: entry.to }] : []) })
        return false
      }
      const article = doc.fields.find(field => field.article_blocks)
      // Only an article is carried onto the record as reread: a page section names its fields by where it stands, so its refusal is said and the draft stays.
      if (article && doc.save_status && commit.kind === 'submit_request' && commit.method === 'PATCH' && responseStatus(cause) === 409) {
        // The record is read again and the save goes on from it: past someone else's change to anything not written here, and by the writer's word over one that is.
        await saved()
        if (again) setFailure(doc.save_status.changed)
        else changedElsewhere.current = true
        return false
      }
      const refusedAt = article && typeof refused?.data.block_index === 'number' ? articleOf(articleBlocks(article, draft))[refused.data.block_index] : undefined
      if (refused && article && refusedAt) {
        refuseBlock(article, refusedAt, refused.code === 'CONTENT_BLOCK_LINK_INVALID' ? 'invalid_link' : 'refused_section')
        return false
      }
      const catalogMessage = doc.error_messages?.[cause instanceof Error && 'code' in cause ? String(cause.code) : '']
        ?? (article && [400, 409, 422].includes(responseStatus(cause) ?? 0) ? doc.save_status?.refused : undefined)
      const key = refusedField(cause)
      const field = key ? doc.fields.find(entry => (entry.key === key || entry.submit?.key === key) && shown(entry)) : undefined
      if (field) refusedLast.current = field.key
      if (field) setRefused(previous => ({ ...previous, [field.key]: { message: catalogMessage ?? say(cause), sent: submission() } }))
      else setFailure(catalogMessage ?? say(cause))
      return false
    } finally { setBusy(false) }
  }
  /** A reader's edit to a field, which may blank the fields it makes stale. */
  // A date-and-time on the form's date moves with that date, so an end picked by its time alone stays on the day the session starts; one set on another day keeps it.
  const follow = (field: CatalogField, current: Record<string, string>, next: string) => Object.fromEntries(fields.filter(other => other.date_from === field.key && !other.suggested_end && !pinned.current.has(other.key) && current[other.key])
    .map(other => [other.key, `${next}${current[other.key]!.slice(10)}`]))
  // A date that ends what another begins starts its calendar `days` after that field's date.
  const earliest = (field: CatalogField, values: Record<string, string> = draft) => {
    const from = field.not_before ? values[field.not_before.field] ?? '' : ''
    if (!field.not_before || !/^\d{4}-\d{2}-\d{2}$/.test(from)) return undefined
    const day = new Date(from + 'T00:00:00Z'); day.setUTCDate(day.getUTCDate() + field.not_before.days)
    return day.toISOString().slice(0, 10)
  }
  // A start moved onto or past its end empties the end, as Airbnb's dates do, so the form never holds a checkout before its check-in.
  const outrun = (field: CatalogField, values: Record<string, string>) => Object.fromEntries(fields.filter(other => other.not_before?.field === field.key && values[other.key])
    .flatMap(other => { const min = earliest(other, values); return min && values[other.key]! < min ? [[other.key, '']] : [] }))
  const change = (field: CatalogField, next: string) => {
    touched.current.add(field.key)
    if (field.accepted_value === undefined && (draft[field.key] ?? '') !== next) check(field.key)
    if (field.suggested_end) {
      if (next) manualEnds.current.add(field.key)
      else manualEnds.current.delete(field.key)
    }
    setDraft(current => {
      // Only a change of the end's day decides whether it is pinned: a new time alone keeps it on whatever day it was set to.
      if (field.date_from && !field.suggested_end && next.slice(0, 10) !== (current[field.key] ?? '').slice(0, 10)) {
        if (next.startsWith(`${current[field.date_from]}T`)) pinned.current.delete(field.key)
        else if (next) pinned.current.add(field.key)
      }
      let values: Record<string, string> = { ...current, [field.key]: next, ...field.kind === 'date' && current[field.key] ? follow(field, current, next) : {}, ...field.choices?.find(choice => choice.value === next)?.sets }
      if (field.clears && current[field.key] !== next) {
        const cleared = applyClears(formFields, field, values, initialValue)
        values = cleared.values
        for (const key of cleared.restored) touched.current.delete(key)
      }
      for (const other of fields) {
        if (!other.suggested_end || manualEnds.current.has(other.key) ||
          (field.key !== other.date_from && field.key !== other.suggested_end.start_time_field && field.key !== other.per_choice?.field)) continue
        const end = suggestedEnd(other, values)
        if (end) values[other.key] = end
      }
      const edited = field.kind === 'date' ? { ...values, ...outrun(field, values) } : values
      for (const key of Object.keys(edited)) if (edited[key] !== current[key]) touched.current.add(key)
      return edited
    })
  }
  const changeList = (field: CatalogField, next: string[]) => {
    touched.current.add(field.key)
    check(field.key)
    setLists(current => ({ ...current, [field.key]: next }))
  }
  const stepShell = step && doc.setup_progress_label
  const main = fields.filter(field => field.choice_layout !== 'switch')
  const singleField = !step && !toggles.length && main.length === 1
  const focusedFigure = singleField && main[0]!.figure
  const review = step?.review
  const footAction = step?.footer_action ?? doc.footer_action
  const met = (rules: { field: string; values: string[] }[]) => rules.every(rule => (lists[rule.field] ?? [draft[rule.field] ?? '']).some(value => rule.values.includes(value)))
  const answer = ({ value, fixed }: NonNullable<typeof review>['rows'][number]) => {
    if (fixed && met(fixed.when)) return fixed.value
    if (value.sentence) {
      const { sentence } = value
      const values = sentence.fields.map(key => {
        const source = doc.fields.find(candidate => candidate.key === key)
        const text = draft[key] ?? ''
        if (source?.kind === 'time' && /^\d{2}:\d{2}$/.test(text)) {
          const [hour, minute] = text.split(':').map(Number)
          return new Intl.DateTimeFormat(sentence.locale, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(new Date(Date.UTC(2000, 0, 1, hour, minute)))
        }
        const choice = source?.choices?.find(candidate => candidate.value === text)
        return choice ? choice.sentence_label || choice.label : text
      })
      const template = sentence.templates.find(entry => entry.values.includes(draft[entry.field] ?? ''))?.template ?? sentence.template
      return template.replace(/\{(\d+)\}/g, (_, index: string) => values[Number(index)] ?? '')
    }
    const chosen = lists[value.field!]
    if (!chosen) {
      const text = draft[value.field!] ?? ''
      const source = doc.fields.find(field => field.key === value.field)
      // A money field reads back as the amount it sends: its currency sign and its digits.
      if (source?.kind !== 'money' || !text || !Number.isFinite(Number(text))) return text
      const digits = source.minor_digits ?? 2
      return `${source.prefix ?? ''}${new Intl.NumberFormat(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(Number(text))}${source.suffix ? ` ${source.suffix}` : ''}`
    }
    if (value.count) return value.count.replace('{count}', String(chosen.length))
    return doc.fields.find(field => field.key === value.field)?.choices?.filter(choice => chosen.includes(choice.value)).map(choice => choice.label).join(', ') || value.empty || ''
  }
  const written = beside ? fields.filter(field => beside.fields.includes(field.key)) : review ? [] : fields
  const canvasTokens = written.find(field => field.insertions && field.canvas === 'body' && !(field.key in broken))
  const trackFocus = (key: string, active: boolean) => setFocused(current => active ? key : current === key ? undefined : current)
  const renderField = (field: CatalogField) => <FieldFocus.Provider key={field.key} value={active => trackFocus(field.key, active)}>
    {drawField(field)}
  </FieldFocus.Provider>
  const select = (field: CatalogField, choices: NonNullable<CatalogField['choices']>, problem?: Problem) => <SelectField label={field.label} value={draft[field.key] ?? ''} choices={choices} placeholder={field.placeholder} disabled={busy || Boolean(field.disabled)} problem={problem} setValue={next => { setAddingChoice(undefined); change(field, next) }} ink={ink} frame={field.joined ? 'plain' : undefined} boxed={field.boxed} required={!field.optional} />
  async function addChoice(field: CatalogField) {
    const add = field.add_choice!
    setBusy(true)
    setFailure('')
    try {
      const response = await host.request(add.path, 'POST', { name: choiceName.trim() })
      const choice = isRecord(response) ? getPath(response, add.response_key) : undefined
      if (!isRecord(choice) || typeof choice.id !== 'string' || typeof choice.name !== 'string') throw new Error(add.path)
      const option = { value: choice.id, label: choice.name }
      setAddedChoices(current => ({ ...current, [field.key]: [...(current[field.key] ?? []), option] }))
      change(field, option.value)
      setAddingChoice(undefined)
    } catch (cause) { setFailure(say(cause)) } finally { setBusy(false) }
  }
  // An article's title is written on its canvas.
  const canvasTitle = formFields.find(field => formFields.some(other => other.article_blocks?.title_field === field.key))
  const drawField = (field: CatalogField) => {
    const filter = field.choices_by_field
    // A choice added here is the document's own once it has been read again.
    const choices = [...(field.choices ?? []), ...(addedChoices[field.key] ?? []).filter(added => !field.choices?.some(choice => choice.value === added.value))].filter(choice => !filter || !choice.value || filter.values[draft[filter.field] ?? '']?.includes(choice.value))
    const { length, limit } = countField(field)
    const problem = problemOf(field); const example = field.choice_preview?.previews[draft[field.key] ?? '']
      const plainSelect = field.kind === 'select' && !field.choice_layout
      const boxedLine = field.boxed === 'alone' ? field.hint ?? field.choices?.find(choice => choice.value === draft[field.key])?.description : undefined
      const groupedChoices = !field.choices?.length || field.choices.some(choice => choice.group)
      const cards = (field.kind === 'radio' || field.kind === 'select') && !field.pair && !plainSelect && !groupedChoices
      const cardConsequence = cards && field.per_choice?.field === field.key
      const cleared = field.clears_note && (draft[field.key] ?? '') !== initialValue(field) && field.clears!.every(key => !draft[key]) ? field.clears_note : undefined
      const choiceNote = (cardConsequence ? undefined : following(field)?.note) ?? field.note ?? cleared
      const description = typeof field.description === 'string' ? field.description : field.description?.[draft[field.key] ?? '']
      const choiceLink = cardConsequence ? undefined : following(field)?.link
      if (field.kind === 'toggle' && field.selection_group) {
        const on = draft[field.key] === 'true'
        const group = field.selection_group
        const off = busy || Boolean(field.disabled) || (!on && formFields.filter(item => item.selection_group?.id === group.id && draft[item.key] === 'true').length >= group.max)
        return <Pressable key={field.key} accessibilityRole="checkbox" accessibilityLabel={field.label} aria-checked={on} disabled={off}
          onPress={() => change(field, String(!on))} style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 20, borderRadius: 999, borderWidth: on ? 2 : 1, borderColor: on ? ink.text : ink.border, backgroundColor: on ? ink.muted : undefined, opacity: off ? 0.5 : 1 }}>
          <Picture name={group.icon} size={24} color={ink.text} /><Text style={{ color: ink.text, fontSize: 16 }}>{field.label}</Text>
        </Pressable>
      }
      if (field.kind === 'toggle' && field.percent_card) return <View testID={`percent-card-${field.key}`} key={field.key} style={{ borderWidth: 1, borderColor: ink.border, borderRadius: 16, padding: 16, flexDirection: 'row', alignItems: 'center', gap: 16 }}>
        <Text style={{ color: ink.text, fontSize: 24, fontWeight: '600' }}>{draft[field.percent_card.field]}%</Text>
        <View style={{ flex: 1 }}><ToggleRow label={field.label} hint={field.hint} last disabled={busy} value={draft[field.key] === 'true'} setValue={on => change(field, String(on))} ink={ink} /></View>
      </View>
      if (field.kind === 'toggle') return <View key={field.key}>
        {field.section_heading ? <SectionHeading label={field.section_heading} ink={ink} style={{ marginTop: 12, marginBottom: 8 }} /> : null}
        <ToggleRow label={field.label} hint={field.hint} last disabled={busy || field.disabled} problem={problem} value={draft[field.key] === 'true'} setValue={on => change(field, String(on))} ink={ink} />
      </View>
      const focus = { onFocus: () => trackFocus(field.key, true), onBlur: () => trackFocus(field.key, false) }
      return <View key={field.key} ref={view => { if (view) fieldViews.current.set(field.key, view); else fieldViews.current.delete(field.key) }} {...Platform.OS === 'web' && focus} style={{ gap: 4, flexGrow: pinFrame(field).fills ? 1 : 0, ...(field.separated ? { paddingBottom: 16, borderBottomWidth: 1, borderBottomColor: ink.border } : {}) }}>
      {/* The sample page a choice makes, above the choices. */}
      {example && 'document' in example ? <View style={{ height: 235, overflow: 'hidden', borderRadius: 12, borderWidth: 1, borderColor: ink.border }}>
        <WebsitePreview staticDocument interactive testID="choice-document-preview" url={new URL(example.document, host.apiBaseUrl).href}
          embeddingOrigin={host.embeddingOrigin ?? host.apiBaseUrl} label={example.caption} />
      </View> : null}
      {field.section_heading && !field.joined ? <SectionHeading label={field.section_heading} ink={ink} style={{ marginTop: 12, marginBottom: 8 }} /> : null}
      {/* A counter's label stands beside it on one line, as Airbnb's. */}
      {field.hide_label || field.article_blocks || field.kind === 'number' || field.pair || field.canvas || field.joined || field.boxed || field.text_editor || field.figure || singleField && (field.kind === 'radio' || field.choice_layout) && field.label === doc.title || stepShell && field.label === step.title ? null : <FieldLabel label={field.label} required={!field.optional} hint={field.hint} ink={ink} link={field.manage_link && { ...field.manage_link,
        open: () => go(field.manage_link!.to) }} />}
      {description ? <Text style={{ color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{description}</Text> : null}
      {!field.text_editor && field.remaining_label !== undefined && Number.isFinite(limit) ? <Text style={{ color: ink.secondary, fontWeight: '600' }}>{limit - length}/{limit} {field.remaining_label}</Text> : null}
      {grouped(field, problem, (field.text_editor || field.canvas === 'heading') ? <TextLeafEditor compact={canvasTokens && (beside ? 'beside' : 'alone')} previewed={Boolean(field.display_url && doc.gallery?.urls.includes(field.display_url))} field={field} value={draft[field.key] ?? ''} change={next => change(field, next)}
        disabled={busy || Boolean(field.disabled)} problem={problem} ink={ink} />
        : field.figure ? <HeroValueEditor field={field} value={draft[field.key] ?? ''} draft={draft} change={next => change(field, next)}
          disabled={busy || Boolean(field.disabled)} problem={problem} ink={ink} go={go} titled={!step && field.label === doc.title} />
        : field.kind === 'rich_text' && field.rich_text && !source.has(field.key) ? field.key in broken ? null : <EditorBoundary failed={cause => editorFailed(field.key, cause)}>
        <Suspense fallback={<ActivityIndicator style={{ minHeight: 170 }} />}>
          <RichText onFocusChange={async active => trackFocus(field.key, active)} label={field.label} invalid={Boolean(problem)} required={!field.optional} describedBy={problem?.id} value={draft[field.key] ?? ''} placeholder={field.placeholder ?? ''} editable={!busy && !field.disabled} labels={field.rich_text.labels}
            ink={{ text: ink.text, secondary: ink.secondary, border: ink.field_border, accent: ink.accent, muted: ink.muted, card: ink.card }}
            sectionBoundaries={Boolean(field.rich_text.section_choices)}
            inserts={field.rich_text.section_choices?.map(({ value, label }) => ({ value, label })) ?? []}
            onChange={async next => change(field, next)} onSplit={async (type, before, after) => {
              const to = field.rich_text?.section_choices?.find(choice => choice.value === type)?.to
              const revision = commit.kind === 'submit_request' ? commit.base?.updated_at : undefined
              try {
                if (!to || typeof revision !== 'string' || !before.trim()) throw new Said(field.rich_text!.labels.split_failed)
                await host.openRoute({ to, presentation: 'page', draft: JSON.stringify({ before, after, revision }) })
              } catch (cause) { setFailure(say(cause)) }
            }}
            onSource={async () => setSource(current => new Set(current).add(field.key))} onFailure={async cause => editorFailed(field.key, errorFromTelemetry(cause))} />
        </Suspense></EditorBoundary>
        : field.article_blocks && field.upload ? <EditorBoundary failed={cause => editorFailed(field.key, cause)}><Suspense fallback={<ActivityIndicator style={{ minHeight: 170 }} />}>
          <ArticleCanvas during={during} controls={setWriting} refused={refusedBlock} field={{ ...field, article_blocks: field.article_blocks, upload: field.upload }} value={draft[field.key] ?? initialValue(field)} change={next => change(field, next)} host={host} disabled={busy || Boolean(field.disabled)} ink={ink}
            title={{ value: draft[field.article_blocks.title_field] ?? '', change: next => change(canvasTitle!, next), problem: canvasTitle && problemOf(canvasTitle) }}
            source={{ keys: source, add: key => setSource(current => new Set(current).add(key)) }} failed={cause => editorFailed(field.key, cause)} />
        </Suspense></EditorBoundary>
        // Variables are chips inside the text, stored as their tokens (as Airbnb's quick reply editor); the limit is the stored text's, checked with the form.
        : field.insertions ? field.key in broken ? null : <EditorBoundary failed={cause => editorFailed(field.key, cause)}>
          <Suspense fallback={<ActivityIndicator style={{ minHeight: 170 }} />}>
            <TokenField insertions={field.insertions} chrome={ink} canvas={field.canvas === 'body'} open={addingTo === field.key} setOpen={open => setAddingTo(open ? field.key : undefined)} onFocusChange={async active => trackFocus(field.key, active)} label={field.label} invalid={Boolean(problem)} required={!field.optional} describedBy={problem?.id} value={draft[field.key] ?? ''}
              placeholder={field.placeholder ?? ''} editable={!busy && !field.disabled} maxLength={field.max_length}
              ink={{ text: ink.text, secondary: ink.secondary, border: ink.field_border, accent: ink.accent, tint: ink.today_fill, card: ink.card, disabled: ink.disabled }}
              echo={echoes[field.key]} onChange={async (next, number) => { setEchoes(current => ({ ...current, [field.key]: number })); change(field, next) }} onFailure={async cause => editorFailed(field.key, errorFromTelemetry(cause))} />
          </Suspense></EditorBoundary>
        : field.kind === 'navigation' && field.navigation ? <NavigationControl field={field} value={draft[field.key] ?? field.value} setValue={next => change(field, next)} disabled={busy || Boolean(field.disabled)} ink={ink} />
        : field.kind === 'palette' && field.palette ? <PaletteControl field={field} value={draft[field.key] ?? field.value} setValue={next => change(field, next)} disabled={busy || Boolean(field.disabled)} ink={ink} reset={commit.kind === 'save_organization_settings' ? () => void resetPalette() : undefined} />
        : field.kind === 'records' && field.records ? <RecordsControl field={field} value={draft[field.key] ?? field.value} setValue={next => change(field, next)} disabled={busy || Boolean(field.disabled)} ink={ink} />
        : field.kind === 'options' && field.goods_options ? <OptionsControl field={field} setValue={next => change(field, next)} disabled={busy || Boolean(field.disabled)} ink={ink} />
        : field.kind === 'text_file' && field.text_file ? <View style={{ gap: 6 }}>
          <OutlineButton label={field.text_file.choose_label} disabled={busy || !host.pickTextFile} ink={ink} onPress={() => {
            setFailure('')
            void host.pickTextFile!({ max_bytes: field.text_file!.max_bytes, too_large_label: field.text_file!.failure_label }).then(file => {
              if (!file) return
              setFileNames(current => ({ ...current, [field.key]: file.name }))
              change(field, file.text)
            }).catch(cause => {
              setFailure(field.text_file!.failure_label)
              void host.reportError(cause, 'CSV file picker')
            })
          }} />
          {fileNames[field.key] ? <Text style={{ color: ink.secondary }}>{fileNames[field.key]}</Text> : null}
        </View>
        : field.kind === 'upload' && field.upload ? <UploadControl field={field} value={draft[field.key] ?? field.value} setValue={next => change(field, next)} host={host} disabled={busy || Boolean(field.disabled)} ink={ink} />
        : field.kind === 'pin' && field.pin ? <PinControl field={field} value={draft[field.pin.source ?? field.key] ?? ''} setValue={next => change(field, next)} draft={draft} disabled={busy || Boolean(field.disabled)} ink={ink} />
        : field.kind === 'place' && field.place ? <PlaceControl field={field} value={draft[field.key] ?? ''} host={host} setValues={next => {
          const center = field.place!.targets.pin
          const pin = center && formFields.find(entry => entry.pin?.center_key === center)
          // A chosen place is a whole address: a joined line it does not fill, as the old address's third, empties with it. Typing in the search
          // fills no address, so the one on the form stays until a place is chosen.
          const street = field.place!.targets.address
          const replaced = street && Object.hasOwn(next, street) ? formFields.filter(other => other.joined).map(other => [other.key, '']) : []
          const values: Record<string, string> = { ...Object.fromEntries(replaced), ...pin && center && next[center] && { [pin.key]: '' }, ...next }
          for (const key of Object.keys(values)) touched.current.add(key)
          setDraft(current => ({ ...current, ...values }))
        }} opened={!field.place.fields || addressOpen(field)} open={() => setOpened(current => [...current, field.key])} disabled={busy || Boolean(field.disabled)} ink={ink} />
        : field.kind === 'photos' && field.upload ? <PhotosControl field={field} values={lists[field.key] ?? []} setValues={next => changeList(field, next)} host={host} disabled={busy || Boolean(field.disabled)} ink={ink} />
        : field.kind === 'tags' && field.choices ? <ChoicePicker field={{ ...field, choices: field.choices.filter(choice => choiceAllowed(choice)) }} values={selectedList(field)} setValues={next => changeList(field, next)} disabled={busy || Boolean(field.disabled)} ink={ink} />
        : field.kind === 'tags' ? <Tags field={field} values={lists[field.key] ?? []} setValues={next => changeList(field, next)} disabled={busy || Boolean(field.disabled)} ink={ink} />
        : field.kind === 'radio' && field.pair ? <PairControl field={field} value={draft[field.key] ?? ''} disabled={busy || Boolean(field.disabled)} problem={problem} choose={next => change(field, next)} ink={ink} />
        : field.kind === 'select' || field.kind === 'radio' ? <View style={{ gap: 8 }}>
          {plainSelect ? field.add_choice ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><View style={{ flex: 1, minWidth: 0 }}>{select(field, choices, problem)}</View>
              {addingChoice === field.key ? null : <OutlineButton ink={ink} label={field.add_choice.label} disabled={busy} onPress={() => { setChoiceName(''); setAddingChoice(field.key) }} />}</View> : select(field, choices, problem)
            : groupedChoices ? <ChoiceGroups field={{ ...field, choices }} value={draft[field.key] ?? ''} disabled={busy || Boolean(field.disabled)} problem={problem} choose={next => change(field, next)} ink={ink} />
            : <ChoiceCards field={{ ...field, choices }} value={draft[field.key] ?? ''} disabled={busy || Boolean(field.disabled)} problem={problem}
              choose={next => change(field, next)} ink={ink} origin={host.apiBaseUrl} go={go} />}
          {field.add_choice && addingChoice === field.key ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View style={{ flex: 1, minWidth: 0 }}><TextField ink={ink} autoFocus accessibilityLabel={field.add_choice.name_label} placeholder={field.add_choice.name_label}
              value={choiceName} maxLength={field.add_choice.max_length} editable={!busy} onChangeText={setChoiceName} onSubmitEditing={() => { if (choiceName.trim()) void addChoice(field) }} /></View>
            <Button ink={ink} primary label={field.add_choice.label} disabled={busy || !choiceName.trim()} onPress={() => void addChoice(field)} />
          </View> : null}
        </View>
          : field.kind === 'date' || field.kind === 'time' || field.kind === 'datetime' ? <DateTimeField {...dateKind(field.kind, following(field)?.today ?? field.today)} label={field.accessible_label ?? field.label} value={draft[field.key] ?? ''} setValue={next => change(field, next)}
            placeholder={field.placeholder} disabled={busy || Boolean(field.disabled)} clearable={Boolean(field.suggested_end) || field.optional} problem={problem} dateFrom={field.date_from ? draft[field.date_from] : undefined} min={earliest(field)}
            times={field.kind === 'time' ? field.choices?.map(choice => choice.value) : undefined} ink={ink} />
          : field.boxed ? <BoxedTextField label={field.label} boxed={field.boxed} value={draft[field.key] ?? ''} onChangeText={next => change(field, next)} editable={!busy && !field.disabled}
            inputMode={field.kind === 'number' ? 'decimal' : 'text'} problem={problem} ink={ink} />
          : field.kind === 'number' ? <View style={{ gap: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
              {field.icon ? <Picture name={field.icon} size={24} color={ink.text} /> : null}
              <View style={{ flex: 1 }}><FieldLabel label={field.label} required={!field.optional} hint={field.hint} ink={ink} /></View>
              <NumberStepper label={field.label} value={draft[field.key] ?? ''} setValue={next => change(field, next)} min={field.min} max={field.max} excluded={field.excluded_numbers?.values} optional={field.optional} placeholder={field.placeholder} disabled={busy || Boolean(field.disabled)} problem={problem} ink={ink} />
            </View>
          </View>
          : field.kind === 'phone' && field.phone ? <Suspense fallback={<ActivityIndicator />}><PhoneControl field={{ ...field, phone: field.phone }} value={draft[field.key] ?? ''} setValue={next => change(field, next)}
            disabled={busy || Boolean(field.disabled)} problem={problem} ink={ink} /></Suspense>
          : field.kind === 'text' && field.display_only && doc.save_in_header ? <Text style={{ color: ink.secondary }}>{field.display_value ?? field.value}</Text>
          : <TextField secureTextEntry={field.secret} accessibilityLabel={field.accessible_label ?? field.label} editable={!busy && !field.disabled} multiline={field.kind === 'textarea' || field.kind === 'rich_text'} rows={field.rows} maxLength={field.slug_preview ? undefined : field.max_length} placeholder={field.placeholder}
            inputMode={field.kind === 'url' || field.kind === 'email' ? field.kind : field.kind === 'phone' ? 'tel' : field.kind === 'money' ? 'decimal' : 'text'} autoComplete={field.kind === 'email' ? 'email' : undefined} autoCapitalize={field.kind === 'url' || field.kind === 'email' ? 'none' : undefined}
            value={field.display_only && field.display_value ? field.display_value : draft[field.key] ?? ''}
            onChangeText={next => change(field, next)} prefix={field.prefix} suffix={field.suffix} problem={problem} ink={ink} frame={field.joined ? 'plain' : undefined}
            style={field.joined ? { minHeight: 36, paddingHorizontal: 0, paddingVertical: 6 }
              : field.canvas ? { borderWidth: 0, paddingHorizontal: 0, ...(field.canvas === 'lead' ? { fontSize: 18, lineHeight: 26, color: ink.secondary } : {}) } : undefined} />)}
      {/* Under a boxed field, what its choice means or what it is for; a pair's line runs under both halves. */}
      {boxedLine ? <Text style={{ color: ink.secondary, fontSize: 14, lineHeight: 20, marginTop: 4 }}>{boxedLine}</Text> : null}
      {/* The address the link makes, once; it says nothing changed only when what was typed still makes the saved link. */}
      {field.slug_preview ? <Text style={{ color: ink.secondary }}>{field.slug_preview.prefix + slugifyTitle(draft[field.key] ?? '')}{(draft[field.key] ?? '') !== field.value && slugifyTitle(draft[field.key] ?? '') === field.value ? ` · ${field.slug_preview.unchanged}` : ''}</Text> : null}
      {/* The website a choice stands for, as a framed screenshot on a tinted band under the choices, so every choice is in reach first. */}
      {example && 'image' in example ? <View style={{ alignItems: 'center', backgroundColor: ink.muted, paddingHorizontal: 32, paddingVertical: 24, marginTop: 20 }}>
        <View style={{ width: '100%', maxWidth: 432, padding: 8, borderRadius: 16, backgroundColor: ink.card, shadowColor: ink.shadow, shadowOpacity: 0.15, shadowRadius: 24, shadowOffset: { width: 0, height: 12 } }}>
          <Image source={{ uri: new URL(example.image, host.apiBaseUrl).href }} accessibilityIgnoresInvertColors style={{ width: '100%', aspectRatio: 3 / 2, borderRadius: 12 }} resizeMode="cover" />
          <Text accessibilityLiveRegion="polite" numberOfLines={1} style={{ color: ink.text, fontSize: 14, fontWeight: '600', paddingHorizontal: 8, paddingVertical: 10 }}>{example.caption}</Text>
        </View>
      </View> : null}
      {field.website_address ? <WebsiteAddress address={field.website_address} name={(draft[field.key] ?? '').trim()} host={host} ink={ink} /> : null}
      {field.presets?.length ? <View accessibilityRole="radiogroup" accessibilityLabel={field.label} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {field.presets.map(preset => { const chosen = (draft[field.key] ?? '') === preset.value && (preset.value !== '' || draft[field.key] !== field.value)
          return <Pressable key={preset.label} accessibilityRole="radio" aria-checked={chosen} disabled={busy || Boolean(field.disabled)} onPress={() => change(field, preset.value)}
            {...spacePresses(() => change(field, preset.value), busy || Boolean(field.disabled))}
            style={{ height: 36, paddingHorizontal: 14, borderRadius: 999, justifyContent: 'center', borderWidth: 1, borderColor: chosen ? ink.text : ink.border, backgroundColor: chosen ? ink.text : undefined }}>
            <Text style={{ color: chosen ? ink.background : ink.text, fontSize: 14, lineHeight: 20, fontWeight: '500' as const }}>{preset.label}</Text></Pressable> })}
      </View> : null}
      {field.character_count && Number.isFinite(limit) ? <Text style={{ color: ink.secondary, alignSelf: field.character_count.label.includes('{remaining}') ? 'flex-start' : 'flex-end' }}>
        {field.character_count.label.replace('{remaining}', Math.max(limit - length, 0).toLocaleString(field.character_count.locale)).replace('{length}', length.toLocaleString(field.character_count.locale)).replace('{limit}', limit.toLocaleString(field.character_count.locale))}
      </Text> : null}
      {choiceNote ? <Text style={{ color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{choiceNote}</Text> : null}
      {choiceLink ? <Pressable {...link(choiceLink.to, () => go(choiceLink.to))} style={{ alignSelf: 'flex-start' }}>
        <Text style={{ color: ink.text, textDecorationLine: 'underline' }}>{choiceLink.label}</Text>
      </Pressable> : null}
      <FieldError problem={problem} ink={ink} />
    </View>
  }
  const formTotal = doc.form_total
  const totalMinor = formTotal && formTotal.parts.reduce((sum, part) => {
    const typed = (text: string) => minorAmount(text.trim(), currencyFractionDigits(formTotal.currency), false, true) ?? 0
    const value = draft[part.field] ?? ''
    return sum + (part.column ? (JSON.parse(value || '[]') as Record<string, string>[]).reduce((rows, row) => rows + typed(String(row[part.column!] ?? '')), 0)
      : part.amount_minor === undefined ? typed(value) : value === 'true' ? part.amount_minor : 0)
  }, 0)
  // Beside the step it reviews, the answers are read at the wide screen's sizes.
  const answerType = beside ? { fontSize: 16, lineHeight: 24 } : { fontSize: 14, lineHeight: 20 }
  const reviewRows = review?.rows.filter(row => (!beside || !row.step) && (!row.visible_when || met(row.visible_when))) ?? []
  const addDetails = canvasTokens ? <Pressable accessibilityRole="button" accessibilityLabel={canvasTokens.insertions!.add_label} disabled={busy} onPress={() => setAddingTo(canvasTokens.key)}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48 }}>
      <View style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.muted }}><Plus size={18} color={ink.text} /></View>
      <View style={{ borderRadius: 999, paddingHorizontal: 16, paddingVertical: 6, backgroundColor: ink.today_fill }}><Text style={{ color: ink.text, fontSize: 14, lineHeight: 20, fontWeight: '500' as const }}>{canvasTokens.insertions!.add_label}</Text></View>
    </Pressable> : null
  // A form that is the whole screen keeps its footer at the foot of the pane, however few its fields. Its fields stand 24 px apart, each label 4 px above its control, as Vue's.
  const form = render(<View style={{ gap: 24, flexGrow: focusedFigure || doc.save_label && !doc.rows.length ? 1 : 0,
    ...(focusedFigure ? { justifyContent: 'center', paddingBottom: main.length < fields.length ? 16 : 40 } : {}),
    ...(stepShell ? { alignSelf: 'center', width: '100%', maxWidth: 576 } : {}) }}>
    {doc.save_status && (busy || conflict || failure || dirty || !doc.creates_record) ? <View style={{ gap: 8 }}>
      {failure && !conflict && !footerSaveLabel ? <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text> : null}
      <Text role="status" style={{ color: conflict || failure ? ink.accent : ink.secondary, fontSize: 12, lineHeight: 16, textAlign: at('lg', 'left', 'center') }}>
        {busy ? doc.save_status.saving : conflict ? doc.save_status.conflict : failure ? doc.save_status.failed : dirty ? doc.save_status.unsaved : doc.save_status.saved}</Text>
    </View> : null}
    {introduction ? <View style={{ gap: 24 }}><Image testID="setup-introduction-art" source={image(introduction.image)} resizeMode="contain" style={{ width: '100%', height: 280 }} /><View>{introduction.progress ? <Text style={{ color: ink.text, fontSize: 16, fontWeight: '600' }}>{introduction.progress.label}</Text> : null}<SetupStepHeading title={introduction.title} detail={introduction.detail} ink={ink} /></View></View> : stepShell ? <SetupStepHeading title={step.title} detail={step.detail} ink={ink} /> : step && (step.progress || step.detail || step.instructions?.length || step.rows?.length) ? <View style={{ gap: 10 }}>
      {step.progress || step.detail ? <Text style={{ color: ink.secondary }}>{[step.progress, step.detail].filter(Boolean).join(' · ')}</Text> : null}
      {step.instructions?.map(instruction => <Text key={instruction} style={{ color: ink.text, lineHeight: 22 }}>{instruction}</Text>)}
      {step.rows?.map(row => <RowButton key={row.id} row={row} doc={doc} ink={ink} md={md} active={false} busy={busy} press={() => {
        if (row.to) go(row.to)
        else if (row.external_url) void host.openRoute({ to: row.external_url, presentation: 'external' })
      }} />)}
    </View> : null}
    {!introduction && toggles.length ? <View>{toggles.map((field, index) => <FieldFocus.Provider key={field.key} value={active => trackFocus(field.key, active)}><ToggleRow label={field.label} hint={field.hint} last={index === toggles.length - 1} disabled={busy || field.disabled} problem={problemOf(field)}
      value={draft[field.key] === 'true'} setValue={on => change(field, String(on))} ink={ink} /></FieldFocus.Provider>)}</View> : null}
    {focusedFigure && main.length < fields.length ? <><View style={{ flexGrow: 1, justifyContent: 'center' }}><GroupedFields fields={main} ink={ink} render={renderField} /></View><GroupedFields fields={fields.filter(field => !main.includes(field))} ink={ink} render={renderField} /></>
      : <GroupedFields fields={introduction || beside ? [] : written.filter(field => field !== canvasTitle && !waits(field))} ink={ink} render={renderField} />}
    {formTotal && isCurrencyCode(formTotal.currency) ? <View testID="form-total" accessibilityLiveRegion="polite" style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 16, paddingTop: 16, borderTopWidth: 1, borderColor: ink.border }}>
      <Text style={{ color: ink.text, fontSize: 16, lineHeight: 24, fontWeight: '600' }}>{formTotal.label}</Text>
      <Text style={{ color: ink.text, fontSize: 16, lineHeight: 24, fontWeight: '600', fontVariant: ['tabular-nums'] }}>{formatMinorAmount(totalMinor!, formTotal.currency, formTotal.locale)}</Text>
    </View> : null}
    {review ? <View style={{ gap: 16 }}>{reviewRows.map(row => {
      const sheetFields = fields.filter(field => row.sheet?.fields.includes(field.key))
      return <View key={row.id} testID={`review-${row.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 16, padding: 20, borderWidth: 1, borderRadius: 12, borderColor: ink.border }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: ink.secondary, ...answerType }}>{row.label}</Text>
          <Text style={{ color: ink.text, ...answerType, fontWeight: '600' as const }}>{answer(row)}</Text>
        </View>
        {row.fixed && met(row.fixed.when) ? null : <Pressable accessibilityRole="button" accessibilityLabel={`${review.edit_label}, ${row.label}`} disabled={busy} hitSlop={6}
          style={{ borderRadius: 8, paddingHorizontal: 24, paddingVertical: 6, backgroundColor: ink.muted }}
          onPress={() => { setFailure(''); if (row.step) setStepId(row.step); else setSheetDraft({ row: row.id, draft, lists }) }}>
          <Text style={{ color: ink.text, fontSize: 14, lineHeight: 20, fontWeight: '600' as const }}>{review.edit_label}</Text></Pressable>}
        {row.sheet ? <DocumentSheet visible={sheetDraft?.row === row.id} sheet={{ id: `review-sheet-${row.id}`, accessibility_label: row.sheet.title, close_label: review.close_label,
          compact_below: 768, max_width: 560, corner_radius: 20 }} ink={ink}
          busy={busy} dismiss={cancelFieldSheet} footer={() => <View style={{ paddingHorizontal: 24 }}>
            <SaveBar ink={ink} save={<Button ink={ink} primary label={review.apply_label}
              disabled={sheetFields.some(field => shown(field) && !fieldValid(field))} onPress={() => setSheetDraft(null)} />}>
              <TextStep ink={ink} label={review.cancel_label} onPress={cancelFieldSheet} />
            </SaveBar>
          </View>}>
          {() => <View style={{ width: '100%', paddingHorizontal: 24, paddingTop: 8, paddingBottom: 24, gap: 24 }}>
            {row.sheet!.note && (!row.sheet!.note_when || met(row.sheet!.note_when)) ? <Text style={{ color: ink.secondary, fontSize: 14, lineHeight: 20 }}>{row.sheet!.note}</Text> : null}
            {sheetFields.map(renderField)}
          </View>}
        </DocumentSheet> : null}
      </View>
    })}</View> : null}
    {photoParts && host.photos ? <>
      {pendingPhotos.length > 0 && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {pendingPhotos.map((photo, index) => <View key={photo.preview + index} style={{ gap: 4 }}>
          <Image accessibilityLabel={photo.name} source={{ uri: photo.preview }} style={{ width: 64, height: 64, borderRadius: 8 }} />
          <IconButton icon={X} ink={ink} label={photoParts.remove_label} disabled={busy} onPress={() => {
            setPhotoDraft(current => current && { ...current, photos: current.photos.filter((_, at) => at !== index) })
            setFailure('')
          }} />
        </View>)}
      </View>}
      <OutlineButton icon={Plus} ink={ink} label={photoParts.add_label} disabled={busy || pendingPhotos.length >= photoParts.max_files} onPress={() => void pickPhotos()} />
    </> : null}
    {!!failure && !doc.save_status && !(saveLabel && !headerSave) && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
    {remedies ? <View testID="catalog-remedies" style={{ gap: 8 }}>
      <Text accessibilityRole="alert" style={{ color: ink.accent }}>{remedies.message}</Text>
      {remedies.links.map(remedy => <Pressable key={remedy.to + remedy.label} {...link(remedy.to, () => go(remedy.to))} style={{ alignSelf: 'flex-start' }}>
      <Text style={{ color: ink.text, fontSize: 16, lineHeight: 24, textDecorationLine: 'underline' }}>{remedy.label}</Text></Pressable>)}</View> : null}
    {override && commit.kind === 'submit_request' && commit.override ? <View ref={refusalView} testID="catalog-override" accessibilityRole="alert" tabIndex={-1} style={{ gap: 6 }}>
      <Text style={{ color: ink.accent }}>{commit.override.detail}</Text>
      {override.lines.map(line => <Text key={line} style={{ color: ink.text }}>{line}</Text>)}
      {commit.override.label ? <View style={{ alignSelf: 'flex-start' }}><OutlineButton label={commit.override.label} disabled={busy} onPress={() => void save(false, true)} ink={ink} /></View> : null}
    </View> : null}
    {unfinishedRefresh && commit.kind === 'save_organization_settings' && commit.social_cards ? <View style={{ gap: 8 }}>
      <Text style={{ color: ink.secondary }}>{busy ? commit.social_cards.updating_label : commit.social_cards.label_failed}</Text>
      <Pressable accessibilityRole="button" disabled={busy} onPress={() => { setBusy(true); setFailure(''); finishSocialCards(commit.social_cards!.path, unfinishedRefresh).then(done => { if (done) { setUnfinishedRefresh(''); return saved() } }).catch(cause => setFailure(say(cause))).finally(() => setBusy(false)) }}
        style={{ alignSelf: 'flex-start', padding: 12, borderRadius: 8, borderWidth: 1, borderColor: ink.border }}><Text style={{ color: ink.text }}>{commit.social_cards.retry_label}</Text></Pressable>
    </View> : null}
  </View>, stepBackLabel || footerSaveLabel ? <SheetFooter ink={ink} blocked={doc.save_blocked} refused={failure} note={doc.sharing_note} count={fields.map(field => textCount(field, draft[field.key] ?? '')).find(count => count?.near)} fullWidth={!stepBackLabel && doc.save_full_width} progress={stepShell ? <SetupStepProgress label={doc.setup_progress_label!}
    text={introduction?.progress?.label ?? step.progress} step={introduction?.progress?.position ?? doc.setup_step?.position ?? stepIndex + 1} total={introduction?.progress?.total ?? doc.setup_step?.total ?? steps!.length} segmented={introduction?.progress?.segmented} ink={ink} /> : undefined}
    save={footerSaveLabel ? <Button testID="catalog-save" ink={ink} primary danger={doc.save_destructive} commit disabled={settling || !introduction && saveDisabled} busy={busy} onPress={() => introduction && step ? setIntroduced(current => [...current, step.id]) : void save()}
      label={footerSaveLabel} /> : null}>
      {beside ? null : addDetails}
      {/* Back alone: a form in steps is left from its header, on every step. */}
      {stepBackLabel ? <TextStep testID="catalog-back" ink={ink} disabled={busy || settling} label={stepBackLabel} onPress={() => { setFailure(''); setStepId(visited.at(-1) ?? steps![stepIndex - 1]!.id); setVisited(current => current.slice(0, -1)) }} /> : null}
      {doc.setup_step && doc.back_to && doc.back_label ? <TextStep testID="catalog-back" ink={ink} disabled={busy || settling} label={doc.back_label} onPress={() => go(doc.back_to!)} /> : null}
      {doc.cancel_label && !stepBackLabel && (!steps || !doc.back_step_label || doc.cancel_label === doc.back_step_label) ? <TextStep ink={ink} disabled={busy || settling} label={doc.cancel_label} onPress={cancel} /> : null}
      {footAction && footerAction ? <TextStep testID={`catalog-${footAction.id}`} ink={ink} disabled={busy || settling} label={footAction.label} onPress={() => footerAction(footAction)} /> : null}
  </SheetFooter> : null)
  if (!beside) return form
  const besideHeading = { fontSize: 20 }
  return <View style={{ flex: 1, minHeight: 0, flexDirection: 'row' }}>
    <View testID={`step-${beside.id}`} style={{ flex: 1, minWidth: 0, borderRightWidth: 1, borderRightColor: ink.border }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingVertical: 12, paddingHorizontal: inset }}>
        {back}<SectionHeading label={beside.title} ink={ink} style={besideHeading} />
      </View>
      <FieldScroll keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 24, paddingHorizontal: inset, paddingBottom: inset }}>
        <GroupedFields fields={written} ink={ink} render={renderField} />
      </FieldScroll>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 12, paddingHorizontal: inset }}>
        {addDetails}
      </View>
    </View>
    <View testID={`step-${step!.id}`} style={{ flex: 1, minWidth: 0 }}>
      <View style={{ justifyContent: 'center', minHeight: 64, paddingVertical: 12, paddingHorizontal: inset }}><SectionHeading label={step!.title} ink={ink} style={besideHeading} /></View>
      {form}
    </View>
  </View>
}
