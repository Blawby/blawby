import { withAppDelegate, type ConfigPlugin } from 'expo/config-plugins'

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

const anchor = '    return super.application(application, didFinishLaunchingWithOptions: launchOptions)'
// The app delegate keeps the handed-over delegate, so the scene's links, notification taps and quick actions keep reaching it.
const property = '  var reactNativeFactory: RCTReactNativeFactory?\n'

export const withEarlierAppScenes: ConfigPlugin = config => withAppDelegate(config, delegate => {
  if (delegate.modResults.language !== 'swift') throw new Error('The scene hand-over expects a Swift AppDelegate')
  const contents = delegate.modResults.contents
  if (contents.split(anchor).length !== 2) throw new Error('AppDelegate.swift no longer returns super.application(_:didFinishLaunchingWithOptions:) once')
  if (contents.split(property).length !== 2) throw new Error('AppDelegate.swift no longer declares reactNativeFactory once')
  delegate.modResults.contents = contents.replace(property, `${property}  var earlierAppSceneDelegate: SceneDelegate?\n`).replace(anchor, `    adoptEarlierAppScenes()\n${anchor}`) + adopt
  return delegate
})
