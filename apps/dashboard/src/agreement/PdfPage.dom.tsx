'use dom'
import { useEffect, useRef } from 'react'
import type { DOMProps } from 'expo/dom'
import type { PDFDocumentLoadingTask, RenderTask } from 'pdfjs-dist'
import { errorChainForTelemetry, type ErrorTelemetryEntry } from '../../../../shared/error-telemetry'
import { networkFetch } from '../network'

/**
 * One page of a PDF drawn by pdf.js. An Expo DOM component: the same code runs in the page on web and inside a web view on iOS and Android,
 * so there is one pdf.js implementation. The document is read as the bytes the device holds (base64) or the private link the server gave.
 */
export default function PdfPage({ base64, url, page, scale, failureLabel, onLoaded, onFailed }: {
  base64?: string
  url?: string
  page: number
  scale: number
  failureLabel: string
  onLoaded(pages: number, ratio: number): Promise<void>
  onFailed(reason: string, cause: ErrorTelemetryEntry[]): Promise<void>
  dom?: DOMProps
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let live = true
    let loading: PDFDocumentLoadingTask | undefined
    let rendering: RenderTask | undefined
    void (async () => {
      try {
        // pdf.js is evaluated when a page is first drawn, not when the bundle loads: the Worker reads this bundle too and its startup budget cannot carry it.
        const { getDocument } = await import('./pdfjs')
        if (!live) return
        let data: Uint8Array
        if (base64 !== undefined) data = Uint8Array.from(atob(base64), character => character.charCodeAt(0))
        else {
          const response = await networkFetch(url!, { credentials: 'include' })
          if (!response.ok) throw response
          data = new Uint8Array(await response.arrayBuffer())
        }
        if (!live) return
        loading = getDocument({ data })
        const document = await loading.promise
        const current = await document.getPage(page)
        if (!live || !canvas.current) return
        const viewport = current.getViewport({ scale })
        canvas.current.width = viewport.width
        canvas.current.height = viewport.height
        rendering = current.render({ canvas: canvas.current, canvasContext: canvas.current.getContext('2d')!, viewport })
        await rendering.promise
        if (live) await onLoaded(document.numPages, viewport.height / viewport.width)
      } catch (cause) {
        // A render cancelled because the page changed is how pdf.js stops; it is not a failure.
        if (live && !(cause instanceof Error && cause.name === 'RenderingCancelledException')) {
          await onFailed(failureLabel, errorChainForTelemetry(cause, 'expo'))
        }
      }
    })()
    return () => { live = false; rendering?.cancel(); void loading?.destroy() }
  }, [base64, url, page, scale, failureLabel, onLoaded, onFailed])
  return <canvas ref={canvas} style={{ width: '100%', height: '100%', display: 'block', pointerEvents: 'none' }} />
}
