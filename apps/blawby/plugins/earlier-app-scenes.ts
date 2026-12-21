import { withAppDelegate, type ConfigPlugin } from 'expo/config-plugins'
import { mergeContents } from '@expo/config-plugins/build/utils/generateCode'

// The App Store update over Blawby's earlier SwiftUI app keeps that app's saved scene session, which names
// SwiftUI.AppSceneDelegate. iOS reconnects it with that delegate instead of asking for this app's configuration,
// and an iPhone cannot discard the session. Before it connects, that delegate's connect call hands the scene to this
// app's SceneDelegate with the connection's options, so the link, web address or quick action that started the app
// reaches it as it would on a fresh install.
const adopt = `
extension AppDelegate {
  func adoptEarlierAppScenes() {
    let connect = #selector(UIWindowSceneDelegate.scene(_:willConnectTo:options:))
    let adopt: @convention(block) (AnyObject, UIScene, UISceneSession, UIScene.ConnectionOptions) -> Void = { [weak self] _, scene, session, options in
      let delegate = SceneDelegate()
      self?.earlierAppSceneDelegate = delegate
      scene.delegate = delegate
      delegate.scene(scene, willConnectTo: session, options: options)
    }
    for session in UIApplication.shared.openSessions {
      guard let earlier = session.configuration.delegateClass, !(earlier is ExpoAppSceneDelegate.Type) else { continue }
      class_replaceMethod(earlier, connect, imp_implementationWithBlock(adopt), "v@:@@@")
    }
  }
}
`

// Each part is a tagged section of the generated file, so prebuild over an existing ios folder replaces it rather than adding it twice.
const sections = [
  // The app delegate keeps the handed-over delegate, so the scene's links, notification taps and quick actions keep reaching it.
  { tag: 'earlier-app-scenes-property', newSrc: '  var earlierAppSceneDelegate: SceneDelegate?', anchor: /^\s*var reactNativeFactory: RCTReactNativeFactory\?$/, offset: 1 },
  { tag: 'earlier-app-scenes-call', newSrc: '    adoptEarlierAppScenes()', anchor: /^\s*return super\.application\(application, didFinishLaunchingWithOptions: launchOptions\)$/, offset: 0 },
  { tag: 'earlier-app-scenes-extension', newSrc: adopt, anchor: /^class ReactNativeDelegate: /, offset: 0 },
]

export const withEarlierAppScenes: ConfigPlugin = config => withAppDelegate(config, delegate => {
  if (delegate.modResults.language !== 'swift') throw new Error('The scene hand-over expects a Swift AppDelegate')
  delegate.modResults.contents = sections.reduce((src, section) => mergeContents({ src, comment: '//', ...section }).contents, delegate.modResults.contents)
  return delegate
})
