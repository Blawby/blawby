import React, { useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, useColorScheme, useWindowDimensions, View } from 'react-native'
import { Text } from './Typography'
import { PageSheet } from './FormControls'
import { useCatalogDocument } from './catalog/useCatalogDocument'
import type { DashboardProps } from './host'
import { X } from './Glyphs'
import { WebsitePreview } from './WebsitePreview'
import { useMessage } from './catalog/ink'
import { RowGroups } from './catalog/Rows'
import { inkOf } from './ink'

const VIEWPORTS = ['desktop', 'mobile'] as const
const MOBILE_WIDTH = 390

/**
 * The guest page a record shows to visitors, full screen. The route holds the mode and the device (`editMode=preview`, `previewViewport`),
 * so a reload or a link opens the same view; the document is read only while it is open.
 */
export function PreviewScreen({ host, documentPath, colorScheme, route, initialDocument, served, revalidate, unreadable }: DashboardProps) {
  const say = useMessage()
  const [path, query] = (route ?? '').split('?') as [string, string | undefined]
  const search = new URLSearchParams(query)
  const open = search.get('editMode') === 'preview'
  const requested = search.get('previewViewport') ?? 'desktop'
  const viewport = VIEWPORTS.find(value => value === requested)
  const { raw: doc, unread } = useCatalogDocument({ host, endpoint: documentPath, initialDocument, served, revalidate, unreadable })
  const [failure, setFailure] = useState('')
  const [copied, setCopied] = useState(false)
  const { width } = useWindowDimensions()
  const systemScheme = useColorScheme()
  const ink = doc && inkOf(doc.presentation, (colorScheme ?? systemScheme) === 'dark' ? 'dark' : 'light')
  if (!open) return null
  const preview = doc?.preview
  const go = (change: Record<string, string | undefined>) => {
    const target = new URLSearchParams(query)
    for (const [key, value] of Object.entries(change)) { if (value === undefined) target.delete(key); else target.set(key, value) }
    return host.openRoute({ to: path + (target.size ? `?${target}` : ''), presentation: 'page', replace: true })
  }
  const close = () => { void go({ editMode: undefined, previewViewport: undefined }).catch(cause => setFailure(say(cause))) }
  const openRow = (to: string) => { void host.openRoute({ to, presentation: 'page', replace: true }).catch(cause => setFailure(say(cause))) }
  const error = failure || unread || preview?.error || (preview && !viewport ? preview.labels.choose_device : '')
  const text = { color: ink?.text }
  const share = preview?.share
  const shareUrl = share?.url
  async function sharePreview() {
    setFailure('')
    try {
      const url = new URL(shareUrl!, host.apiBaseUrl).href
      if (host.shareLink) await host.shareLink(url, preview!.title)
      else if (host.clipboard) { await host.clipboard.write(url); setCopied(true) }
    } catch (cause) { setFailure(say(cause)) }
  }
  return <PageSheet label={preview?.title} background={ink?.background} close={close}>
    <View accessibilityViewIsModal style={{ flex: 1, backgroundColor: ink?.background }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: 12, borderBottomColor: ink?.border, borderBottomWidth: 1 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={preview?.labels.close} onPress={close} style={{ height: 40, width: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: ink?.card }}>
          <X size={20} color={ink?.text} />
        </Pressable>
        <Text accessibilityRole="header" numberOfLines={1} style={{ ...text, fontSize: 16, fontWeight: '600', flexShrink: 1 }}>{preview?.title}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {preview && width >= 1024 ? <View accessibilityRole="tablist" accessibilityLabel={preview.labels.device} style={{ flexDirection: 'row', gap: 4 }}>
          {VIEWPORTS.map(value => <Pressable key={value} accessibilityRole="tab" aria-selected={viewport === value} onPress={() => void go({ previewViewport: value }).catch(cause => setFailure(say(cause)))}
            style={{ paddingHorizontal: 12, height: 40, justifyContent: 'center', borderRadius: 8, backgroundColor: viewport === value ? ink?.card : undefined }}>
            <Text style={[text, { fontWeight: viewport === value ? '600' : '400' }]}>{preview.labels[value]}</Text>
          </Pressable>)}
        </View> : null}
        {share && shareUrl && (host.shareLink || host.clipboard) ? <Pressable testID="preview-share" accessibilityRole="button" onPress={() => void sharePreview()}
          style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 }}><Text style={text}>{share.label}</Text></Pressable> : null}
        </View>
      </View>
      {copied && share ? <Text accessibilityRole="status" accessibilityLiveRegion="polite" style={{ ...text, padding: 8 }}>{share.copied}</Text> : null}
      <View style={{ flex: 1, alignItems: 'center', backgroundColor: ink?.card }}>
        {error ? <Text accessibilityRole="alert" style={{ ...text, padding: 24 }}>{error}</Text>
          : preview?.url ? <WebsitePreview interactive testID="content-preview-frame" embeddingOrigin={host.embeddingOrigin ?? host.apiBaseUrl} url={new URL(preview.url, host.apiBaseUrl).href} label={preview.title}
            maxWidth={viewport === 'mobile' ? MOBILE_WIDTH : undefined} />
          : doc && ink && preview?.rows ? <ScrollView style={{ width: '100%', maxWidth: viewport === 'mobile' ? MOBILE_WIDTH : 768 }}
            contentContainerStyle={{ padding: 24 }}>
            <RowGroups doc={{ ...doc, rows: preview.rows, groups: undefined, row_style: undefined }} ink={ink} visible={() => true} valueFor={row => row.value}
              busy={false} go={openRow} press={row => { if (row.to) openRow(row.to) }} />
          </ScrollView> : !doc ? <ActivityIndicator style={{ margin: 32 }} /> : null}
      </View>
    </View>
  </PageSheet>
}
