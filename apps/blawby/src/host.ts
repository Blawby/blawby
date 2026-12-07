import { AppState, Linking, Platform, Share } from 'react-native'
import { getIosPushNotificationServiceEnvironmentAsync } from 'expo-application'
import { getLocales } from 'expo-localization'
import * as Notifications from 'expo-notifications'
import * as SecureStore from 'expo-secure-store'
import * as DocumentPicker from 'expo-document-picker'
import * as ImagePicker from 'expo-image-picker'
import * as WebBrowser from 'expo-web-browser'
import * as Clipboard from 'expo-clipboard'
import * as Sharing from 'expo-sharing'
import { File, Paths } from 'expo-file-system'
import { router, type Href } from 'expo-router'
import { apiPath, type DashboardHost, type DeviceSnapshot, type PickedPhoto } from '@blawby/dashboard/host'
import { classifyStripePlanChange } from '../../../shared/stripe-ga4'
import { MEMBER_BUSY_SCOPES } from '../../../shared/member-scheduling'
import { apiBaseUrl, authClient } from './auth'
import { storefrontCountry } from '../modules/storefront'

const dismissedKey = 'blawby.notifications.dismissed'
const registeredKey = 'blawby.notifications.registered'

/** The device's languages, most preferred first; the server picks the app language from them. */
export function acceptLanguage() {
  return getLocales().map(locale => locale.languageTag).join(', ')
}

/** The iPhone's App Store storefront, named on each request: billing offers a purchase outside the App Store only where Apple allows it. */
const storefront = Platform.OS === 'ios' ? storefrontCountry() : undefined

async function respond(path: string, method: string, body: BodyInit | undefined, json: boolean, accept: string, signal?: AbortSignal) {
  const response = await fetch(apiBaseUrl + apiPath(path, apiBaseUrl), {
    method, signal, credentials: 'omit', body,
    // The app speaks for the platform it signs in to, as a page there does: requests that move money or speak for the business check that origin.
    headers: {
      accept, 'accept-language': acceptLanguage(), cookie: await authClient.getCookie(), origin: new URL(apiBaseUrl).origin,
      ...(storefront && { 'x-blawby-storefront': await storefront ?? '' }),
      ...(json && { 'content-type': 'application/json' }),
    },
  })
  if (!response.ok) {
    const failure = Object.assign(new Error(response.statusText || `HTTP ${response.status}`), { statusCode: response.status })
    if (response.headers.get('content-type')?.includes('application/json')) {
      const value: unknown = await response.json()
      if (typeof value === 'object' && value && 'message' in value && typeof value.message === 'string') failure.message = value.message
      // The body stays on the failure: a refusal can name where the reader goes next.
      Object.assign(failure, { data: value })
    }
    throw failure
  }
  return response
}

async function send(path: string, method: string, body: BodyInit | undefined, json: boolean, signal?: AbortSignal): Promise<unknown> {
  const response = await respond(path, method, body, json, 'application/json', signal)
  return response.status === 204 ? null : await response.json() as unknown
}

export const api = (path: string, method = 'GET', body?: Record<string, unknown>, signal?: AbortSignal) =>
  send(path, method, body && JSON.stringify(body), Boolean(body), signal)

const devices = new Set<() => void>()

/** What names this device to the push endpoint: an APNs token, or a Firebase installation ID. */
interface Registration { device: { token: string } | { kind: 'fcm'; fid: string }; session_id: string }

async function sessionId() {
  const { data, error } = await authClient.getSession()
  if (error) throw new Error(error.message)
  if (!data) throw new Error('Sign in to manage notifications')
  return data.session.id
}

/** This device's server registration, only while it belongs to the session that made it. */
async function registration(): Promise<Registration | null> {
  const stored = await SecureStore.getItemAsync(registeredKey)
  if (!stored) return null
  const value = JSON.parse(stored) as Registration
  return value.session_id === await sessionId() ? value : null
}

async function snapshot(): Promise<DeviceSnapshot> {
  const [permission, dismissed, registered] = await Promise.all([
    Notifications.getPermissionsAsync(), SecureStore.getItemAsync(dismissedKey), registration(),
  ])
  const status = permission.granted ? (registered ? 'on' : 'off') : permission.canAskAgain ? 'off' : 'permission_denied'
  return { status, dismissed: dismissed === 'true', registered: registered !== null }
}

