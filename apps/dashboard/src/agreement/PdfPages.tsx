import React, { useMemo, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { WebView } from 'react-native-webview'
import { message } from './common'
import { base64FromBytes, type PdfPagesProps, type PdfSource, type PdfjsUrls } from './pdf'

// A host that serves no pdf.js file reads the pinned release from its CDN.
const RELEASE = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.4.299/build'
const FALLBACK: PdfjsUrls = { module_url: `${RELEASE}/pdf.min.mjs`, worker_url: `${RELEASE}/pdf.worker.min.mjs` }

function html(source: PdfSource, page: number, urls: PdfjsUrls, scale: number) {
  const data = 'bytes' in source ? `{ data: Uint8Array.from(atob(${JSON.stringify(base64FromBytes(source.bytes))}), c => c.charCodeAt(0)) }` : `{ url: ${JSON.stringify(source.url)}, withCredentials: true }`
  return `<!doctype html><html><body style="margin:0"><canvas id="c" style="width:100%;display:block"></canvas><script type="module">
const post = value => window.ReactNativeWebView.postMessage(JSON.stringify(value))
try {
  const pdfjs = await import(${JSON.stringify(urls.module_url)})
  pdfjs.GlobalWorkerOptions.workerSrc = ${JSON.stringify(urls.worker_url)}
  const doc = await pdfjs.getDocument(${data}).promise
  const current = await doc.getPage(${page})
  const viewport = current.getViewport({ scale: ${scale} })
  const canvas = document.getElementById('c')
  canvas.width = viewport.width; canvas.height = viewport.height
  await current.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise
  post({ pages: doc.numPages, ratio: viewport.height / viewport.width })
} catch (cause) { post({ error: String(cause && cause.message || cause) }) }
</script></body></html>`
}

/** The PDF's pages drawn by pdf.js inside a web view, one per page, with the overlay laid over each as a native view. */
export function PdfPages({ source, pdfjs, only, scale = 1.5, maxWidth = 800, onCount, onError, overlay }: PdfPagesProps) {
  const [pages, setPages] = useState(0)
  const pagesShown = only ? [only] : Array.from({ length: Math.max(pages, 1) }, (_, index) => index + 1)
  return <>{pagesShown.map(page => <Page key={page} source={source} urls={pdfjs ?? FALLBACK} page={page} scale={scale} maxWidth={maxWidth} overlay={overlay} onError={onError}
    onCount={count => { setPages(count); onCount?.(count) }} />)}</>
}

function Page({ source, urls, page, scale, maxWidth, onCount, onError, overlay }: { source: PdfSource; urls: PdfjsUrls; page: number; scale: number; maxWidth: number; onCount(pages: number): void; onError(message: string): void; overlay?(page: number): React.ReactNode }) {
  const [ratio, setRatio] = useState(1.3)
  const document = useMemo(() => ({ html: html(source, page, urls, scale) }), [source, page, urls, scale])
  return <View style={{ width: '100%', maxWidth, aspectRatio: 1 / ratio, alignSelf: 'center' }}>
    <WebView originWhitelist={['*']} scrollEnabled={false} source={document} style={{ flex: 1, backgroundColor: 'transparent' }}
      onError={event => onError(event.nativeEvent.description)}
      onMessage={event => {
        try {
          const reading = JSON.parse(event.nativeEvent.data) as { pages?: number; ratio?: number; error?: string }
          if (reading.error) onError(reading.error)
          else if (typeof reading.pages === 'number' && typeof reading.ratio === 'number') { setRatio(reading.ratio); onCount(reading.pages) }
        } catch (cause) { onError(message(cause)) }
      }} />
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>{overlay?.(page)}</View>
  </View>
}
