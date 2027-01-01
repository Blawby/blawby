import { inkOf, KeyboardSpace } from '@blawby/dashboard/native'
import React, { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Image, Keyboard, Linking, Platform, Pressable, ScrollView, StyleSheet, View, useColorScheme } from 'react-native'
import { Text, TextInput } from '@blawby/dashboard/typography'
import Svg, { Path } from 'react-native-svg'
import { SafeAreaView } from 'react-native-safe-area-context'
import * as AppleAuthentication from 'expo-apple-authentication'
import type { Href } from 'expo-router'
import { useRouter } from 'expo-router/build/hooks/useRouter'
import type { InvitationScreen } from '../../../shared/auth/invitation'
import { authClient } from '../src/auth'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import { isUnreachable, message } from '@blawby/dashboard/host'
import { appWords, OfflineScreen } from '../src/AppStateScreen'
import { api } from '../src/api'
import { readWorkspaces } from '../src/workspace'

interface SignInScreen {
  presentation: DashboardPresentation
  title: string; name: string; email: string; email_placeholder: string; password: string
  sign_in_with_email: string; sign_in_with_google: string; sign_in_with_apple: string; or: string; failed: string
  email_required: string; password_required: string; wrong_credentials: string
  create_account: string; sign_up: string; sign_up_failed: string; verify_email: string; no_account: string; have_account: string
  forgot_password: Linked
  support: Linked
  terms: { notice: string; terms: Linked; privacy: Linked }
}
interface Linked { label: string; url: string }

/** A server sentence with `{content_1}`-style slots, drawn with each slot as the element given for it. */
function Slots({ template, slots, style }: { template: string; slots: Record<string, React.ReactNode>; style?: object }) {
  return <Text style={style}>{template.split(/(\{content_\d+\})/).map((part, index) => {
    const slot = /^\{(content_\d+)\}$/.exec(part)?.[1]
    return slot ? <React.Fragment key={index}>{slots[slot]}</React.Fragment> : part
  })}</Text>
}

