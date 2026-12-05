import type { ReactNode } from 'react'

/** A PDF to draw: its bytes held on the device, or the private link the server gave for it. */
export type PdfSource = { bytes: Uint8Array } | { url: string }

/** Where pdf.js is served from, as the host knows it. */
export interface PdfjsUrls { module_url: string; worker_url: string }

export interface PdfPagesProps {
  source: PdfSource
  pdfjs?: PdfjsUrls
  /** Draw this page alone; every page otherwise. */
  only?: number
  /** Draws a page larger than it shows, so zooming stays sharp. */
  scale?: number
  maxWidth?: number
  onCount?(pages: number): void
  onError(message: string): void
  /** What sits over a page, positioned in fractions of it. */
  overlay?(page: number): ReactNode
}

/** The bytes of a base64 string, as the template's PDF arrives. */
export function bytesFromBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export function base64FromBytes(bytes: Uint8Array): string {
  let binary = ''
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  return btoa(binary)
}
