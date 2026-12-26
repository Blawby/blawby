import React, { createContext, useContext, useEffect, useState } from 'react'
import { ReadFailure } from '../ReadFailure'
import { OutlineButton } from '../FormControls'
import { Button } from '../agreement/ui'
import { ActivityIndicator, Image, Pressable, View } from 'react-native'
import { Text } from '../Typography'
import { DocumentSheet } from '../DocumentSheet'
import type { CatalogScreenDocument, UploadLimit } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { useMessage, Said, type CatalogInk } from './ink'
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
export type LibraryUpload = UploadLimit & { label: string; unavailable: string; failed: string; notReady: string }
const isAssets = (value: unknown): value is { media: Asset[] } => typeof value === 'object' && value !== null && Array.isArray((value as { media?: unknown }).media)
  && (value as { media: unknown[] }).media.every(item => typeof item === 'object' && item !== null && typeof (item as { id?: unknown }).id === 'string')

/** The device's photo chooser, its file added to the library: the choice it makes, or nothing where nothing was chosen. */
export async function uploadChoice(host: DashboardHost, uploadPath: string, config: LibraryUpload): Promise<LibraryChoice | undefined> {
  if (!host.upload) throw new Said(config.unavailable)
  const response = await host.upload(uploadPath, 'image', config, 'image')
  if (response === undefined) return undefined
  const uploaded = response as { asset_id?: unknown; public_url?: unknown; thumbnail_url?: unknown } | null
  if (typeof uploaded?.asset_id !== 'string' || typeof uploaded.public_url !== 'string') throw new Error(config.failed)
  return { asset_id: uploaded.asset_id, public_url: uploaded.public_url, url: typeof uploaded.thumbnail_url === 'string' ? uploaded.thumbnail_url : uploaded.public_url }
}

/** Choose a photo already in the business's library, through the media list the upload beside it adds to: shared by every photo field. */
export function LibraryButton({ host, uploadPath, upload, accept, videoLabel, disabled, ink, pick, label, during = run => run() }: { /** Runs an upload made here, for a form that waits for it. */ during?(run: () => Promise<void>): Promise<void>; /** The button's words beside an Upload of the same size, in place of the sheet's own. */ label?: string; host: DashboardHost; uploadPath: string; upload?: LibraryUpload; accept: 'image' | 'pdf'; videoLabel?: string; disabled: boolean; ink: CatalogInk; pick(choice: LibraryChoice): void }) {
  const includeVideo = Boolean(videoLabel)
  const say = useMessage(undefined, host)
  const labels = useContext(MediaLibraryLabels)
  const [open, setOpen] = useState(false)
  const [assets, setAssets] = useState<Asset[]>()
  const [listFailure, setListFailure] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [failure, setFailure] = useState('')
  const [uploading, setUploading] = useState(false)
  const [gridWidth, setGridWidth] = useState(0)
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
      const choice = await uploadChoice(host, uploadPath, config)
      if (choice) choose(choice)
    } catch (cause) { setFailure(say(cause)) } finally { setUploading(false) }
  }
  const gap = 8
  const columns = Math.max(1, Math.floor((gridWidth + gap) / (96 + gap)))
  const tileWidth = (gridWidth - (columns - 1) * gap) / columns
  return <>
    {label ? <Button ink={ink} label={label} disabled={disabled} onPress={() => setOpen(true)} /> : <OutlineButton label={labels.label} disabled={disabled} onPress={() => setOpen(true)} ink={ink} />}
    {/* The library is a sheet over the one it opens from, as every nested sheet: the dimmed page behind it, its title and its Close. */}
    <DocumentSheet visible={open} sheet={{ id: 'media-library', accessibility_label: labels.label, close_label: labels.close, compact_below: 768, max_width: 640, corner_radius: 20 }}
      ink={ink} busy={uploading} dismiss={close}>
      {() => <View style={{ width: '100%', paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16, gap: 12 }}>
        {upload ? <OutlineButton label={upload.label} disabled={uploading} onPress={() => { void during(() => add(upload)) }} ink={ink} /> : null}
        {uploading ? <ActivityIndicator /> : null}
        {listFailure ? <ReadFailure message={listFailure} retry={() => setAttempt(count => count + 1)} color={ink.accent} /> : !assets ? <ActivityIndicator /> : null}
        {assets && !assets.length && !failure ? <Text style={{ color: ink.secondary }}>{labels.empty}</Text> : null}
        {failure ? <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text> : null}
        <View onLayout={event => setGridWidth(event.nativeEvent.layout.width)} style={{ gap }}>
          {gridWidth > 0 && assets ? Array.from({ length: Math.ceil(assets.length / columns) }, (_, row) => <View key={row} style={{ flexDirection: 'row', gap }}>
            {assets.slice(row * columns, (row + 1) * columns).map(asset => {
              const url = mediaStillUrl(asset)
              const video = asset.kind === 'video'
              const label = [video ? videoLabel : undefined, asset.alt_text || asset.file_name || asset.id].filter(Boolean).join(' · ')
              return <Pressable key={asset.id} accessibilityRole="button" disabled={uploading} accessibilityLabel={label}
                onPress={() => choose({ asset_id: asset.id, url, public_url: asset.public_url ?? null, kind: asset.kind, category: asset.category })} style={{ width: tileWidth, aspectRatio: 1, borderRadius: 8, overflow: 'hidden', backgroundColor: ink.card }}>
                {url ? <Image source={{ uri: url }} accessibilityLabel="" resizeMode="cover" style={{ width: '100%', height: '100%' }} /> : null}
                {video ? <VideoMark ink={ink} /> : null}
              </Pressable>
            })}
          </View>) : null}
        </View>
      </View>}
    </DocumentSheet>
  </>
}
