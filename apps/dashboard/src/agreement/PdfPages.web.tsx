import React, { useCallback, useEffect, useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { message } from './common'
import type { PdfPagesProps } from './pdf'

type Pdfjs = typeof import('pdfjs-dist')

/** The PDF's pages drawn by pdf.js on canvases. The library is a separate file the host serves, read when a PDF is first shown. */
export function PdfPages({ source, pdfjs, only, scale = 1.5, maxWidth = 800, onCount, onError, overlay }: PdfPagesProps) {
  const [doc, setDoc] = useState<PDFDocumentProxy>()
  const count = useRef(onCount)
  const fail = useRef(onError)
  count.current = onCount
  fail.current = onError
  const report = useCallback((reason: string) => fail.current(reason), [])
  useEffect(() => {
    let live = true
    let task: PDFDocumentLoadingTask | undefined
    void (async () => {
      try {
        if (!pdfjs) throw new Error('This host does not serve pdf.js.')
        const library = await import(/* @vite-ignore */ pdfjs.module_url) as Pdfjs
        library.GlobalWorkerOptions.workerSrc = pdfjs.worker_url
        let data: Uint8Array
        if ('bytes' in source) data = source.bytes.slice()
        else {
          const response = await fetch(source.url, { credentials: 'include' })
          if (!response.ok) throw new Error(`The document could not be opened (${response.status}).`)
          data = new Uint8Array(await response.arrayBuffer())
        }
        task = library.getDocument({ data })
        const loaded = await task.promise
        if (!live) return
        setDoc(loaded)
        count.current?.(loaded.numPages)
      } catch (cause) { if (live) fail.current(message(cause)) }
    })()
    return () => { live = false; setDoc(undefined); void task?.destroy() }
  }, [source, pdfjs])
  if (!doc) return null
  const pages = only ? [only] : Array.from({ length: doc.numPages }, (_, index) => index + 1)
  return <>{pages.map(page => <PageCanvas key={page} doc={doc} page={page} scale={scale} maxWidth={maxWidth} onError={report} overlay={overlay} />)}</>
}

function PageCanvas({ doc, page, scale, maxWidth, onError, overlay }: { doc: PDFDocumentProxy; page: number; scale: number; maxWidth: number; onError(message: string): void; overlay?(page: number): React.ReactNode }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [ratio, setRatio] = useState(1.3)
  useEffect(() => {
    let live = true
    let task: RenderTask | undefined
    void (async () => {
      try {
        const current = await doc.getPage(page)
        if (!live || !canvas.current) return
        const viewport = current.getViewport({ scale })
        canvas.current.width = viewport.width
        canvas.current.height = viewport.height
        setRatio(viewport.height / viewport.width)
        task = current.render({ canvas: canvas.current, canvasContext: canvas.current.getContext('2d')!, viewport })
        await task.promise
      } catch (cause) {
        // A render cancelled because the page changed is how pdf.js stops; it is not a failure.
        if (live && !(cause instanceof Error && cause.name === 'RenderingCancelledException')) onError(message(cause))
      }
    })()
    return () => { live = false; task?.cancel() }
  }, [doc, page, scale, onError])
  return <View style={{ width: '100%', maxWidth, aspectRatio: 1 / ratio, alignSelf: 'center' }}>
    {React.createElement('canvas', { ref: canvas, style: { width: '100%', height: '100%', display: 'block', pointerEvents: 'none' } })}
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>{overlay?.(page)}</View>
  </View>
}