async function register() {
  const permission = await Notifications.requestPermissionsAsync()
  if (!permission.granted) return
  const token = await Notifications.getDevicePushTokenAsync()
  if (token.type === 'ios') {
    // The provisioning profile's aps-environment decides which APNs gateway accepts this token;
    // the simulator has no profile and registers with the sandbox.
    const environment = await getIosPushNotificationServiceEnvironmentAsync() === 'production' ? 'production' : 'sandbox'
    await api('/api/dashboard/devices', 'POST', { token: token.data, environment })
    await SecureStore.setItemAsync(registeredKey, JSON.stringify({ device: { token: token.data }, session_id: await sessionId() } satisfies Registration))
    return
  }
  // An FCM registration token is `<Firebase installation ID>:<secret>`; the installation ID is what the server addresses the device by.
  const fid = String(token.data).split(':')[0]!
  await api('/api/dashboard/devices', 'POST', { kind: 'fcm', fid })
  await SecureStore.setItemAsync(registeredKey, JSON.stringify({ device: { kind: 'fcm', fid }, session_id: await sessionId() } satisfies Registration))
}

async function unregister() {
  const registered = await registration()
  if (!registered) return
  await api('/api/dashboard/devices', 'DELETE', registered.device)
  await SecureStore.deleteItemAsync(registeredKey)
}

interface Picked { uri: string; name: string; type: string }

/** The device's chooser for a photo or a PDF; nothing chosen resolves undefined. */
async function pick(kind: 'image' | 'pdf', maxBytes: number): Promise<Picked | undefined> {
  const label = kind === 'pdf' ? 'PDFs' : 'Images'
  const limit = `${label} must be ${maxBytes / 1024 / 1024}MB or smaller.`
  if (kind === 'pdf') {
    const result = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true })
    const asset = result.assets?.[0]
    if (result.canceled || !asset) return undefined
    if (asset.size !== undefined && asset.size > maxBytes) throw new Error(limit)
    return { uri: asset.uri, name: asset.name, type: 'application/pdf' }
  }
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.8 })
  const asset = result.assets?.[0]
  if (result.canceled || !asset) return undefined
  if (asset.fileSize !== undefined && asset.fileSize > maxBytes) throw new Error(limit)
  return { uri: asset.uri, name: asset.fileName ?? 'photo.jpg', type: asset.mimeType ?? 'image/jpeg' }
}

const part = (file: Picked) => ({ uri: file.uri, name: file.name, type: file.type }) as unknown as Blob

