import React from 'react'
import { WebView } from 'react-native-webview'

/** A tenant's website in a frame: a still thumbnail, or with `interactive` the page itself, scrolling and following its own links. */
export function WebsitePreview({ url, label, interactive, staticDocument, maxWidth }: { url: string; label?: string; embeddingOrigin: string; interactive?: boolean; staticDocument?: boolean; testID?: string; maxWidth?: number }) {
  const origin = new URL(url).origin
  return <WebView source={{ uri: url }} accessibilityLabel={label}
    originWhitelist={['*']}
    onShouldStartLoadWithRequest={request => {
      if (!/^https?:\/\//i.test(request.url)) return false
      return request.isTopFrame === false || new URL(request.url).origin === origin
    }}
    javaScriptEnabled={!staticDocument} scrollEnabled={interactive === true} setSupportMultipleWindows={false}
    // The web view draws inside its container, which takes the frame's width: a web page has no width of its own to centre by.
    containerStyle={{ flex: 1, width: '100%', maxWidth }} />
}
