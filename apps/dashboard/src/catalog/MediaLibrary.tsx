import React, { createContext, useContext, useEffect, useState } from 'react'
import { ReadFailure } from '../ReadFailure'
import { OutlineButton } from '../FormControls'
import { ActivityIndicator, Image, Pressable, ScrollView, View } from 'react-native'
import { Text } from '../Typography'
import { Modal } from '../Dialog'
import type { CatalogScreenDocument, UploadLimit } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { useMessage, Said, type CatalogInk } from './ink'
import { Backdrop } from '../Backdrop'
import { Play } from '../ScreenGlyphs'
import { mediaStillUrl } from '../../../../shared/media-placement-contract'

export function VideoMark({ ink }: { ink: CatalogInk }) {
  return <View pointerEvents="none" style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center' }}>
    <View style={{ borderRadius: 20, padding: 9, backgroundColor: ink.text }}>
      <Play size={16} color={ink.background} fill={ink.background} />
    </View>
  </View>
}

/** The words of the media library, from the document the control sits in. */
export const MediaLibraryLabels = createContext<CatalogScreenDocument['media_library']>(undefined)

interface Asset { id: string; kind: string; thumbnail_url?: string | null; public_url?: string; category?: string | null; file_name?: string; alt_text?: string }
export interface LibraryChoice { asset_id: string; url: string | null; public_url: string | null; kind?: string; category?: string | null }
type LibraryUpload = UploadLimit & { label: string; unavailable: string; failed: string; notReady: string }
const isAssets = (value: unknown): value is { media: Asset[] } => typeof value === 'object' && value !== null && Array.isArray((value as { media?: unknown }).media)
  && (value as { media: unknown[] }).media.every(item => typeof item === 'object' && item !== null && typeof (item as { id?: unknown }).id === 'string')

/** Choose a photo already in the business's library, through the media list the upload beside it adds to: shared by every photo field. */
export function LibraryButton({ host, uploadPath, upload, accept, videoLabel, disabled, ink, pick }: { host: DashboardHost; uploadPath: string; upload?: LibraryUpload; accept: 'image' | 'pdf'; videoLabel?: string; disabled: boolean; ink: CatalogInk; pick(choice: LibraryChoice): void }) {
  const includeVideo = Boolean(videoLabel)
  const say = useMessage(undefined, host)
  const labels = useContext(MediaLibraryLabels)
  const [open, setOpen] = useState(false)
  const [assets, setAssets] = useState<Asset[]>()
  const [listFailure, setListFailure] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [failure, setFailure] = useState('')
  const [uploading, setUploading] = useState(false)
  const listPath = uploadPath.endsWith('/media/upload') ? uploadPath.slice(0, -'/upload'.length) : undefined
  useEffect(() => {
    if (!open || !listPath) return
    let current = true
    setAssets(undefined); setListFailure('')
    host.request(`${listPath}?limit=100${includeVideo ? '' : '&kind=image'}`).then(value => {
      if (!isAssets(value)) throw new Error('Invalid media response')
      if (current) setAssets(value.media.filter(asset => asset.kind === 'image' || includeVideo && asset.kind === 'video'))
    }).catch(cause => { if (current) setListFailure(say(cause, 'read', labels?.failed)) })
    return () => { current = false }
  }, [open, host, listPath, labels?.failed, includeVideo, attempt, say])
  if (!labels || !listPath || accept !== 'image') return null
  const close = () => { if (!uploading) setOpen(false) }
  function choose(choice: LibraryChoice) {
    if (upload && !choice.public_url) { setFailure(upload.notReady); return }
    pick(choice)
    setOpen(false)
  }
  async function add(config: LibraryUpload) {
    setUploading(true)
    setFailure('')
    try {
      if (!host.upload) throw new Said(config.unavailable)
      const response = await host.upload(uploadPath, 'image', config, 'image')
      if (response === undefined) return
      const uploaded = response as { asset_id?: unknown; public_url?: unknown; thumbnail_url?: unknown } | null
      if (typeof uploaded?.asset_id !== 'string' || typeof uploaded.public_url !== 'string') throw new Error(config.failed)
      choose({ asset_id: uploaded.asset_id, public_url: uploaded.public_url, url: typeof uploaded.thumbnail_url === 'string' ? uploaded.thumbnail_url : uploaded.public_url })
    } catch (cause) { setFailure(say(cause)) } finally { setUploading(false) }
  }
  return <>
    <OutlineButton label={labels.label} disabled={disabled} onPress={() => setOpen(true)} ink={ink} />
    <Modal visible={Boolean(open)} transparent animationType="fade" presentationStyle="overFullScreen" accessibilityLabel={labels.label} onRequestClose={close}>{open ? <>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <Backdrop onPress={close} color={ink.scrim} />
        <View accessibilityViewIsModal testID="media-library" style={{ backgroundColor: ink.background, width: 640, maxWidth: '96%', maxHeight: '88%', borderRadius: 12, overflow: 'hidden' }}>
          <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
            <Text accessibilityRole="header" style={{ color: ink.text, fontSize: 18, fontWeight: '600' }}>{labels.label}</Text>
            {upload ? <OutlineButton label={upload.label} disabled={uploading} onPress={() => { void add(upload) }} ink={ink} /> : null}
            {uploading ? <ActivityIndicator /> : null}
            {listFailure ? <ReadFailure message={listFailure} retry={() => setAttempt(count => count + 1)} color={ink.accent} /> : !assets ? <ActivityIndicator /> : null}
            {assets && !assets.length && !failure ? <Text style={{ color: ink.secondary }}>{labels.empty}</Text> : null}
            {failure ? <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text> : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {assets?.map(asset => {
                const url = mediaStillUrl(asset)
                const video = asset.kind === 'video'
                const label = [video ? videoLabel : undefined, asset.alt_text || asset.file_name || asset.id].filter(Boolean).join(' · ')
                return <Pressable key={asset.id} accessibilityRole="button" disabled={uploading} accessibilityLabel={label}
                  onPress={() => choose({ asset_id: asset.id, url, public_url: asset.public_url ?? null, kind: asset.kind, category: asset.category })} style={{ width: 96, height: 96, borderRadius: 8, overflow: 'hidden', backgroundColor: ink.card }}>
                  {url ? <Image source={{ uri: url }} accessibilityLabel="" resizeMode="cover" style={{ width: '100%', height: '100%' }} /> : null}
                  {video ? <VideoMark ink={ink} /> : null}
                </Pressable>
              })}
            </View>
            <Pressable accessibilityRole="button" disabled={uploading} onPress={close} style={{ alignSelf: 'flex-end', padding: 12 }}><Text style={{ color: ink.text }}>{labels.close}</Text></Pressable>
          </ScrollView>
        </View>
      </View>
    </> : null}</Modal>
  </>
}
