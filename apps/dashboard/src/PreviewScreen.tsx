import React, { useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, useColorScheme, useWindowDimensions, View } from 'react-native'
import { Text } from './Typography'
import { PageSheet } from './FormControls'
import { useCatalogDocument } from './catalog/useCatalogDocument'
import type { DashboardProps } from './host'
import { WebsitePreview } from './WebsitePreview'
import { useMessage } from './catalog/ink'
import { RowGroups } from './catalog/Rows'
import { useBreakpoints } from './shell/breakpoints'
import { inkOf } from './ink'
import { dashboardPresentation } from '../../../shared/dashboard-presentation'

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
  const { md } = useBreakpoints()
  const systemScheme = useColorScheme()
  const ink = inkOf(doc?.presentation ?? dashboardPresentation, (colorScheme ?? systemScheme) === 'dark' ? 'dark' : 'light')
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
  const text = { color: ink.text }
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
  const sharing = share && shareUrl && (host.shareLink || host.clipboard) ? share : null
  const devices = preview && width >= 1024 ? preview.labels : null
  return <PageSheet title={preview?.title} ink={ink} close={close} actions={sharing || devices ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
    {devices ? <View accessibilityRole="tablist" accessibilityLabel={devices.device} style={{ flexDirection: 'row', gap: 4 }}>
      {VIEWPORTS.map(value => <Pressable key={value} accessibilityRole="tab" aria-selected={viewport === value} onPress={() => void go({ previewViewport: value }).catch(cause => setFailure(say(cause)))}
        style={{ paddingHorizontal: 12, height: 40, justifyContent: 'center', borderRadius: 8, backgroundColor: viewport === value ? ink.card : undefined }}>
        <Text style={[text, { fontWeight: viewport === value ? '600' : '400' }]}>{devices[value]}</Text>
      </Pressable>)}
    </View> : null}
    {sharing ? <Pressable testID="preview-share" accessibilityRole="button" onPress={() => void sharePreview()}
      style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 }}><Text style={text}>{sharing.label}</Text></Pressable> : null}
  </View> : undefined}>
    <View accessibilityViewIsModal style={{ flex: 1, backgroundColor: ink.background }}>
      {copied && share ? <Text role="status" accessibilityLiveRegion="polite" style={{ ...text, padding: 8 }}>{share.copied}</Text> : null}
      <View style={{ flex: 1, alignItems: 'center', backgroundColor: ink.card }}>
        {error ? <Text accessibilityRole="alert" style={{ ...text, padding: 24 }}>{error}</Text>
          : preview?.url ? <WebsitePreview interactive testID="content-preview-frame" embeddingOrigin={host.embeddingOrigin ?? host.apiBaseUrl} url={new URL(preview.url, host.apiBaseUrl).href} label={preview.title}
            maxWidth={viewport === 'mobile' ? MOBILE_WIDTH : undefined} />
          : doc && preview?.rows ? <ScrollView style={{ width: '100%', maxWidth: viewport === 'mobile' ? MOBILE_WIDTH : 768 }}
            contentContainerStyle={{ padding: 24 }}>
            <RowGroups doc={{ ...doc, rows: preview.rows, groups: undefined, row_style: undefined }} ink={ink} md={md} visible={() => true} reportError={host.reportError} valueFor={row => row.value}
              busy={false} go={openRow} press={row => { if (row.to) openRow(row.to) }} />
          </ScrollView> : !doc ? <ActivityIndicator style={{ margin: 32 }} /> : null}
      </View>
    </View>
  </PageSheet>
}
