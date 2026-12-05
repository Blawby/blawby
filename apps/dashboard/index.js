import 'expo'
import { AppRegistry } from 'react-native'
import { NativeDashboard } from './src/NativeDashboard'

// The released native apps embed this bundle through Expo Brownfield and start this component.
AppRegistry.registerComponent('BlawbyDashboard', () => NativeDashboard)
// The standalone app starts expo-router.
import 'expo-router/entry'
