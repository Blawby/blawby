import React from 'react'
import { WebView } from 'react-native-webview'

export function WebsitePreview({ url, label }: { url: string; label?: string; embeddingOrigin: string }) {
  const origin = new URL(url).origin
  return <WebView source={{ uri: url }} accessibilityLabel={label}
    originWhitelist={['*']}
    onShouldStartLoadWithRequest={request => {
      if (!/^https?:\/\//i.test(request.url)) return false
      return request.isTopFrame === false || new URL(request.url).origin === origin
    }}
    scrollEnabled={false} setSupportMultipleWindows={false} style={{ flex: 1 }} />
}
