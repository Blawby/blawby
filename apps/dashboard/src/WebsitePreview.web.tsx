import React from 'react'

export function WebsitePreview({ url, label }: { url: string; label?: string }) {
  return <iframe title={label} src={url} sandbox="" loading="lazy" referrerPolicy="no-referrer"
    style={{ border: 0, pointerEvents: 'none', width: '100%', height: '100%' }} />
}
