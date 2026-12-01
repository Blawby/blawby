import { JWT } from 'google-auth-library'
import { HTTPError } from 'nitro'
import { z } from 'zod'
import { ANDROID_PACKAGE_NAME } from '~/server/utils/app-version'

export interface FcmEnv {
  FCM_SERVICE_ACCOUNT?: string
}

const senders = new WeakMap<FcmEnv, JWT>()
const serviceAccount = z.object({
  type: z.literal('service_account'),
  project_id: z.string().min(1),
  client_email: z.email(),
  private_key: z.string().min(1),
})
const failure = z.object({
  error: z.object({
    status: z.string(),
    details: z.array(z.object({ '@type': z.string(), errorCode: z.string().optional() })).optional(),
  }),
})

function sender(env: FcmEnv): JWT {
  const existing = senders.get(env)
  if (existing) return existing
  if (!env.FCM_SERVICE_ACCOUNT) {
    throw new HTTPError({ statusCode: 503, message: 'The Firebase sender is not configured', data: { code: 'FCM_CONFIG_REQUIRED' } })
  }
  // Configuration errors are recorded on receipts. Keep credential JSON out of error messages.
  let account: z.infer<typeof serviceAccount>
  try {
    account = serviceAccount.parse(JSON.parse(env.FCM_SERVICE_ACCOUNT))
  } catch {
    throw new HTTPError({ statusCode: 503, message: 'Invalid Firebase service account configuration', data: { code: 'INVALID_FCM_CONFIG' } })
  }
  const client = new JWT({
    email: account.client_email,
    key: account.private_key,
    projectId: account.project_id,
    scopes: ['https://www.googleapis.com/auth/firebase.messaging'],
    transporterOptions: { fetchImplementation: fetch },
  })
  senders.set(env, client)
  return client
}

// Data-only delivery lets the app check the current account before posting a notification.
// Customer names, message text, and booking details are loaded by the authenticated app.
export async function sendFcm(env: FcmEnv, fid: string, destination: Record<string, string>) {
  const client = sender(env)
  const headers = await client.getRequestHeaders()
  headers.set('content-type', 'application/json')
  const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(client.projectId!)}/messages:send`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ message: {
      fid,
      data: { ...destination, title: 'Blawby', body: 'You have new activity in your workspace.' },
      android: { priority: 'HIGH', restricted_package_name: ANDROID_PACKAGE_NAME },
    } }),
  })
  const body: unknown = await response.json()
  if (response.ok) {
    return { status: 'sent' as const, providerMessageId: z.object({ name: z.string().min(1) }).parse(body).name }
  }
  const details = failure.safeParse(body).data?.error
  const code = details?.details?.find(detail => detail['@type'] === 'type.googleapis.com/google.firebase.fcm.v1.FcmError')?.errorCode
  return { status: 'failed' as const, error: `FCM ${response.status} ${code ?? details?.status ?? response.statusText}`, deviceGone: response.status === 404 && code === 'UNREGISTERED' }
}
