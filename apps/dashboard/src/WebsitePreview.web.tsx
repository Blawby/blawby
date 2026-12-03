import React from 'react'

export function WebsitePreview({ url, label }: { url: string; label?: string }) {
  const isolatedTenant = new URL(url).origin !== window.location.origin
  return <iframe title={label} src={url} sandbox={isolatedTenant ? 'allow-scripts allow-same-origin' : 'allow-scripts'} loading="lazy" referrerPolicy="no-referrer"
    style={{ border: 0, pointerEvents: 'none', width: '100%', height: '100%' }} />
}
