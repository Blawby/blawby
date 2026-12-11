import React from 'react'

/** A tenant's website in a frame: a still thumbnail, or with `interactive` the page itself, scrolling and following its own links. */
export function WebsitePreview({ url, label, embeddingOrigin, interactive, staticDocument, testID, maxWidth }: { url: string; label?: string; embeddingOrigin: string; interactive?: boolean; staticDocument?: boolean; testID?: string; maxWidth?: number }) {
  const isolatedTenant = new URL(url).origin !== new URL(embeddingOrigin).origin
  const sandbox = staticDocument ? 'allow-same-origin' : (isolatedTenant ? 'allow-scripts allow-same-origin' : 'allow-scripts') + (interactive ? ' allow-forms' : '')
  return <iframe title={label} src={url} tabIndex={interactive ? undefined : -1} sandbox={sandbox} loading="lazy" referrerPolicy="no-referrer" data-testid={testID}
    style={{ border: 0, pointerEvents: interactive ? 'auto' : 'none', width: '100%', height: '100%', maxWidth }} />
}
