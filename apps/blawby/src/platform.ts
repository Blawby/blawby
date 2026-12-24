import * as Location from 'expo-location'
// Hermes has no Intl.ListFormat or Intl.DisplayNames (nor the Intl.Locale they are built on); formatjs supplies them, with the list words and
// region, language and currency names of every catalog language.
import '@formatjs/intl-getcanonicallocales/polyfill.js'
import '@formatjs/intl-locale/polyfill.js'
import '@formatjs/intl-listformat/polyfill.js'
import '@formatjs/intl-listformat/locale-data/en.js'
import '@formatjs/intl-listformat/locale-data/de.js'
import '@formatjs/intl-listformat/locale-data/es.js'
import '@formatjs/intl-listformat/locale-data/fr.js'
import '@formatjs/intl-listformat/locale-data/it.js'
import '@formatjs/intl-listformat/locale-data/ja.js'
import '@formatjs/intl-listformat/locale-data/ko.js'
import '@formatjs/intl-listformat/locale-data/th.js'
import '@formatjs/intl-listformat/locale-data/vi.js'
import '@formatjs/intl-listformat/locale-data/zh-Hans.js'
import '@formatjs/intl-listformat/locale-data/zh-Hant.js'
import '@formatjs/intl-displaynames/polyfill.js'
import '@formatjs/intl-displaynames/locale-data/en.js'
import '@formatjs/intl-displaynames/locale-data/de.js'
import '@formatjs/intl-displaynames/locale-data/es.js'
import '@formatjs/intl-displaynames/locale-data/fr.js'
import '@formatjs/intl-displaynames/locale-data/it.js'
import '@formatjs/intl-displaynames/locale-data/ja.js'
import '@formatjs/intl-displaynames/locale-data/ko.js'
import '@formatjs/intl-displaynames/locale-data/th.js'
import '@formatjs/intl-displaynames/locale-data/vi.js'
import '@formatjs/intl-displaynames/locale-data/zh-Hans.js'
import '@formatjs/intl-displaynames/locale-data/zh-Hant.js'
import { useEffect, useSyncExternalStore } from 'react'
import { AppState, Linking, Platform as System, Share, useColorScheme } from 'react-native'
import * as Network from 'expo-network'
import { ApplicationReleaseType, getIosApplicationReleaseTypeAsync, getIosPushNotificationServiceEnvironmentAsync } from 'expo-application'
import * as Notifications from 'expo-notifications'
import { reportExpoError } from './error-report'
import * as SecureStore from 'expo-secure-store'
import * as DocumentPicker from 'expo-document-picker'
import { File } from 'expo-file-system'
import * as ImagePicker from 'expo-image-picker'
import * as WebBrowser from 'expo-web-browser'
import type { Href } from 'expo-router'
import { router } from 'expo-router/build/imperative-api'
import { Said, type DeviceSnapshot } from '@blawby/dashboard/host'
import type { UploadLimit } from '../../../shared/catalog-screen'
import { checkoutPaid, classifyStripePlanChange } from '../../../shared/stripe-ga4'
import { api } from './api'
import { apiBaseUrl, authClient, requestInit } from './auth'
import { createLive, createRealtime } from './realtime'
import { createUnread } from './unread'
import type { Platform } from './host'

const dismissedKey = 'blawby.notifications.dismissed'
const registeredKey = 'blawby.notifications.registered'
const devices = new Set<() => void>()

// SecureStore permits ASCII letters and digits, periods, hyphens, and underscores. Reserve periods for scope boundaries.
const secureStoreScope = (id: string) => id.replace(/[^A-Za-z0-9-]/g, character => '_' + character.charCodeAt(0).toString(16).padStart(4, '0'))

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
    Notifications.getPermissionsAsync().catch(cause => {
      void reportExpoError(cause, 'Check browser notifications')
      return 'check_failed' as const
    }), SecureStore.getItemAsync(dismissedKey), registration(),
  ])
  const status = permission === 'check_failed' ? permission : permission.granted ? (registered ? 'on' : 'off') : permission.canAskAgain ? 'off' : 'permission_denied'
  return { status, dismissed: dismissed === 'true', registered: registered !== null }
}