export default function SignIn({ callbackURL = '/' }: { callbackURL?: string }) {
  const dark = useColorScheme() === 'dark'
  const [screen, setScreen] = useState<SignInScreen>()
  const [error, setError] = useState('')
  // The fields a press of the button found empty, until each is typed in.
  const [missing, setMissing] = useState({ email: false, password: false })
  const [loadError, setLoadError] = useState<{ cause: unknown }>()
  const [busy, setBusy] = useState(false)
  const [signUp, setSignUp] = useState(false)
  const [notice, setNotice] = useState('')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const emailField = useRef<React.ComponentRef<typeof TextInput>>(null)
  const passwordField = useRef<React.ComponentRef<typeof TextInput>>(null)
  // The submit button's bottom edge in the form, the height the keyboard leaves the form, and whether a field has the keyboard up.
  const action = useRef(0)
  const room = useRef(0)
  const typing = useRef(false)
  /** With the keyboard up, the form is scrolled so its submit button stands above it. */
  function reveal() {
    if (typing.current && room.current && action.current) scroll.current?.scrollTo({ y: Math.max(0, action.current + 24 + 12 - room.current), animated: true })
  }
  const focused = () => { typing.current = true; reveal() }
  // The form can scroll that far only once the keyboard has taken its room.
  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', reveal)
    return () => shown.remove()
  }, [])
  const blurred = () => { typing.current = false }
  function load() {
    setLoadError(undefined)
    api('/api/public/sign-in').then(value => setScreen(value as SignInScreen), (cause: unknown) => setLoadError({ cause }))
  }
  useEffect(load, [])

  async function run(operation: () => Promise<{ error?: { message?: string; code?: string } | null } | undefined>) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await operation()
      // The auth response says why: its own sentence, in the reader's language where the screen has it.
      const refusal = result?.error
      if (refusal) setError(refusal.code === 'INVALID_EMAIL_OR_PASSWORD' ? screen!.wrong_credentials : refusal.code === 'EMAIL_NOT_VERIFIED' ? screen!.verify_email
        : refusal.message ?? (signUp ? screen!.sign_up_failed : screen!.failed))
    } catch (cause) {
      setError(isUnreachable(cause) ? appWords().unreachable : signUp ? screen!.sign_up_failed : screen!.failed)
    } finally {
      setBusy(false)
    }
  }
  async function apple() {
    const credential = await AppleAuthentication.signInAsync({ requestedScopes: [AppleAuthentication.AppleAuthenticationScope.EMAIL, AppleAuthentication.AppleAuthenticationScope.FULL_NAME] })
    if (!credential.identityToken) return { error: {} }
    const { givenName, familyName } = credential.fullName ?? {}
    return authClient.signIn.social({ provider: 'apple', idToken: {
      token: credential.identityToken,
      ...((givenName || familyName) && { user: { name: { firstName: givenName ?? undefined, lastName: familyName ?? undefined } } }),
    } })
  }

  /** Better Auth's email sign-up; the account signs in once its email is verified. */
  async function register() {
    const result = await authClient.signUp.email({ email: email.trim(), password, name: name.trim() })
    if (!result.error && !result.data?.token) setNotice(screen!.verify_email)
    return result
  }

  if (isUnreachable(loadError?.cause)) return <OfflineScreen retry={load} />
  if (loadError) return <SafeAreaView style={styles.page}><Text accessibilityRole="alert" >{message(loadError.cause, appWords().unreachable)}</Text></SafeAreaView>
  if (!screen) return <SafeAreaView style={styles.page}><ActivityIndicator /></SafeAreaView>
  const theme = inkOf(screen.presentation, dark ? 'dark' : 'light')
  const ink = { backgroundColor: theme.background, color: theme.text, borderColor: theme.border }
  const radius = screen.presentation.corner_radius
  const submit = () => {
    if (busy) return
    const empty = { email: !email.trim(), password: !password }
    setMissing(empty)
    if (empty.email || empty.password) { setError(''); return }
    void run(signUp ? register : () => authClient.signIn.email({ email: email.trim(), password }))
  }
  return <SafeAreaView style={[styles.page, ink]}>
    <KeyboardSpace>
      {/* A tap outside the fields puts the keyboard away; the first tap on a button still presses it. */}
      <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.content} onLayout={event => { room.current = event.nativeEvent.layout.height; reveal() }}>
        <Pressable accessible={false} onPress={Keyboard.dismiss} style={styles.form}>
          {/* Metro bundles Blawby's mark, so the screen is headed by it before anything is read. */}
          {/* eslint-disable-next-line @typescript-eslint/no-require-imports */}
          <Image accessible={false} source={require('../assets/icon.png')} style={styles.logo} />
          <Text accessibilityRole="header" style={[styles.title, ink]}>{signUp ? screen.create_account : screen.title}</Text>
          <Pressable accessibilityRole="button" disabled={busy} style={[styles.button, styles.provider, { borderColor: theme.field_border, backgroundColor: theme.background, borderRadius: radius }]}
            onPress={() => void run(() => authClient.signIn.social({ provider: 'google', callbackURL }))}>
            <GoogleMark />
            <Text style={[styles.buttonText, { color: theme.text }]}>{screen.sign_in_with_google}</Text>
          </Pressable>
          {Platform.OS === 'ios' && <AppleAuthentication.AppleAuthenticationButton
            buttonType={AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN}
            buttonStyle={dark ? AppleAuthentication.AppleAuthenticationButtonStyle.WHITE : AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
            cornerRadius={radius} style={styles.apple} onPress={() => { if (!busy) void run(apple) }} />}
          <Text style={[styles.or, ink]}>{screen.or}</Text>
          {signUp && <View style={styles.field}>
            <Text style={ink}>{screen.name}</Text>
            <TextInput style={[styles.input, ink]} value={name} onChangeText={setName} autoComplete="name" textContentType="name" editable={!busy}
              returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => emailField.current?.focus()} onFocus={focused} onBlur={blurred} />
          </View>}
          <View style={styles.field}>
            <Text style={ink}>{screen.email}</Text>
            <TextInput ref={emailField} style={[styles.input, ink]} value={email} onChangeText={value => { setEmail(value); setMissing(current => ({ ...current, email: false })) }} placeholder={screen.email_placeholder}
              autoCapitalize="none" autoCorrect={false} spellCheck={false} autoComplete="email" textContentType="username" keyboardType="email-address" editable={!busy}
              returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => passwordField.current?.focus()} onFocus={focused} onBlur={blurred} />
            {missing.email && <Text accessibilityRole="alert" style={{ color: theme.accent }}>{screen.email_required}</Text>}
          </View>
          <View style={styles.field}>
            <Text style={ink}>{screen.password}</Text>
            <TextInput ref={passwordField} style={[styles.input, ink]} value={password} onChangeText={value => { setPassword(value); setMissing(current => ({ ...current, password: false })) }}
              secureTextEntry autoComplete={signUp ? 'new-password' : 'current-password'} editable={!busy}
              returnKeyType="go" onSubmitEditing={submit} onFocus={focused} onBlur={blurred} />
            {missing.password && <Text accessibilityRole="alert" style={{ color: theme.accent }}>{screen.password_required}</Text>}
          </View>
          <Pressable accessibilityRole="button" disabled={busy} style={[styles.button, { backgroundColor: theme.accent, borderRadius: radius }]} onPress={submit}
            onLayout={event => { action.current = event.nativeEvent.layout.y + event.nativeEvent.layout.height; reveal() }}>
            {busy ? <ActivityIndicator color={theme.on_accent} /> : <Text style={[styles.buttonText, { color: theme.on_accent }]}>{signUp ? screen.create_account : screen.sign_in_with_email}</Text>}
          </Pressable>
          {!!notice && <Text accessibilityRole="alert" style={[styles.or, ink]}>{notice}</Text>}
          {!!error && <Text accessibilityRole="alert" style={[styles.error, { color: theme.accent }]}>{error}</Text>}
          {!signUp && <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(screen.forgot_password.url)}>
            <Text style={[styles.link, { color: theme.accent }]}>{screen.forgot_password.label}</Text>
          </Pressable>}
          <Slots template={signUp ? screen.have_account : screen.no_account} style={[styles.or, ink]}
            slots={{ content_1: <Text accessibilityRole="button" style={{ color: theme.accent, fontWeight: '600' }} onPress={() => { setSignUp(!signUp); setError(''); setNotice('') }}>{signUp ? screen.title : screen.sign_up}</Text> }} />
          <Slots template={screen.terms.notice} style={[styles.or, ink]} slots={{
            content_1: <Text accessibilityRole="link" style={{ textDecorationLine: 'underline' }} onPress={() => void Linking.openURL(screen.terms.terms.url)}>{screen.terms.terms.label}</Text>,
            content_2: <Text accessibilityRole="link" style={{ textDecorationLine: 'underline' }} onPress={() => void Linking.openURL(screen.terms.privacy.url)}>{screen.terms.privacy.label}</Text>,
          }} />
          <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(screen.support.url)}>
            <Text style={[styles.link, { color: theme.accent }]}>{screen.support.label}</Text>
          </Pressable>
        </Pressable>
      </ScrollView>
    </KeyboardSpace>
  </SafeAreaView>
}

