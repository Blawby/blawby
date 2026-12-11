import React, { useState } from 'react'
import { ActivityIndicator, Image, Pressable, Text, View, useWindowDimensions } from 'react-native'
import type { CatalogField } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { message, Said, type CatalogInk } from './ink'
import { LibraryButton } from './MediaLibrary'
import { IconButton } from '../FormControls'
import { ArrowLeft, Images, X } from '../Glyphs'
import { fontStyle } from '../fonts'

/** Photos chosen on the device and posted one at a time: the field holds their asset ids in order, the first being the cover. */
export function PhotosControl({ field, values, setValues, host, disabled, ink }: { field: CatalogField; values: string[]; setValues(next: string[]): void; host: DashboardHost; disabled: boolean; ink: CatalogInk }) {
  const upload = field.upload!
  const [urls, setUrls] = useState<Record<string, string>>(field.display_urls ?? {})
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const full = field.max_items !== undefined && values.length >= field.max_items
  // Vue's grid: two columns, three from 640 px, 16 apart; the cover spans the row at 2:1 and the rest are square.
  const [width, setWidth] = useState(0)
  const columns = useWindowDimensions().width >= 640 ? 3 : 2
  const tile = (width - 16 * (columns - 1)) / columns
  async function add() {
    setBusy(true); setFailure('')
    try {
      if (!host.upload) throw new Said(upload.unavailable_label ?? upload.choose_label)
      const response = await host.upload(upload.path, upload.field, upload.max_bytes, upload.accept)
      if (response === undefined) return
      if (typeof response !== 'object' || response === null || typeof (response as { asset_id?: unknown }).asset_id !== 'string') throw new Said(upload.unverified_label ?? upload.choose_label)
      const { asset_id, thumbnail_url, url } = response as { asset_id: string; thumbnail_url?: unknown; url?: unknown }
      const shown = typeof thumbnail_url === 'string' ? thumbnail_url : typeof url === 'string' ? url : undefined
      if (shown) setUrls(current => ({ ...current, [asset_id]: shown }))
      if (!values.includes(asset_id)) setValues([...values, asset_id])
    } catch (cause) { setFailure(message(cause)) } finally { setBusy(false) }
  }
  return <View style={{ gap: 20 }}>
    {values.length ? <View onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
      {width ? values.map((id, index) => <View key={id} style={{ width: index === 0 ? width : tile, aspectRatio: index === 0 ? 2 : 1, borderRadius: 12, borderWidth: 1, borderColor: ink.border, overflow: 'hidden', backgroundColor: ink.muted }}>
        {urls[id] ? <Image accessibilityLabel={`${field.label} ${index + 1}`} source={{ uri: urls[id] }} style={{ width: '100%', height: '100%' }} />
          : <Text style={{ color: ink.text, padding: 12 }}>{`${field.label} ${index + 1}`}</Text>}
        <View style={{ position: 'absolute', top: 8, right: 8, flexDirection: 'row', gap: 8 }}>
          {index > 0 ? <IconButton soft icon={ArrowLeft} label={upload.move_earlier_label ?? upload.remove_label} disabled={disabled || busy} ink={ink}
            onPress={() => setValues([...values.slice(0, index - 1), values[index]!, values[index - 1]!, ...values.slice(index + 1)])} /> : null}
          <IconButton soft icon={X} label={upload.remove_label} disabled={disabled || busy} ink={ink} onPress={() => setValues(values.filter(entry => entry !== id))} />
        </View>
      </View>) : null}
    </View> : null}
    {full ? null : <Pressable accessibilityRole="button" disabled={disabled || busy} onPress={() => void add()}
      style={({ hovered }: { hovered?: boolean }) => ({ minHeight: values.length ? undefined : 320, padding: 40, gap: 12, borderRadius: 12, borderWidth: 2, borderStyle: 'dashed', borderColor: hovered ? ink.field_border : ink.border,
        alignItems: 'center', justifyContent: 'center' })}>
      {busy ? <ActivityIndicator color={disabled ? ink.disabled : ink.text} /> : <Images size={32} color={disabled ? ink.disabled : ink.text} />}
      <Text style={{ color: disabled ? ink.disabled : ink.text, fontSize: 16, lineHeight: 24, textAlign: 'center', ...fontStyle('Poppins', 600) }}>{values.length ? upload.replace_label : upload.choose_label}</Text></Pressable>}
    <LibraryButton host={host} uploadPath={upload.path} accept={upload.accept} disabled={disabled || busy || full} ink={ink} pick={choice => {
      if (choice.url) setUrls(current => ({ ...current, [choice.asset_id]: choice.url! }))
      if (!values.includes(choice.asset_id)) setValues([...values, choice.asset_id])
    }} />
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
  </View>
}
