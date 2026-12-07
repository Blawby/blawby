import React, { useState } from 'react'
import { ActivityIndicator, Image, Pressable, Text, View } from 'react-native'
import type { CatalogField } from '../../../../shared/catalog-screen'
import type { DashboardHost, PickedPhoto } from '../host'
import { message, type CatalogInk } from './ink'
import { LibraryButton } from './MediaLibrary'

/** Photos chosen on the device and posted one at a time: the field holds their asset ids in order, the first being the cover. */
export function PhotosControl({ field, values, setValues, host, disabled, ink }: { field: CatalogField; values: string[]; setValues(next: string[]): void; host: DashboardHost; disabled: boolean; ink: CatalogInk }) {
  const upload = field.upload!
  const [urls, setUrls] = useState<Record<string, string>>(field.display_urls ?? {})
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const full = field.max_items !== undefined && values.length >= field.max_items
  async function add() {
    setBusy(true); setFailure('')
    try {
      if (!host.upload) throw new Error(upload.unavailable_label ?? upload.choose_label)
      const response = await host.upload(upload.path, upload.field, upload.max_bytes, upload.accept)
      if (response === undefined) return
      if (typeof response !== 'object' || response === null || typeof (response as { asset_id?: unknown }).asset_id !== 'string') throw new Error(upload.unverified_label ?? upload.choose_label)
      const { asset_id, thumbnail_url, url } = response as { asset_id: string; thumbnail_url?: unknown; url?: unknown }
      const shown = typeof thumbnail_url === 'string' ? thumbnail_url : typeof url === 'string' ? url : undefined
      if (shown) setUrls(current => ({ ...current, [asset_id]: shown }))
      if (!values.includes(asset_id)) setValues([...values, asset_id])
    } catch (cause) { setFailure(message(cause)) } finally { setBusy(false) }
  }
  const button = (glyph: string, label: string, onPress: () => void, off = false) => <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled || busy || off} onPress={onPress}
    style={{ padding: 8, borderRadius: 8, borderWidth: 1, borderColor: ink.border, opacity: disabled || busy || off ? 0.4 : 1 }}><Text style={{ color: ink.text }}>{glyph}</Text></Pressable>
  return <View style={{ gap: 12 }}>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
      {values.map((id, index) => <View key={id} style={{ gap: 6, width: index === 0 ? '100%' : 120 }}>
        {urls[id] ? <Image accessibilityLabel={`${field.label} ${index + 1}`} source={{ uri: urls[id] }} style={index === 0 ? { width: '100%', aspectRatio: 2, borderRadius: 8 } : { width: 120, height: 120, borderRadius: 8 }} /> : <Text style={{ color: ink.text }}>{`${field.label} ${index + 1}`}</Text>}
        <View style={{ flexDirection: 'row', gap: 6 }}>
          {index > 0 ? button('←', upload.move_earlier_label ?? upload.remove_label, () => setValues([...values.slice(0, index - 1), values[index]!, values[index - 1]!, ...values.slice(index + 1)])) : null}
          {button('×', upload.remove_label, () => setValues(values.filter(entry => entry !== id)))}
        </View>
      </View>)}
    </View>
    <Pressable accessibilityRole="button" disabled={disabled || busy || full} onPress={() => void add()}
      style={{ padding: 16, borderRadius: 12, borderWidth: 2, borderStyle: 'dashed', borderColor: ink.border, alignItems: 'center', opacity: disabled || busy || full ? 0.4 : 1 }}>
      {busy ? <ActivityIndicator /> : <Text style={{ color: ink.text, fontWeight: '600' }}>{values.length ? upload.replace_label : upload.choose_label}</Text>}</Pressable>
    <LibraryButton host={host} uploadPath={upload.path} accept={upload.accept} disabled={disabled || busy || full} ink={ink} pick={choice => {
      if (choice.url) setUrls(current => ({ ...current, [choice.asset_id]: choice.url! }))
      if (!values.includes(choice.asset_id)) setValues([...values, choice.asset_id])
    }} />
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
  </View>
}

/** Photos chosen on this device and held until the save, which posts them with the form's other parts. */
export function AttachPhotosControl({ field, photos, setPhotos, host, disabled, ink }: { field: CatalogField; photos: PickedPhoto[]; setPhotos(next: PickedPhoto[]): void; host: DashboardHost; disabled: boolean; ink: CatalogInk }) {
  const attach = field.attach!
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const full = field.max_items !== undefined && photos.length >= field.max_items
  async function add() {
    setBusy(true); setFailure('')
    try {
      if (!host.photos) throw new Error(attach.unavailable_label)
      const chosen = await host.photos.pick(attach.max_bytes)
      if (chosen) setPhotos([...photos, chosen])
    } catch (cause) { setFailure(message(cause)) } finally { setBusy(false) }
  }
  return <View style={{ gap: 12 }}>
    {photos.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
      {photos.map((photo, index) => <View key={`${photo.preview}:${index}`} style={{ gap: 6, width: 96 }}>
        <Image accessibilityLabel={`${field.label} ${index + 1}`} source={{ uri: photo.preview }} style={{ width: 96, height: 96, borderRadius: 8 }} />
        <Pressable accessibilityRole="button" accessibilityLabel={attach.remove_label} disabled={disabled || busy} onPress={() => setPhotos(photos.filter((_, at) => at !== index))}
          style={{ padding: 6, borderRadius: 8, borderWidth: 1, borderColor: ink.border, alignItems: 'center', opacity: disabled || busy ? 0.4 : 1 }}><Text style={{ color: ink.text }}>×</Text></Pressable>
      </View>)}
    </View> : null}
    <Pressable accessibilityRole="button" disabled={disabled || busy || full} onPress={() => void add()}
      style={{ padding: 16, borderRadius: 12, borderWidth: 2, borderStyle: 'dashed', borderColor: ink.border, alignItems: 'center', opacity: disabled || busy || full ? 0.4 : 1 }}>
      {busy ? <ActivityIndicator /> : <Text style={{ color: ink.text, fontWeight: '600' }}>{attach.choose_label}</Text>}</Pressable>
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
  </View>
}
