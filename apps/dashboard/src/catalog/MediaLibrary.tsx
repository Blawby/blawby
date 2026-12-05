import React, { createContext, useContext, useEffect, useState } from 'react'
import { ActivityIndicator, Image, Modal, Pressable, ScrollView, Text, View } from 'react-native'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { message, type CatalogInk } from './ink'

/** The words of the media library, from the document the control sits in. */
export const MediaLibraryLabels = createContext<CatalogScreenDocument['media_library']>(undefined)

interface Asset { id: string; kind: string; thumbnail_url?: string | null; public_url?: string; file_name?: string; alt_text?: string }
export interface LibraryChoice { asset_id: string; url: string | null }
const isAssets = (value: unknown): value is { media: Asset[] } => typeof value === 'object' && value !== null && Array.isArray((value as { media?: unknown }).media)
  && (value as { media: unknown[] }).media.every(item => typeof item === 'object' && item !== null && typeof (item as { id?: unknown }).id === 'string')

/** Choose a photo already in the business's library, through the media list the upload beside it adds to: shared by every photo field. */
export function LibraryButton({ host, uploadPath, accept, disabled, ink, pick }: { host: DashboardHost; uploadPath: string; accept: 'image' | 'pdf'; disabled: boolean; ink: CatalogInk; pick(choice: LibraryChoice): void }) {
  const labels = useContext(MediaLibraryLabels)
  const [open, setOpen] = useState(false)
  const [assets, setAssets] = useState<Asset[]>()
  const [failure, setFailure] = useState('')
  const listPath = uploadPath.endsWith('/media/upload') ? uploadPath.slice(0, -'/upload'.length) : undefined
  useEffect(() => {
    if (!open || !listPath) return
    let current = true
    setAssets(undefined); setFailure('')
    host.request(`${listPath}?kind=image&limit=100`).then(value => {
      if (!isAssets(value)) throw new Error(labels?.failed)
      if (current) setAssets(value.media.filter(asset => asset.kind === 'image'))
    }).catch(cause => { if (current) { setAssets([]); setFailure(message(cause)) } })
    return () => { current = false }
  }, [open, host, listPath, labels?.failed])
  if (!labels || !listPath || accept !== 'image') return null
  const close = () => setOpen(false)
  return <>
    <Pressable accessibilityRole="button" disabled={disabled} onPress={() => setOpen(true)}
      style={{ padding: 12, borderRadius: 8, borderWidth: 1, borderColor: ink.border, alignSelf: 'flex-start', opacity: disabled ? 0.4 : 1 }}><Text style={{ color: ink.text }}>{labels.label}</Text></Pressable>
    {open ? <Modal visible transparent animationType="fade" presentationStyle="overFullScreen" accessibilityLabel={labels.label} onRequestClose={close}>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <Pressable accessible={false} focusable={false} tabIndex={-1} onPress={close} style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: 'rgba(16,21,39,0.46)' }} />
        <View accessibilityViewIsModal testID="media-library" style={{ backgroundColor: ink.background, width: 640, maxWidth: '96%', maxHeight: '88%', borderRadius: 12, overflow: 'hidden' }}>
          <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
            <Text accessibilityRole="header" style={{ color: ink.text, fontSize: 18, fontWeight: '600' }}>{labels.label}</Text>
            {!assets ? <ActivityIndicator /> : null}
            {assets && !assets.length && !failure ? <Text style={{ color: ink.secondary }}>{labels.empty}</Text> : null}
            {failure ? <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text> : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {assets?.map(asset => {
                const url = asset.thumbnail_url ?? asset.public_url ?? null
                return <Pressable key={asset.id} accessibilityRole="button" accessibilityLabel={asset.alt_text || asset.file_name || asset.id}
                  onPress={() => { pick({ asset_id: asset.id, url }); close() }} style={{ width: 96, height: 96, borderRadius: 8, overflow: 'hidden', backgroundColor: ink.card }}>
                  {url ? <Image source={{ uri: url }} accessibilityLabel="" resizeMode="cover" style={{ width: '100%', height: '100%' }} /> : null}</Pressable>
              })}
            </View>
            <Pressable accessibilityRole="button" onPress={close} style={{ alignSelf: 'flex-end', padding: 12 }}><Text style={{ color: ink.text }}>{labels.close}</Text></Pressable>
          </ScrollView>
        </View>
      </View>
    </Modal> : null}
  </>
}