/** The host of one dashboard route: the shared device and account adapters, and the navigation that route's screen asks for. */
export function createHost(context: { org: string | null; path: string; query: Record<string, string> }): DashboardHost {
  const open = (to: string, replace = false) => {
    if (replace) router.replace(to as Href)
    else router.push(to as Href)
  }
  const organizationId = async () => {
    if (!context.org) throw new Error('Organization context is unavailable')
    return (await authClient.organization.getFullOrganization({ query: { organizationSlug: context.org } }, { throw: true })).id
  }
  /** Stripe's hosted page in an auth session, which ends when Stripe returns to the app's scheme; a plan change Better Auth applied without Stripe returns at once. */
  const hosted = async (url: string | null | undefined) => {
    if (!url) throw new Error('Blawby returned no billing destination.')
    if (url.startsWith('blawby://')) return
    if (!url.startsWith('https://')) throw new Error('Blawby returned an invalid billing destination.')
    await WebBrowser.openAuthSessionAsync(url, 'blawby://billing/return')
  }
  const suggestedRepliesKey = () => {
    if (!context.org) throw new Error('Organization context is unavailable')
    return `blawby.suggested_replies.${context.org}`
  }
  const callback = context.path + (Object.keys(context.query).length ? '?' + new URLSearchParams(context.query) : '')
  const link = (provider: string, scopes: readonly string[], additionalParams: Record<string, string> | undefined, returnPath: string, loginHint?: string) =>
    authClient.linkSocial({ provider, scopes: [...scopes], callbackURL: returnPath, errorCallbackURL: returnPath, additionalParams, loginHint }, { throw: true })
  return {
    apiBaseUrl,
    request: api,
    // Expo Router pops to `to` when the reader came from it and puts it in this screen's place otherwise.
    async dismiss(to) {
      if (!to.startsWith('/dashboard/')) throw new Error('Invalid dashboard destination')
      router.dismissTo(to as Href)
    },
    async openRoute(action) {
      if (action.presentation === 'external') {
        const url = new URL(action.to, apiBaseUrl)
        if (url.protocol !== 'https:') throw new Error('Invalid destination')
        await WebBrowser.openBrowserAsync(url.href)
        return
      }
      if (!action.to.startsWith('/dashboard/')) throw new Error('Invalid dashboard destination')
      open(action.to, action.replace)
    },
    async selectCalendarMode(mode, date) {
      if (mode === 'all_homes' || !context.org) return
      const org = encodeURIComponent(context.org)
      if (mode === 'homes') {
        open(`/dashboard/${org}/products?` + new URLSearchParams({ kind: 'stay', ...context.query.location_id && { location_id: context.query.location_id } }), false)
        return
      }
      const view = mode === 'bookings' ? 'list' : mode === 'availability' ? 'month' : 'places'
      open(`/dashboard/${org}/calendar?` + new URLSearchParams({ ...context.query.location_id && { location_id: context.query.location_id }, view, ...(view === 'places' ? { from: date } : { month: date.slice(0, 7) }) }), true)
    },
    async device(command) {
      if (command === 'enableNotifications') await register()
      else if (command === 'disableNotifications') await unregister()
      else if (command === 'dismissNotifications') await SecureStore.setItemAsync(dismissedKey, 'true')
      else if (command === 'openSettings') await Linking.openSettings()
      const value = await snapshot()
      if (command !== 'notificationState') devices.forEach(fn => fn())
      return value
    },
    async upload(path, field, maxBytes, accept = 'image', fields = {}) {
      const file = await pick(accept, maxBytes)
      if (!file) return undefined
      const body = new FormData()
      body.append(field, part(file))
      for (const [key, value] of Object.entries(fields)) body.append(key, value)
      return await send(path, 'POST', body, false)
    },
    photos: {
      async pick(maxBytes) {
        const file = await pick('image', maxBytes)
        return file && { name: file.name, preview: file.uri, file } satisfies PickedPhoto
      },
      post(path, fields, files) {
        const body = new FormData()
        for (const [key, value] of Object.entries(fields)) body.append(key, value)
        for (const [field, photo] of files) body.append(field, part(photo.file as Picked))
        return send(path, 'POST', body, false)
      },
    },
    pdf: {
      async pick(maxBytes) {
        const file = await pick('pdf', maxBytes)
        return file && { name: file.name, bytes: new Uint8Array(await (await fetch(file.uri)).arrayBuffer()) }
      },
      post(path, file, fields) {
        const body = new FormData()
        body.append('file', new Blob([file.bytes.slice()], { type: 'application/pdf' }), file.name)
        for (const [key, value] of Object.entries(fields)) body.append(key, value)
        return send(path, 'POST', body, false)
      },
    },
    async openHostedPage(url, returnUrl) {
      if (!url.startsWith('https://')) throw new Error('Invalid destination')
      await WebBrowser.openAuthSessionAsync(url, returnUrl)
    },
    clipboard: { write: async text => { await Clipboard.setStringAsync(text) } },
    // The file is written to the cache and handed to the share sheet, where the reader saves or sends it.
    async download(filename, source) {
      const text = 'text' in source ? source.text : await (await respond(source.path, 'GET', undefined, false, 'text/csv')).text()
      const file = new File(Paths.cache, filename)
      file.create({ overwrite: true })
      await file.write(text)
      await Sharing.shareAsync(file.uri, { mimeType: 'text/csv', UTI: 'public.comma-separated-values-text', dialogTitle: filename })
    },
    // Kept per workspace on this device, on until the reader turns it off.
    suggestedReplies: {
      read: () => SecureStore.getItem(suggestedRepliesKey()) !== 'false',
      write: value => SecureStore.setItem(suggestedRepliesKey(), String(value)),
    },
    async printItinerary(itinerary) {
      const when = itinerary.schedule.unit === 'nights'
        ? `${itinerary.schedule.check_in_date} – ${itinerary.schedule.check_out_date}`
        : `${itinerary.schedule.starts_at} – ${itinerary.schedule.ends_at}`
      const lines = [itinerary.title, itinerary.organization_name, when, itinerary.address, itinerary.confirmation_code,
        ...itinerary.paid.map(paid => `${(paid.amount / 100).toFixed(2)} ${paid.currency.toUpperCase()}`), itinerary.house_manual, ...itinerary.house_rules ?? []]
      await Share.share({ title: itinerary.title, message: lines.filter(Boolean).join('\n') })
    },
    account: {
      signOut: async () => { await authClient.signOut(undefined, { throw: true }) },
      deleteAccount: async password => { await authClient.deleteUser(password ? { password } : {}, { throw: true }) },
      deleteWorkspace: async organizationId => { await authClient.organization.delete({ organizationId }, { throw: true }) },
      refreshSession: async () => {
        const { error } = await authClient.getSession({ query: { disableCookieCache: true } })
        if (error) throw new Error(error.message || 'Your session could not be refreshed.')
      },
      revokeSession: async token => { await authClient.revokeSession({ token }, { throw: true }) },
      linkProvider: async (provider, returnPath) => { await link(provider, [], undefined, returnPath) },
      connectIntegration: async (provider, scopes, params, returnPath) => { await link(provider, scopes, params, returnPath) },
      connectCalendar: async linkedAccountId => {
        let loginHint: string | undefined
        if (linkedAccountId) {
          const { data, error } = await authClient.listAccounts()
          if (error) throw new Error(error.message || 'Your linked accounts could not be read.')
          loginHint = data?.find(account => account.id === linkedAccountId && account.providerId === 'google')?.accountId
          if (!loginHint) throw new Error('The selected account is no longer linked. Connect that account again in Account settings.')
        }
        await link('google', MEMBER_BUSY_SCOPES, { access_type: 'offline', prompt: 'consent select_account' }, callback, loginHint)
      },
      impersonate: async (userId, organizationId) => {
        await authClient.admin.impersonateUser({ userId }, { throw: true })
        if (!organizationId) { router.replace('/dashboard/account'); return }
        const active = await authClient.organization.setActive({ organizationId })
        if (active.error || !active.data) {
          await authClient.admin.stopImpersonating({}, { throw: true })
          throw new Error(active.error?.message ?? 'This person cannot open that organization.')
        }
        router.replace(`/dashboard/${encodeURIComponent(active.data.slug)}` as Href)
      },
      stopImpersonating: async () => {
        await authClient.admin.stopImpersonating({}, { throw: true })
        router.replace('/')
      },
      reauthenticate: async () => { await authClient.signOut(undefined, { throw: true }) },
      authorize: async (url, redirect) => {
        const result = await WebBrowser.openAuthSessionAsync(url, redirect, { preferEphemeralSession: true })
        return result.type === 'success' ? result.url : undefined
      },
      navigate: async to => {
        if (/^https?:/.test(to)) await WebBrowser.openBrowserAsync(to)
        else open(to)
      },
      image: () => authClient.$store.atoms.session?.get().data?.user?.image ?? null,
      switchWorkspace: async (organizationId, to) => {
        if (organizationId) await authClient.organization.setActive({ organizationId }, { throw: true })
        open(to)
      },
      enterOrganization: async (organizationId, target) => {
        const active = await authClient.organization.setActive({ organizationId }, { throw: true })
        open(target.redirect ?? `/dashboard/${encodeURIComponent(active.slug)}`)
      },
    },
    billing: {
      // Better Auth Stripe, as the released iOS app uses it: the hosted page opens in an auth session that returns to blawby://billing/<outcome>.
      async startCheckout(plan) {
        const referenceId = await organizationId()
        const current = (await authClient.subscription.list({ query: { referenceId, customerType: 'organization' } }, { throw: true }))
          .find(subscription => subscription.status === 'active' || subscription.status === 'trialing')
        const action = classifyStripePlanChange(current?.plan, plan, Boolean(current))
        if (!action) throw new Error('The selected plan is already active')
        const back = (outcome: string) => `blawby://billing/${outcome}`
        if (action === 'downgrade' && plan === 'free') {
          if (!current) throw new Error('No active subscription to cancel')
          await hosted((await authClient.subscription.cancel({ referenceId, subscriptionId: current.id, customerType: 'organization', returnUrl: back('return'), disableRedirect: true }, { throw: true })).url)
          return
        }
        const result = await authClient.subscription.upgrade({
          plan, referenceId, customerType: 'organization', ...current && { subscriptionId: current.id }, ...action === 'downgrade' && { scheduleAtPeriodEnd: true },
          successUrl: back('success'), cancelUrl: back('cancel'), returnUrl: back('return'), disableRedirect: true,
        }, { throw: true })
        await hosted(result.url)
      },
      async restoreSubscription() {
        await authClient.subscription.restore({ referenceId: await organizationId(), customerType: 'organization' }, { throw: true })
      },
      async openBillingPortal() {
        await hosted((await authClient.subscription.billingPortal({ referenceId: await organizationId(), customerType: 'organization', returnUrl: 'blawby://billing/return', disableRedirect: true }, { throw: true })).url)
      },
    },
    subscribeRefresh(fn) {
      const subscription = AppState.addEventListener('change', state => { if (state === 'active') fn() })
      return () => subscription.remove()
    },
    subscribeDevice(fn) {
      devices.add(fn)
      // Permission can change in Settings while the app is in the background.
      const subscription = AppState.addEventListener('change', state => { if (state === 'active') fn() })
      return () => { devices.delete(fn); subscription.remove() }
    },
  }
}
