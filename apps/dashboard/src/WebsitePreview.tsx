import React from 'react'
import { WebView } from 'react-native-webview'

export function WebsitePreview({ url, label }: { url: string; label?: string }) {
  return <WebView source={{ uri: url }} accessibilityLabel={label} javaScriptEnabled={false}
    scrollEnabled={false} setSupportMultipleWindows={false} style={{ flex: 1 }} />
}
