import React, { useCallback, useMemo, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import PdfPage from './PdfPage.dom'
import { base64FromBytes, type PdfPagesProps } from './pdf'
import { errorFromTelemetry, type ErrorTelemetryEntry } from '../../../../shared/error-telemetry'

/** The PDF's pages, one pdf.js canvas each, with the overlay laid over each as a native view. */
export function PdfPages({ source, only, scale = 1.5, maxWidth = 800, onCount, failureLabel, reportError, onError, overlay }: PdfPagesProps) {
  const [pages, setPages] = useState(0)
  const reading = useMemo(() => 'bytes' in source ? { base64: base64FromBytes(source.bytes) } : { url: source.url }, [source])
  const counted = useCallback((count: number) => { setPages(count); onCount?.(count) }, [onCount])
  const shown = only ? [only] : Array.from({ length: Math.max(pages, 1) }, (_, index) => index + 1)
  return <>{shown.map(page => <Page key={page} reading={reading} page={page} scale={scale} maxWidth={maxWidth} overlay={overlay} onCount={counted} failureLabel={failureLabel} reportError={reportError} onError={onError} />)}</>
}

function Page({ reading, page, scale, maxWidth, onCount, failureLabel, reportError, onError, overlay }: Pick<PdfPagesProps, 'failureLabel' | 'reportError' | 'onError' | 'overlay'> & { reading: { base64: string } | { url: string }; page: number; scale: number; maxWidth: number; onCount(pages: number): void }) {
  const [ratio, setRatio] = useState(1.3)
  const loaded = useCallback(async (count: number, shape: number) => { setRatio(shape); onCount(count) }, [onCount])
  const failed = useCallback(async (reason: string, cause: ErrorTelemetryEntry[]) => {
    onError(reason)
    void reportError?.(errorFromTelemetry(cause), 'PDF viewer')
  }, [onError, reportError])
  return <View style={{ width: '100%', maxWidth, aspectRatio: 1 / ratio, alignSelf: 'center' }}>
    <PdfPage {...reading} page={page} scale={scale} failureLabel={failureLabel} onLoaded={loaded} onFailed={failed} dom={{ style: { width: '100%', height: '100%' }, scrollEnabled: false }} />
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>{overlay?.(page)}</View>
  </View>
}
