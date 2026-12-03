import React from 'react'
import { WebView } from 'react-native-webview'

export function WebsitePreview({ url, label }: { url: string; label?: string; embeddingOrigin: string }) {
  const origin = new URL(url).origin
  return <WebView source={{ uri: url }} accessibilityLabel={label}
    onShouldStartLoadWithRequest={request => !request.isTopFrame || new URL(request.url).origin === origin}
    scrollEnabled={false} setSupportMultipleWindows={false} style={{ flex: 1 }} />
}
