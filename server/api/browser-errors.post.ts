import { HTTPError, defineHandler } from 'nitro'
import { useNitroHooks } from 'nitro/app'
import { assertBodySize, readValidatedBody } from 'nitro/h3'
import { z } from 'zod'
import { BROWSER_ERROR_LIMITS, BROWSER_ERROR_SOURCES, ERROR_TELEMETRY_LIMITS, REQUEST_PATH, EXPO_ERROR_CONTEXTS, EXPO_ERROR_NAMES, EXPO_ERROR_PATHS, EXPO_ERROR_PLATFORMS, EXPO_ERROR_STACK, errorFromTelemetry, redactErrorText } from '~/shared/error-telemetry'
import { cloudflareEnv } from '~/server/utils/api-response'
import { getAuthSession } from '~/server/utils/auth'

const errorEntry = z.object({
  name: z.string().max(ERROR_TELEMETRY_LIMITS.name),
  message: z.string().max(ERROR_TELEMETRY_LIMITS.message),
  code: z.string().max(ERROR_TELEMETRY_LIMITS.code).optional(),
  status: z.number().int().min(100).max(599).optional(),
  stack: z.string().max(ERROR_TELEMETRY_LIMITS.stack).optional(),
  request_id: z.string().regex(/^[A-Za-z0-9-]{1,128}$/).optional(),
  ray_id: z.string().regex(/^[A-Za-z0-9-]{1,128}$/).optional(),
  request_path: z.string().regex(REQUEST_PATH).optional(),
}).strict()
const browserError = z.object({
  event_id: z.uuid(),
  source: z.enum(BROWSER_ERROR_SOURCES),
  page_path: z.string().max(BROWSER_ERROR_LIMITS.pagePath).regex(/^\/(?!\/)[^?#]*$/).refine(path => [...path].every(character => character.charCodeAt(0) >= 32)),
  context: z.string().max(BROWSER_ERROR_LIMITS.context).optional(),
  error_chain: z.array(errorEntry).min(1).max(ERROR_TELEMETRY_LIMITS.depth),
}).strict()

const expoError = browserError.extend({
  source: z.literal('app_error'),
  platform: z.enum(EXPO_ERROR_PLATFORMS),
  app_version: z.string().regex(/^\d{1,5}(?:\.\d{1,5}){0,2}$/).optional(),
  page_path: z.enum(EXPO_ERROR_PATHS),
  context: z.enum(EXPO_ERROR_CONTEXTS),
  diagnostic: z.object({
    kind: z.literal('image_load_failure'),
    surface: z.enum(['calendar', 'catalog']),
    resource_type: z.enum(['listing', 'catalog_row']),
    resource_id: z.string().min(1).max(128),
    reason: z.string().max(300),
  }).strict().optional(),
  error_chain: z.array(errorEntry.omit({ code: true }).extend({
    name: z.enum(EXPO_ERROR_NAMES),
    message: z.literal(''),
    stack: z.string().max(ERROR_TELEMETRY_LIMITS.stack).regex(EXPO_ERROR_STACK).optional(),
  })).min(1).max(ERROR_TELEMETRY_LIMITS.depth),
})

export default defineHandler(async (event) => {
  // A JSON body is what keeps another site's page from posting here: it needs a CORS preflight, which this route never answers.
  if (!event.req.headers.get('content-type')?.startsWith('application/json')) {
    throw new HTTPError({ statusCode: 415, statusMessage: 'Browser error reporting requires JSON' })
  }
  await assertBodySize(event, BROWSER_ERROR_LIMITS.bodyBytes)
  const report = await readValidatedBody(event, z.union([browserError, expoError]))
  const platform = 'platform' in report ? report.platform : undefined
  const native = platform === 'ios' || platform === 'android'
  if (native) {
    const session = await getAuthSession(event, cloudflareEnv(event))
    if (!session?.user.id || session.user.isAnonymous) {
      throw new HTTPError({ statusCode: 401, statusMessage: 'Expo error reporting requires a signed-in user' })
    }
  }
  // The apps report through their own requests, which carry their version; the web dashboard states its own.
  const hostVersion = native ? event.req.headers.get('x-blawby-app-version') : null
  const app_version = 'platform' in report ? hostVersion ?? report.app_version : undefined
  if ('platform' in report && (!app_version || (hostVersion && report.app_version))) {
    throw new HTTPError({ statusCode: 400, statusMessage: 'Expo error reporting requires one application version' })
  }
  event.context.clientError = {
    event_id: report.event_id,
    source: report.source,
    page_path: redactErrorText(report.page_path, BROWSER_ERROR_LIMITS.pagePath),
    ...(report.context ? { context: redactErrorText(report.context, BROWSER_ERROR_LIMITS.context) } : {}),
    ...('platform' in report ? { platform: report.platform, app_version } : {}),
    ...('diagnostic' in report && report.diagnostic ? { diagnostic: {
      ...report.diagnostic,
      resource_id: redactErrorText(report.diagnostic.resource_id, 128),
      reason: redactErrorText(report.diagnostic.reason, 300),
    } } : {}),
  }
  // Await Nitro's canonical hook so an accepted report has reached operational logs.
  await useNitroHooks().callHook('error', errorFromTelemetry(report.error_chain), { event, tags: [native ? 'native' : 'browser', report.source] })
  return { recorded: true, event_id: report.event_id }
})
