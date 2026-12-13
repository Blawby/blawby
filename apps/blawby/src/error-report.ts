import { uuid } from 'expo'
import { nativeApplicationVersion } from 'expo-application'
import Constants from 'expo-constants'
import { Platform } from 'react-native'
import { BROWSER_ERROR_PATH, confirmErrorReport, expoErrorReport, type ExpoErrorReport } from '../../../shared/error-telemetry'
import { recordBrowserError } from '../../../shared/report-browser-error'
import { api } from './api'

export async function reportExpoError(error: unknown, context: ExpoErrorReport['context'], pathname = '/dashboard'): Promise<void> {
  const platform = Platform.OS
  const app_version = platform === 'web' ? Constants.expoConfig?.version : nativeApplicationVersion
  if (!app_version) throw new Error('Expo error reporting requires the application version')
  const report = { ...expoErrorReport(error, context, { event_id: uuid.v4(), platform, path: platform === 'web' ? window.location.pathname : pathname }), app_version }
  if (platform === 'web') return recordBrowserError(report)
  await api(BROWSER_ERROR_PATH, 'POST', { ...report }).then(result => confirmErrorReport(result, report.event_id)).then(undefined, (cause: unknown) => {
    const status = cause && typeof cause === 'object' && 'statusCode' in cause ? cause.statusCode : undefined
    console.error('Expo error report delivery failed', report.event_id, typeof status === 'number' ? status : 'transport')
  })
}