async function register() {
  // Android 13 and later asks for notification permission only once the app has a channel to post to.
  if (System.OS === 'android') await Notifications.setNotificationChannelAsync('default', { name: 'Blawby', importance: Notifications.AndroidImportance.DEFAULT })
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

/** Stripe's hosted page in an auth session, which ends when Stripe returns to the app's scheme; a plan change Better Auth applied without Stripe returns at once. */
async function hosted(url: string | null | undefined): Promise<string | undefined> {
  if (!url) throw new Error('Blawby returned no billing destination.')
  if (url.startsWith('blawby://')) return url
  if (!url.startsWith('https://')) throw new Error('Blawby returned an invalid billing destination.')
  // Stripe returns to blawby://billing/{success,cancel,return}; Android ends the session only on an address that starts with this one.
  const result = await WebBrowser.openAuthSessionAsync(url, 'blawby://billing/')
  return result.type === 'success' ? result.url : undefined
}

/** The iOS and Android device: its pickers, push registration, share sheet and Stripe's hosted pages in an auth session. */
/** Whether the internet is reachable: a network the device joined but that reaches nothing is offline. */
const reachable = (state: Network.NetworkState) => Boolean(state.isConnected && state.isInternetReachable !== false)

let organizationId: string | null = null
let online = true
Network.addNetworkStateListener(state => { online = reachable(state) })
const realtime = createRealtime(() => organizationId, {
  // The app sends the session a browser's handshake carries by itself.
  async open(path) {
    const { headers } = await requestInit()
    // React Native's own constructor takes headers; the types here are the browser's.
    const NativeSocket = WebSocket as unknown as new (url: string, protocols: undefined, options: { headers: Record<string, string> }) => WebSocket
    return new NativeSocket(new URL(apiBaseUrl).origin.replace(/^http/, 'ws') + path, undefined, { headers })
  },
  online: () => online,
  hidden: () => AppState.currentState === 'background',
  watch(on) {
    const network = Network.addNetworkStateListener(state => { if (reachable(state)) on.online(); else on.offline() })
    const app = AppState.addEventListener('change', on.visibility)
    return () => { network.remove(); app.remove() }
  },
})
const live = createLive(realtime, (fn) => {
  const app = AppState.addEventListener('change', state => { if (state === 'active') fn() })
  // Back online, the screen reads again rather than keeping the failure it met offline.
  let was: boolean | undefined
  const network = Network.addNetworkStateListener(state => { const now = reachable(state); if (now && was === false) fn(); was = now })
  return () => { app.remove(); network.remove() }
})
const unread = createUnread(realtime, path => api(path), null)

function pickedFile(file: { uri: string; name?: string | null; type?: string | null }) {
  const part = new File(file.uri)
  const name = file.name ?? part.name
  // Expo fetch reads this file's bytes and uses the picker's metadata instead of the cache filename.
  Object.defineProperties(part, { name: { value: name }, type: { value: file.type ?? part.type } })
  return { name, preview: file.uri, part, bytes: () => part.bytes() }
}

function pickedImages(result: ImagePicker.ImagePickerResult, limit: UploadLimit) {
  if (result.canceled) return { files: [], refused: [] }
  const files = [], refused = []
  for (const asset of result.assets) {
    const file = pickedFile({ uri: asset.uri, name: asset.fileName, type: asset.mimeType })
    if ((asset.fileSize ?? file.part.size) > limit.max_bytes) refused.push(asset.fileName ? `${asset.fileName}: ${limit.too_large_label}` : limit.too_large_label)
    else files.push(file)
  }
  return { files, refused }
}

export const platform: Platform = {
  async currentLocation() {
    const permission = await Location.requestForegroundPermissionsAsync()
    if (!permission.granted) return null
    const { coords } = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High })
    return { latitude: coords.latitude, longitude: coords.longitude }
  },
  async pickTextFile(limit) {
    const { assets } = await DocumentPicker.getDocumentAsync({ type: ['text/csv', 'text/comma-separated-values', 'application/vnd.ms-excel'], copyToCacheDirectory: true })
    const asset = assets?.[0]
    if (!asset) return undefined
    const file = new File(asset.uri)
    try {
      if (file.size > limit.max_bytes) throw new Said(limit.too_large_label)
      return { name: asset.name, text: await file.text() }
    } finally { file.delete() }
  },
  async pick(kind, limit, count = 1, unreadable) {
    if (kind === 'image') {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'], quality: 0.8, allowsMultipleSelection: count > 1, selectionLimit: count,
        ...(unreadable && System.OS === 'ios' && { preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible }),
      })
      return pickedImages(result, limit)
    }
    const type = kind === 'pdf' ? 'application/pdf' : 'video/*'
    const result = await DocumentPicker.getDocumentAsync({ type, copyToCacheDirectory: true })
    const asset = result.assets?.[0]
    if (result.canceled || !asset) return { files: [], refused: [] }
    const file = pickedFile({ uri: asset.uri, name: asset.name, type: asset.mimeType })
    if ((asset.size ?? file.part.size) > limit.max_bytes) return { files: [], refused: [`${asset.name}: ${limit.too_large_label}`] }
    return { files: [file], refused: [] }
  },
  async capturePhoto(limit, errors) {
    try {
      // ImagePicker sets the iOS camera source directly; the simulator has no camera.
      if (System.OS === 'ios' && await getIosApplicationReleaseTypeAsync() === ApplicationReleaseType.SIMULATOR) {
        throw new Said(errors.unavailable)
      }
      const permission = await ImagePicker.requestCameraPermissionsAsync()
      if (!permission.granted) throw new Said(errors.permissionDenied)
      const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.8 })
      return pickedImages(result, limit)
    } catch (cause) {
      if (cause instanceof Said) throw cause
      throw new Said(errors.unavailable, { cause })
    }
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
  subscribeDevice(fn) {
    devices.add(fn)
    // Permission can change in Settings while the app is in the background.
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') fn() })
    return () => { devices.delete(fn); subscription.remove() }
  },
  // Expo's reading of the device's network: online once the internet is reachable, as the app's offline state asks.
  connectivity: {
    subscribe(listener) {
      let stopped = false
      void Network.getNetworkStateAsync().then(state => { if (!stopped) listener(reachable(state)) })
      const subscription = Network.addNetworkStateListener(state => listener(reachable(state)))
      return () => { stopped = true; subscription.remove() }
    },
  },
  subscribeRefresh: live.subscribeRefresh,
  subscribeConversation: live.subscribeConversation,
  async printItinerary(itinerary) {
    const when = itinerary.schedule.unit === 'nights'
      ? `${itinerary.schedule.check_in_date} – ${itinerary.schedule.check_out_date}`
      : `${itinerary.schedule.starts_at} – ${itinerary.schedule.ends_at}`
    const lines = [itinerary.title, itinerary.organization_name, when, itinerary.address, itinerary.confirmation_code,
      ...itinerary.paid.map(paid => `${(paid.amount / 100).toFixed(2)} ${paid.currency.toUpperCase()}`), itinerary.house_manual, ...itinerary.house_rules ?? []]
    await Share.share({ title: itinerary.title, message: lines.filter(Boolean).join('\n') })
  },
  // Better Auth Stripe, as the released iOS app uses it: the hosted page opens in an auth session that returns to blawby://billing/<outcome>.
  billing: organization => ({
    async startCheckout(plan, returnTo) {
      const referenceId = organization().id
      const current = (await authClient.subscription.list({ query: { referenceId, customerType: 'organization' } }, { throw: true }))
        .find(subscription => subscription.status === 'active' || subscription.status === 'trialing')
      const subscriptionId = current?.stripeSubscriptionId
      if (current && !subscriptionId) throw new Error('The active subscription has no Stripe subscription ID')
      const action = classifyStripePlanChange(current?.plan, plan, Boolean(current))
      if (!action) throw new Error('The selected plan is already active')
      const back = (outcome: string) => `blawby://billing/${outcome}`
      if (action === 'downgrade' && plan === 'free') {
        if (!current) throw new Error('No active subscription to cancel')
        await hosted((await authClient.subscription.cancel({ referenceId, subscriptionId: subscriptionId!, customerType: 'organization', returnUrl: back('return'), disableRedirect: true }, { throw: true })).url)
        return undefined
      }
      const result = await authClient.subscription.upgrade({
        plan, referenceId, customerType: 'organization', ...subscriptionId && { subscriptionId }, ...action === 'downgrade' && { scheduleAtPeriodEnd: true },
        successUrl: back('success'), cancelUrl: back('cancel'), returnUrl: back('return'), disableRedirect: true,
      }, { throw: true })
      // Checkout ends at success or cancel; a change to a running subscription ends at return.
      const ended = await hosted(result.url)
      if (!ended || !returnTo || ended === back('cancel')) return undefined
      return ended === back('success') ? checkoutPaid(returnTo, plan) : returnTo
    },
    async restoreSubscription() {
      await authClient.subscription.restore({ referenceId: organization().id, customerType: 'organization' }, { throw: true })
    },
    async openBillingPortal() {
      await hosted((await authClient.subscription.billingPortal({ referenceId: organization().id, customerType: 'organization', returnUrl: 'blawby://billing/return', disableRedirect: true }, { throw: true })).url)
    },
  }),
  async authorize(url, redirect) {
    const result = await WebBrowser.openAuthSessionAsync(url, redirect, { preferEphemeralSession: true })
    return result.type === 'success' ? result.url : undefined
  },
  // The signed-out app shows its sign-in screen (app/_layout.tsx); its connection does not outlive the session.
  async ended() { realtime.scope(null, undefined) },
  // Another session or business starts its own stack: nothing the previous one had open, a sheet included, stays under it.
  async land(to) {
    if (router.canDismiss()) router.dismissAll()
    router.replace(to as Href)
  },
  // The apps sell no plan: a business opens at its start.
  async entered(slug, target) { await platform.land(target.redirect ?? `/dashboard/${encodeURIComponent(slug)}`) },
  async openExternal(url) { await WebBrowser.openBrowserAsync(url) },
  extras({ userId, organizationId }) {
    if (!userId || !organizationId) return {}
    const key = `blawby.suggested-replies.${secureStoreScope(new URL(apiBaseUrl).origin)}.${secureStoreScope(userId)}.${secureStoreScope(organizationId)}`
    return {
      async shareLink(url, title) { await Share.share({ title, message: url }) },
      suggestedReplies: {
        read() {
          const value = SecureStore.getItem(key)
          return value === null || value === 'true'
        },
        write: value => SecureStore.setItem(key, String(value)),
      },
    }
  },
  changed: live.saved,
  useShell(state) {
    const { covered, pathname, userId, organizationId: business } = state
    if (!covered) organizationId = business
    live.useConnection(state)
    useEffect(() => { if (!covered) unread.scope(userId, business, pathname) }, [covered, userId, business, pathname])
    const scheme = useColorScheme() === 'dark' ? 'dark' : 'light'
    return { colorScheme: scheme, unread: useSyncExternalStore(unread.subscribe, unread.value), loaded: document => unread.loaded(document.has_unread) }
  },
}
