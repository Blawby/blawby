import { uuid } from 'expo'
import Constants from 'expo-constants'
import { Platform } from 'react-native'
import { BROWSER_ERROR_PATH, confirmErrorReport, expoErrorReport, type ExpoErrorReport } from '../../../shared/error-telemetry'
import { recordBrowserError } from '../../../shared/report-browser-error'
import { api, isDepartedPageRead } from './api'

export async function reportExpoError(error: unknown, context: ExpoErrorReport['context'], pathname = '/dashboard'): Promise<void> {
  if (isDepartedPageRead(error)) return
  const platform = Platform.OS
  const report: ExpoErrorReport = expoErrorReport(error, context, { event_id: uuid.v4(), platform, path: platform === 'web' ? window.location.pathname : pathname })
  if (platform === 'web') {
    const app_version = Constants.expoConfig?.version
    if (!app_version) throw new Error('Expo error reporting requires the application version')
    report.app_version = app_version
    return recordBrowserError(report)
  }
  // The app's requests carry its version (requestInit).
  await api(BROWSER_ERROR_PATH, 'POST', { ...report }).then(result => confirmErrorReport(result, report.event_id)).then(undefined, (cause: unknown) => {
    const status = cause && typeof cause === 'object' && 'statusCode' in cause ? cause.statusCode : undefined
    console.error('Expo error report delivery failed', report.event_id, typeof status === 'number' ? status : 'transport')
  })
}
