import { AndroidConfig, withAndroidManifest, withMainActivity, type ConfigPlugin } from 'expo/config-plugins'
import { mergeContents } from '@expo/config-plugins/build/utils/generateCode'

// React Native keeps the light or dark scheme it last heard of and hears of a change only through a running activity's configuration change.
// Back from the first screen finishes the activity while the app's JavaScript lives on, so the next activity reports its configuration.
const report = `  override fun onResume() {
    super.onResume()
    (application as com.facebook.react.ReactApplication).reactHost?.onConfigurationChanged(this)
  }
`

export const withAndroidActivity: ConfigPlugin = config => withMainActivity(withAndroidManifest(config, manifest => {
  // Android recreates an activity for a configuration change its manifest does not claim, and React Native's activity starts over from it, on the
  // first screen. Expo's template claims rotation and light/dark; a change of display size or font size is claimed here, and React Native lays out again.
  const activity = AndroidConfig.Manifest.getMainActivityOrThrow(manifest.modResults)
  const claimed = activity.$['android:configChanges']?.split('|') ?? []
  activity.$['android:configChanges'] = [...new Set([...claimed, 'density', 'fontScale'])].join('|')
  return manifest
}), activity => {
  if (activity.modResults.language !== 'kt') throw new Error('The theme report expects a Kotlin MainActivity')
  activity.modResults.contents = mergeContents({ src: activity.modResults.contents, newSrc: report, tag: 'report-configuration', comment: '//',
    anchor: /^\s*override fun getMainComponentName\(\): String = "main"$/, offset: 0 }).contents
  return activity
})
