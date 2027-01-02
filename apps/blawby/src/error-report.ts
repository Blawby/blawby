import { uuid } from 'expo'
import Constants from 'expo-constants'
import { Platform } from 'react-native'
import { BROWSER_ERROR_PATH, confirmErrorReport, expoErrorReport, type ExpoErrorDiagnostic, type ExpoErrorReport } from '../../../shared/error-telemetry'
import { recordBrowserError } from '../../../shared/report-browser-error'
import { api } from './api'

export async function reportExpoError(error: unknown, context: ExpoErrorReport['context'], pathname = '/dashboard', diagnostic?: ExpoErrorDiagnostic): Promise<void> {
  const platform = Platform.OS
  const report: ExpoErrorReport = expoErrorReport(error, context, { event_id: uuid.v4(), platform, path: platform === 'web' ? window.location.pathname : pathname }, diagnostic)
  if (platform === 'web') {
    const app_version = Constants.expoConfig?.version
    if (!app_version) throw new Error('Expo error reporting requires the application version')
    report.app_version = app_version
    return recordBrowserError(report)
  }
  // The app's requests carry its version (requestInit).
  const result = await api(BROWSER_ERROR_PATH, 'POST', { ...report })
  confirmErrorReport(result, report.event_id)
}
