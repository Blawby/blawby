import { uuid } from 'expo'
import { nativeApplicationVersion } from 'expo-application'
import Constants from 'expo-constants'
import { Platform } from 'react-native'
import { BROWSER_ERROR_PATH, EXPO_ERROR_PATHS, errorChainForTelemetry, type ExpoErrorReport } from '../../../shared/error-telemetry'
import { recordBrowserError } from '../../../shared/report-browser-error'
import { api } from './api'

export async function reportExpoError(error: unknown, context: ExpoErrorReport['context'], pathname = '/dashboard'): Promise<void> {
  const platform = Platform.OS
  const app_version = platform === 'web' ? Constants.expoConfig?.version : nativeApplicationVersion
  if (!app_version || (platform !== 'web' && platform !== 'ios' && platform !== 'android')) {
    throw new Error('Expo error reporting requires the application version and platform')
  }
  const path = platform === 'web' ? window.location.pathname : pathname
  const root = '/' + (path.split('/')[1] ?? '')
  const report = {
    event_id: uuid.v4(),
    source: 'app_error',
    page_path: EXPO_ERROR_PATHS.find(path => path === root) ?? '/',
    context,
    platform,
    app_version,
    error_chain: errorChainForTelemetry(error, 'expo'),
  } satisfies ExpoErrorReport
  if (platform === 'web') return recordBrowserError(report)
  const result = await api(BROWSER_ERROR_PATH, 'POST', report)
  if (!result || typeof result !== 'object' || Reflect.get(result, 'recorded') !== true || Reflect.get(result, 'event_id') !== report.event_id) {
    throw new Error('Expo error collection did not confirm the report')
  }
}
