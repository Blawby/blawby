import React, { useRef, useState } from 'react'
import { ActivityIndicator, Image, Pressable, View } from 'react-native'
import { Text } from '../Typography'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { useMessage, writeDone, Said, type CatalogInk } from './ink'
import { dashboardPresentation } from '../../../../shared/dashboard-presentation'
import { LibraryButton } from './MediaLibrary'
import { Check } from '../ScreenGlyphs'

type Edit = NonNullable<CatalogScreenDocument['logo_edit']>
type Draft = Edit['logos'][number]
const SHAPES = [['original', 'whole_logo'], ['square', 'square'], ['circle', 'circle']] as const
const clamp = (n: number) => Math.min(1, Math.max(0, Math.round(n * 100) / 100))
const snapshot = (logos: Draft[]): Draft[] => logos.map(logo => ({ ...logo, presentation: { shape: logo.presentation.shape, focus: { ...logo.presentation.focus } } }))
const comparable = (logos: Draft[]) => JSON.stringify(logos.map(({ asset_id, presentation }) => [asset_id, asset_id ? presentation : null]))

/** The logo and its dark-background variant: the picked image, its shape and its focus point, saved through the one website settings operation. */
export function LogoEditor({ doc, host, ink, saved }: { doc: CatalogScreenDocument; host: DashboardHost; ink: CatalogInk; saved(): Promise<void> }) {
  const say = useMessage()
  const edit = doc.logo_edit
  const [drafts, setDrafts] = useState<Draft[]>(() => snapshot(edit?.logos ?? []))
  const focusTargets = useRef(new Map<string, React.ComponentRef<typeof View>>())
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  if (!edit) return null
  const labels = edit.labels
  const dirty = comparable(drafts) !== comparable(edit.logos)
  const change = (slot: string, update: (logo: Draft) => Draft) => setDrafts(current => current.map(logo => logo.slot === slot ? update(logo) : logo))
  async function choose(logo: Draft) {
    setBusy(true); setFailure('')
    try {
      if (!host.upload) throw new Said(labels.unavailable ?? logo.picker_title)
      const response = await host.upload(edit!.upload.path, edit!.upload.field, edit!.upload, 'image')
      if (response === undefined) return
      const asset = response as { asset_id?: unknown; thumbnail_url?: unknown; url?: unknown }
      if (typeof asset.asset_id !== 'string') throw new Said(logo.picker_title)
      const url = typeof asset.url === 'string' ? asset.url : typeof asset.thumbnail_url === 'string' ? asset.thumbnail_url : null
      change(logo.slot, current => ({ ...current, asset_id: asset.asset_id as string, preview_url: url }))
    } catch (cause) { setFailure(say(cause)) } finally { setBusy(false) }
  }
  async function save() {
    setBusy(true); setFailure('')
    try {
      const media = drafts.map(logo => ({ asset_id: logo.asset_id, slot: logo.slot, presentation: logo.asset_id ? logo.presentation : null }))
      await host.request(edit!.path, 'PATCH', { media }).catch(writeDone(host))
      await saved()
    } catch (cause) { setFailure(say(cause)) } finally { setBusy(false) }
  }
  const button = (label: string, onPress: () => void, options: { off?: boolean; selected?: boolean; role?: 'button' | 'radio' } = {}) =>
    <Pressable key={label} accessibilityRole={options.role ?? 'button'} aria-checked={options.role === 'radio' ? options.selected : undefined} disabled={busy || options.off} onPress={onPress}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 6, padding: 12, borderRadius: 8, borderWidth: 1, borderColor: options.selected ? ink.text : ink.border, backgroundColor: options.selected ? ink.card : undefined }}>
      {options.selected ? <Check size={16} color={ink.text} /> : null}
      <Text style={{ color: busy || options.off ? ink.disabled : ink.text }}>{label}</Text></Pressable>
  const centerFocus = (slot: string) => { if (!busy) change(slot, current => ({ ...current, presentation: { ...current.presentation, focus: { x: 0.5, y: 0.5 } } })) }
  const fill = (template: string | undefined, title: string) => (template ?? '').replace('{title}', title)
  const primary = drafts[0]
  const preview = (mode: 'light' | 'dark') => {
    const dark = mode === 'dark' ? drafts[1] : undefined
    const chosen = dark?.preview_url ? dark : primary
    const { shape, focus } = chosen!.presentation
    const frame = shape === 'original' ? { height: 40, width: 120 } : { height: 40, width: 40, borderRadius: shape === 'circle' ? 20 : 6, overflow: 'hidden' as const }
    return <View key={mode} testID={`logo-preview-${mode}`} style={{ padding: 12, borderRadius: 8, borderWidth: 1, borderColor: ink.border, backgroundColor: dashboardPresentation[mode].background }}>
      <View style={frame}><Image source={{ uri: chosen!.preview_url! }} accessibilityLabel="" resizeMode={shape === 'original' ? 'contain' : 'cover'}
        style={{ width: '100%', height: '100%', ...(shape === 'original' ? {} : { objectPosition: `${focus.x * 100}% ${focus.y * 100}%` } as object) }} /></View></View>
  }
  return <View style={{ gap: 24 }}>
    {drafts.map(logo => <View key={logo.slot} testID={`logo-${logo.slot}`} style={{ gap: 12 }}>
      <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600', fontSize: 16 }}>{logo.title}</Text>
      <Text style={{ color: ink.secondary }}>{logo.hint}</Text>
      {logo.preview_url ? <Image source={{ uri: logo.preview_url }} accessibilityLabel={logo.title} resizeMode="contain" style={{ width: 160, height: 80, alignSelf: 'flex-start' }} /> : null}
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        {button(logo.asset_id ? labels.replace ?? logo.picker_title : logo.picker_title, () => void choose(logo))}
        <LibraryButton host={host} uploadPath={edit.upload.path} accept="image" disabled={busy} ink={ink} pick={choice => change(logo.slot, current => ({ ...current, asset_id: choice.asset_id, preview_url: choice.url }))} />
        {logo.asset_id ? button(labels.remove_photo ?? '', () => change(logo.slot, current => ({ ...current, asset_id: null, preview_url: null }))) : null}
      </View>
      {logo.preview_url ? <>
        <Text style={{ color: ink.text }}>{labels.shape}</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel={fill(labels.shape_of, logo.title)} style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          {SHAPES.map(([shape, label]) => button(labels[label] ?? label, () => change(logo.slot, current => ({ ...current, presentation: { ...current.presentation, shape } })), { selected: logo.presentation.shape === shape, role: 'radio' }))}
        </View>
        {logo.presentation.shape !== 'original' ? <>
          <Text style={{ color: ink.text }}>{labels.focus}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={fill(labels.set_focus, logo.title.toLowerCase())} disabled={busy}
            ref={view => { if (view) focusTargets.current.set(logo.slot, view); else focusTargets.current.delete(logo.slot) }}
            onPress={event => {
              const point = event.nativeEvent
              const setPoint = (x: number, y: number) => change(logo.slot, current => ({ ...current, presentation: { ...current.presentation, focus: { x: clamp(x), y: clamp(y) } } }))
              if ('detail' in point && point.detail === 0 || event.type === 'click' && !('detail' in point)) centerFocus(logo.slot)
              else if ('clientX' in point && typeof point.clientX === 'number' && 'clientY' in point && typeof point.clientY === 'number' && 'detail' in point && typeof point.detail === 'number' && point.detail > 0) {
                const { clientX, clientY } = point
                focusTargets.current.get(logo.slot)!.measureInWindow((left, top, width, height) => setPoint((clientX - left) / width, (clientY - top) / height))
              } else if (Number.isFinite(point.locationX) && Number.isFinite(point.locationY)) setPoint(point.locationX / 240, point.locationY / 160)
              else centerFocus(logo.slot)
            }} style={{ width: 240, height: 160, borderRadius: 8, borderWidth: 1, borderColor: ink.border, overflow: 'hidden', backgroundColor: ink.card }}>
            <Image source={{ uri: logo.preview_url }} accessibilityLabel="" resizeMode="contain" style={{ width: '100%', height: '100%' }} />
            <View pointerEvents="none" style={{ position: 'absolute', width: 20, height: 20, marginLeft: -10, marginTop: -10, borderRadius: 10, borderWidth: 2, borderColor: ink.on_scrim,
              left: `${logo.presentation.focus.x * 100}%`, top: `${logo.presentation.focus.y * 100}%` }} />
          </Pressable>
        </> : null}
      </> : null}
    </View>)}
    {primary?.preview_url ? <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600', fontSize: 16 }}>{labels.preview}</Text>
      {(['light', 'dark'] as const).map(preview)}
    </View> : null}
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
    <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
      {button(labels.cancel ?? '', () => { setDrafts(snapshot(edit.logos)); setFailure('') }, { off: !dirty })}
      {busy ? <ActivityIndicator /> : null}
      <Pressable testID="logo-save" accessibilityRole="button" disabled={busy || !dirty} onPress={() => void save()}
        style={{ padding: 12, borderRadius: 8, backgroundColor: busy || !dirty ? ink.disabled_fill : ink.text }}><Text style={{ color: busy || !dirty ? ink.disabled : ink.background }}>{labels.save}</Text></Pressable>
    </View>
  </View>
}
