import { withAppDelegate, type ConfigPlugin } from 'expo/config-plugins'

// The App Store update over Blawby's earlier SwiftUI app keeps that app's saved scene session, which names
// SwiftUI.AppSceneDelegate. iOS reconnects it with that delegate instead of asking for this app's configuration,
// so no window or React Native would start: a black screen on every launch. The scene is handed to this app's
// SceneDelegate as it connects; if UIKit already called the earlier delegate, this app starts in it the same way.
const adopt = `
extension AppDelegate {
  func adoptEarlierAppScenes() {
    NotificationCenter.default.addObserver(forName: UIScene.willConnectNotification, object: nil, queue: nil) { [weak self] note in
      guard let self, let scene = note.object as? UIWindowScene, !(scene.delegate is ExpoAppSceneDelegate) else { return }
      let delegate = SceneDelegate()
      self.earlierAppSceneDelegate = delegate
      scene.delegate = delegate
      DispatchQueue.main.async {
        guard delegate.window == nil, let factory = self.reactNativeFactory else { return }
        let window = UIWindow(windowScene: scene)
        delegate.window = window
        self.window = window
        factory.startReactNative(withModuleName: self.reactNativeFactoryModuleName, in: window, initialProperties: nil, launchOptions: nil)
      }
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
