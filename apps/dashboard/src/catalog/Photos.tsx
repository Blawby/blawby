import React, { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Image, Pressable, View, useWindowDimensions } from 'react-native'
import { Text } from '../Typography'
import type { CatalogField } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { useMessage, Said, type CatalogInk } from './ink'
import { LibraryButton, VideoMark } from './MediaLibrary'
import { IconButton, OutlineButton, SelectField } from '../FormControls'
import { ArrowLeft, X } from '../Glyphs'
import { ArrowUp, Check, Images } from '../ScreenGlyphs'
import { Backdrop } from '../Backdrop'
import { Modal } from '../Dialog'
import { EmptyPanel } from './Chrome'
import { mediaStillUrl } from '../../../../shared/media-placement-contract'
import { useFinePointer } from '../shell/breakpoints'

/** Photos chosen on the device and posted one at a time: the field holds their asset ids in order, the first being the cover. */
export function PhotosControl({ field, values, setValues, host, disabled, ink }: { field: CatalogField; values: string[]; setValues(next: string[]): void; host: DashboardHost; disabled: boolean; ink: CatalogInk }) {
  const say = useMessage()
  const upload = field.upload!
  const gallery = field.gallery
  const videoUpload = gallery?.video
  const [urls, setUrls] = useState<Record<string, string>>(field.display_urls ?? {})
  const [videoIds, setVideoIds] = useState(() => new Set(gallery?.video_ids))
  const [categories, setCategories] = useState(gallery?.asset_categories ?? {})
  const [filter, setFilter] = useState<string | null>(null)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [editing, setEditing] = useState<{ id: string; category: string }>()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const itemLabel = (id: string) => `${(videoIds.has(id) && gallery?.video_label) || field.label} ${values.indexOf(id) + 1}`
  const editingLabel = editing ? itemLabel(editing.id) : undefined
  const single = field.max_items === 1
  const full = !single && field.max_items !== undefined && values.length >= field.max_items
  // Vue's grid: two columns, three from 640 px, 16 apart; the cover spans the row at 2:1 and the rest are square.
  const [width, setWidth] = useState(0)
  const columns = useWindowDimensions().width >= 640 ? 3 : 2
  const tile = (width - 16 * (columns - 1)) / columns
  const shown = filter ? values.filter(id => (categories[id] ?? gallery?.default_category) === filter) : values
  const append = (id: string, url?: string | null, category?: string | null, kind?: string) => {
    if (kind === 'video') setVideoIds(current => new Set([...current, id]))
    if (url) setUrls(current => ({ ...current, [id]: url }))
    if (category) setCategories(current => ({ ...current, [id]: category }))
    if (!values.includes(id)) setValues(single ? [id] : [...values, id])
  }
  const remove = (ids: string[]) => {
    setValues(values.filter(id => !ids.includes(id)))
    if (editing && ids.includes(editing.id)) setEditing(undefined)
  }
  async function add(video = false) {
    setBusy(true); setFailure('')
    try {
      const category = gallery && (gallery.categories.some(choice => choice.value === filter && choice.writable) ? filter! : gallery.default_category)
      const path = category ? `${upload.path}?${new URLSearchParams({ category })}` : upload.path
      const uploadFile = video && videoUpload && host.uploadVideo ? () => host.uploadVideo!(path, videoUpload, { max_bytes: videoUpload.poster_bytes, too_large_label: videoUpload.poster_too_large_label })
        : !video && host.upload ? () => host.upload!(path, upload.field, upload, upload.accept) : undefined
      if (!uploadFile) throw new Said(upload.unavailable_label ?? upload.choose_label)
      const response = await uploadFile()
      if (response === undefined) return
      if (typeof response !== 'object' || response === null || typeof (response as { asset_id?: unknown }).asset_id !== 'string') throw new Said(upload.unverified_label ?? upload.choose_label)
      const asset = response as { asset_id: string; kind?: string; thumbnail_url?: string; public_url?: string; url?: string }
      append(asset.asset_id, mediaStillUrl(asset) ?? asset.thumbnail_url ?? asset.url, category, asset.kind)
    } catch (cause) { setFailure(say(cause)) } finally { setBusy(false) }
  }
  // Where the device drops files, photos dropped on the add area are posted one by one, as chosen ones are. Only a mouse or trackpad drags a file
  // there, so with touch alone the area is tapped and reads as its choose label, without the drop and click words.
  const carried = host.photos?.carried
  const finePointer = useFinePointer()
  const dropping = Boolean(carried && upload.drop_label && upload.unreadable_label && !gallery && finePointer)
  const area = useRef<React.ComponentRef<typeof View>>(null)
  const [over, setOver] = useState(false)
  const latest = useRef({ values, disabled, busy })
  latest.current = { values, disabled, busy }
  useEffect(() => {
    const node = area.current as unknown as Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | null
    if (!dropping || typeof node?.addEventListener !== 'function') return
    const hover = (event: Event) => { event.preventDefault(); setOver(true) }
    const leave = () => setOver(false)
    const drop = (event: Event) => {
      event.preventDefault(); setOver(false)
      if (latest.current.disabled || latest.current.busy) return
      void receive(event)
    }
    node.addEventListener('dragover', hover); node.addEventListener('dragleave', leave); node.addEventListener('drop', drop)
    return () => { node.removeEventListener('dragover', hover); node.removeEventListener('dragleave', leave); node.removeEventListener('drop', drop) }
  }, [dropping, full, single])
  async function receive(event: Event) {
    setBusy(true); setFailure('')
    try {
      const picked = await carried!(event, { max_bytes: upload.max_bytes, too_large_label: upload.too_large_label, unreadable_label: upload.unreadable_label! })
      const room = single ? 1 : field.max_items === undefined ? picked.photos.length : Math.max(0, field.max_items - latest.current.values.length)
      // Each posted photo joins the field in the order dropped, onto the values as they stand after the one before.
      for (const photo of picked.photos.slice(0, room)) {
        const response = await host.photos!.post(upload.path, {}, [[upload.field, photo]])
        if (typeof response !== 'object' || response === null || typeof (response as { asset_id?: unknown }).asset_id !== 'string') throw new Said(upload.unverified_label ?? upload.choose_label)
        const asset = response as { asset_id: string; kind?: string; thumbnail_url?: string; public_url?: string; url?: string }
        const url = mediaStillUrl(asset) ?? asset.thumbnail_url ?? asset.url
        if (url) setUrls(current => ({ ...current, [asset.asset_id]: url }))
        const next = single ? [asset.asset_id] : latest.current.values.includes(asset.asset_id) ? latest.current.values : [...latest.current.values, asset.asset_id]
        latest.current.values = next
        setValues(next)
      }
      setFailure([...picked.refused, ...picked.photos.length > room && upload.limit_label ? [upload.limit_label] : []].join(' '))
    } catch (cause) { setFailure(say(cause)) } finally { setBusy(false) }
  }
  const closeCategory = () => { if (!busy) { setEditing(undefined); setFailure('') } }
  async function saveCategory() {
    if (!gallery || !editing || busy || disabled) return
    const { id, category } = editing
    if (category === (categories[id] ?? gallery.default_category)) return
    setBusy(true); setFailure('')
    try {
      const response = await host.request(`${gallery.asset_path}/${encodeURIComponent(id)}`, 'PATCH', { category })
      if (typeof response !== 'object' || response === null || !('updated' in response) || response.updated !== true) throw new Said(gallery.labels.category_failed)
      setCategories(current => ({ ...current, [id]: category }))
      setEditing(undefined)
    } catch (cause) { setFailure(say(cause)) } finally { setBusy(false) }
  }
  return <View style={{ gap: 20 }}>
    {gallery ? <View style={{ gap: 12 }}>
      <View accessibilityRole="radiogroup" accessibilityLabel={gallery.labels.category} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {[{ value: null, label: gallery.labels.all }, ...gallery.categories].map(choice => <Pressable key={choice.value ?? 'all'} accessibilityRole="radio" accessibilityState={{ checked: choice.value === filter }}
          onPress={() => { setFilter(choice.value); setSelected([]); setEditing(undefined) }}
          style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20, borderWidth: 1, borderColor: choice.value === filter ? ink.text : ink.border }}>
          <Text style={{ color: ink.text }}>{choice.label}</Text>
        </Pressable>)}
      </View>
      {shown.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <OutlineButton ink={ink} label={selecting ? gallery.labels.done : gallery.labels.select} disabled={disabled || busy}
          onPress={() => { setSelecting(value => !value); setSelected([]); setEditing(undefined) }} />
        {selecting ? <OutlineButton ink={ink} label={gallery.labels.remove} disabled={disabled || busy || !selected.length}
          onPress={() => { remove(selected); setSelected([]); if (selected.length === shown.length) setSelecting(false) }} /> : null}
      </View> : null}
    </View> : null}
    {shown.length ? <View onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
      {width ? shown.map(id => {
        const index = values.indexOf(id)
        const label = itemLabel(id)
        const picture = urls[id] ? <Image accessibilityLabel={label} source={{ uri: urls[id] }} style={{ width: '100%', height: '100%' }} />
          : <Text style={{ color: ink.text, padding: 12 }}>{label}</Text>
        const marked = selected.includes(id)
        return <View key={id} style={{ width: index === 0 ? width : tile, aspectRatio: single ? 1 : index === 0 ? 2 : 1, borderRadius: 12, borderWidth: 1, borderColor: marked ? ink.text : ink.border, overflow: 'hidden', backgroundColor: ink.muted }}>
        {gallery ? <Pressable accessibilityRole={selecting ? 'checkbox' : 'button'} accessibilityLabel={label}
          accessibilityState={selecting ? { checked: marked } : { expanded: editing?.id === id }} disabled={disabled || busy}
          onPress={() => {
            if (selecting) setSelected(items => marked ? items.filter(item => item !== id) : [...items, id])
            else { setFailure(''); setEditing({ id, category: categories[id] ?? gallery.default_category }) }
          }}
          style={{ flex: 1 }}>
          {picture}
          {videoIds.has(id) ? <VideoMark ink={ink} /> : null}
          {marked ? <View style={{ position: 'absolute', bottom: 8, left: 8, borderRadius: 12, padding: 4, backgroundColor: ink.card }}><Check color={ink.text} size={16} /></View> : null}
        </Pressable> : picture}
        {/* The first photo is the cover, and says so on its picture. */}
        {index === 0 && upload.cover_label ? <Text style={{ position: 'absolute', top: 8, left: 8, color: ink.text, backgroundColor: ink.card, fontSize: 12, lineHeight: 16, fontWeight: '600' as const,
          borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, overflow: 'hidden' }}>{upload.cover_label}</Text> : null}
        {/* A gallery is a clean grid until Select media opens its manage mode, as Airbnb's photo tour and Manage photos. */}
        {!gallery || selecting ? (
        <View style={{ position: 'absolute', top: 8, right: 8, flexDirection: 'row', gap: 8 }}>
          {/* Moving the second photo earlier makes it the cover, and its button says so. */}
          {index > 0 ? <IconButton soft icon={ArrowLeft} label={(index === 1 ? upload.make_cover_label : undefined) ?? upload.move_earlier_label ?? upload.remove_label} disabled={disabled || busy} ink={ink}
            onPress={() => setValues([...values.slice(0, index - 1), values[index]!, values[index - 1]!, ...values.slice(index + 1)])} /> : null}
          <IconButton soft icon={X} label={upload.remove_label} disabled={disabled || busy} ink={ink} onPress={() => remove([id])} />
        </View>) : null}
      </View> }) : null}
    </View> : gallery ? <EmptyPanel title={values.length ? gallery.labels.no_matches : gallery.labels.empty} illustration={gallery.empty_illustration} ink={ink} /> : null}
    <Modal visible={Boolean(gallery && editing)} transparent animationType="fade" presentationStyle="overFullScreen" onRequestClose={closeCategory}>{gallery && editing ? <>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <Backdrop onPress={closeCategory} color={ink.scrim} disabled={busy} />
        <View role="dialog" accessibilityViewIsModal accessibilityLabel={editingLabel}
          style={{ width: 440, maxWidth: '96%', padding: 20, gap: 16, borderRadius: 16, backgroundColor: ink.background }}>
          <Text accessibilityRole="header" style={{ color: ink.text, fontSize: 20, fontWeight: '600' }}>{editingLabel}</Text>
          {urls[editing.id] ? <Image accessibilityIgnoresInvertColors source={{ uri: urls[editing.id] }} resizeMode="contain"
            style={{ width: '100%', height: 144, backgroundColor: ink.muted, borderRadius: 8 }} /> : null}
          <SelectField label={gallery.labels.category} value={editing.category} choices={gallery.categories.filter(choice => choice.writable)} disabled={disabled || busy} ink={ink}
            setValue={category => { setEditing({ id: editing.id, category }); setFailure('') }} />
          {failure ? <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text> : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' }}>
            <OutlineButton ink={ink} label={gallery.labels.cancel} onPress={closeCategory} disabled={busy} />
            <OutlineButton ink={ink} label={gallery.labels.save} onPress={() => void saveCategory()}
              disabled={disabled || busy || editing.category === (categories[editing.id] ?? gallery.default_category)} />
          </View>
        </View>
      </View>
    </> : null}</Modal>
    {/* Where files can be dropped the area says so, with its own Browse for the chooser, as Airbnb's upload. */}
    {full ? null : <Pressable ref={area} accessibilityRole="button" accessibilityLabel={values.length ? upload.replace_label : upload.choose_label} disabled={disabled || busy} onPress={() => void add()}
      style={({ hovered }: { hovered?: boolean }) => ({ minHeight: values.length || gallery ? undefined : 320, padding: gallery ? 16 : 40, gap: 12, borderRadius: 12, borderWidth: 2, borderStyle: 'dashed', borderColor: hovered || over ? ink.field_border : ink.border,
        backgroundColor: over ? ink.muted : 'transparent', alignItems: 'center', justifyContent: 'center' })}>
      {busy ? <ActivityIndicator color={disabled ? ink.disabled : ink.text} /> : <Images size={32} color={disabled ? ink.disabled : ink.text} />}
      <Text style={{ color: disabled ? ink.disabled : ink.text, fontSize: 16, lineHeight: 24, textAlign: 'center', fontWeight: '600' as const }}>{single && values.length ? upload.replace_label : dropping ? upload.drop_label : values.length ? upload.replace_label : upload.choose_label}</Text>
      {dropping && upload.browse_label ? <Text style={{ color: disabled ? ink.disabled : ink.background, backgroundColor: disabled ? ink.disabled_fill : ink.text, paddingHorizontal: 24, paddingVertical: 16, borderRadius: 12, fontSize: 14, lineHeight: 20, fontWeight: '600' as const }}>{upload.browse_label}</Text> : null}</Pressable>}
    {videoUpload && host.uploadVideo && !full ? <OutlineButton icon={ArrowUp} ink={ink} label={videoUpload.label} disabled={disabled || busy} onPress={() => { void add(true) }} /> : null}
    {!full && gallery?.video_unavailable && (!videoUpload || !host.uploadVideo) ? <Text style={{ color: ink.secondary }}>{gallery.video_unavailable}</Text> : null}
    {upload.inline_library ? null : <LibraryButton host={host} uploadPath={upload.path} accept={upload.accept} videoLabel={gallery?.video_label ?? field.library_video_label} disabled={disabled || busy || full} ink={ink}
      pick={choice => append(choice.asset_id, choice.url, choice.category, choice.kind)} />}
    {!editing && !!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
  </View>
}
