import React from 'react'

export function WebsitePreview({ url, label, embeddingOrigin }: { url: string; label?: string; embeddingOrigin: string }) {
  const isolatedTenant = new URL(url).origin !== new URL(embeddingOrigin).origin
  return <iframe title={label} src={url} tabIndex={-1} sandbox={isolatedTenant ? 'allow-scripts allow-same-origin' : 'allow-scripts'} loading="lazy" referrerPolicy="no-referrer"
    style={{ border: 0, pointerEvents: 'none', width: '100%', height: '100%' }} />
}