/** The link remains open when Better Auth replaces a different account's session. */
export function InvitationSignIn({ id, deliveryRef, screen, refresh }: { id?: string; deliveryRef?: string; screen: InvitationScreen; refresh: () => Promise<void> }) {
  const router = useRouter()
  const dark = useColorScheme() === 'dark'
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [otp, setOtp] = useState('')
  const [joined, setJoined] = useState<NonNullable<InvitationScreen['joined']> & { destination: string }>()
  const verification = screen.verification
  const validCode = /^\d{6}$/.test(otp)
  const theme = inkOf(screen.presentation, dark ? 'dark' : 'light')
  const ink = { backgroundColor: theme.background, color: theme.text, borderColor: theme.border }

  async function run(failure: string, operation: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch {
      setError(failure)
    } finally {
      setBusy(false)
    }
  }

  function answer(accept: boolean, failure: string, destination: string) {
    return run(failure, async () => {
      if (!id) throw new Error(failure)
      const result = accept
        ? await authClient.organization.acceptInvitation({ invitationId: id })
        : await authClient.organization.rejectInvitation({ invitationId: id })
      if (result.error) throw new Error(failure)
      if (accept && screen.joined) setJoined({ ...screen.joined, destination })
      else router.replace(destination as Href)
    })
  }

  function requestCode(verify: boolean, failure: string) {
    return run(failure, async () => {
      const result = await authClient.$fetch(verify ? '/sign-in/email-otp' : '/email-otp/send-verification-otp', {
        method: 'POST',
        body: { ...deliveryRef ? { delivery_ref: deliveryRef } : { invitation_id: id }, ...verify && { otp } },
      })
      if (result.error?.status === 404) {
        await refresh()
        return
      }
      if (result.error) throw new Error(failure)
      setOtp('')
      if (verify) await refresh()
      else setSent(true)
    })
  }

  function continueTo(open: () => void, failure: string) {
    return run(failure, async () => {
      await readWorkspaces('joined')
      open()
    })
  }

  function button(label: string, onPress: () => void, { secondary = false, disabled = false } = {}) {
    return <Pressable accessibilityRole="button" disabled={busy || disabled} onPress={onPress}
      style={[styles.button, { backgroundColor: secondary ? theme.background : theme.accent, borderRadius: screen.presentation.corner_radius }]}>
      <Text style={[styles.buttonText, { color: secondary ? theme.accent : theme.on_accent, opacity: busy || disabled ? 0.55 : 1 }]}>{label}</Text>
    </Pressable>
  }

  return <SafeAreaView style={[styles.page, ink]}>
    <KeyboardSpace>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.form}>
          <Text accessibilityRole="header" style={[styles.title, ink]}>{joined?.title ?? screen.title}</Text>
          {joined ? <>
            <Text style={ink}>{joined.link_hint}</Text>
            {button(joined.link_label, () => void continueTo(() => router.push('/dashboard/account/profile/login' as Href), joined.open_failed))}
            {button(joined.later_label, () => void continueTo(() => router.replace(joined.destination as Href), joined.open_failed), { secondary: true })}
          </> : verification ? <>
            <Text style={ink}>{sent ? verification.sent : verification.lead}</Text>
            {sent && <TextInput accessibilityLabel={verification.code_label} style={[styles.input, ink]} value={otp} onChangeText={setOtp}
              placeholder={verification.code_label} autoComplete="one-time-code" inputMode="numeric" maxLength={6} editable={!busy} />}
            {button(verification.continue_label, () => void requestCode(sent, sent ? verification.confirm_failed : verification.send_failed), { disabled: sent && !validCode })}
            {sent && button(verification.resend_label, () => void requestCode(false, verification.send_failed), { secondary: true })}
          </> : <>
            {screen.lead && <Text style={ink}>{screen.lead}</Text>}
            {screen.rows.map(row => {
              const destination = row.action?.kind === 'request' ? row.action.return_to : undefined
              const accept = row.id === 'accept'
              const failure = accept ? screen.joined?.join_failed : screen.joined?.decline_failed
              return destination && failure ? <React.Fragment key={row.id}>{button(row.label,
                () => void answer(accept, failure, destination), { secondary: !accept })}</React.Fragment> : null
            })}
          </>}
          {!!error && <Text accessibilityRole="alert" style={[styles.error, { color: theme.accent }]}>{error}</Text>}
        </View>
      </ScrollView>
    </KeyboardSpace>
  </SafeAreaView>
}

/** Google's "G", in its four colours, as its sign-in branding asks beside the words. */
function GoogleMark() {
  return <Svg width={20} height={20} viewBox="0 0 24 24">
    <Path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
    <Path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
    <Path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
    <Path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
  </Svg>
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  content: { flexGrow: 1, justifyContent: 'center', padding: 24 },
  form: { gap: 12 },
  logo: { width: 64, height: 64, borderRadius: 14, marginBottom: 4 },
  title: { fontFamily: 'Jost', fontWeight: '700', fontSize: 28, marginBottom: 12 },
  field: { gap: 6 },
  input: { borderWidth: 1, borderRadius: 10, padding: 12, fontSize: 16 },
  button: { minHeight: 48, padding: 12, alignItems: 'center', justifyContent: 'center' },
  provider: { flexDirection: 'row', gap: 10, borderWidth: 1 },
  apple: { height: 48 },
  buttonText: { fontWeight: '600', fontSize: 16 },
  or: { textAlign: 'center' },
  error: { textAlign: 'center' },
  link: { textAlign: 'center', fontWeight: '600' },
})

export { FailureScreen as ErrorBoundary } from '../src/AppStateScreen'
