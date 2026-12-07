import React, { useEffect, useState } from 'react'
import { ActivityIndicator, Linking, Platform, Pressable, StyleSheet, Text, TextInput, View, useColorScheme } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import * as AppleAuthentication from 'expo-apple-authentication'
import { authClient } from '../src/auth'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import { api } from '../src/host'

interface SignInScreen {
  presentation: DashboardPresentation
  title: string; name: string; email: string; email_placeholder: string; password: string
  sign_in_with_email: string; sign_in_with_google: string; sign_in_with_apple: string; or: string; failed: string
  create_account: string; sign_up: string; sign_up_failed: string; verify_email: string; no_account: string; have_account: string
  forgot_password: string
  reset: { title: string; lead: string; send: string; back: string; sent: string; failed: string; redirect_to: string }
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

/** `returnTo` is where a sign-in through Google comes back to: an invitation link signs in on its own screen. */
export default function SignIn({ returnTo = '/' }: { returnTo?: string }) {
  const dark = useColorScheme() === 'dark'
  const [screen, setScreen] = useState<SignInScreen>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [signUp, setSignUp] = useState(false)
  const [reset, setReset] = useState(false)
  const [notice, setNotice] = useState('')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  function load() {
    setError('')
    api('/api/public/sign-in').then(value => setScreen(value as SignInScreen), (reason: Error) => setError(reason.message))
  }
  useEffect(load, [])

  async function run(operation: () => Promise<{ error?: { message?: string } | null } | undefined>) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await operation()
      if (result?.error) setError(reset ? screen!.reset.failed : signUp ? screen!.sign_up_failed : screen!.failed)
    } catch {
      setError(reset ? screen!.reset.failed : signUp ? screen!.sign_up_failed : screen!.failed)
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

  /** Better Auth emails a reset link for the address, whether or not it has an account. */
  async function sendReset() {
    const result = await authClient.requestPasswordReset({ email: email.trim(), redirectTo: screen!.reset.redirect_to })
    if (!result.error) setNotice(screen!.reset.sent)
    return result
  }

  if (!screen) return <SafeAreaView style={styles.page}>{error ? <Pressable accessibilityRole="button" onPress={load}><Text accessibilityRole="alert" style={styles.error}>{error}</Text></Pressable> : <ActivityIndicator />}</SafeAreaView>
  const theme = screen.presentation[dark ? 'dark' : 'light']
  const ink = { backgroundColor: theme.background, color: theme.text, borderColor: theme.border }
  const accent = { backgroundColor: theme.accent, borderRadius: screen.presentation.corner_radius }
  if (reset) return <SafeAreaView style={[styles.page, ink]}>
    <Text accessibilityRole="header" style={[styles.title, ink]}>{screen.reset.title}</Text>
    <Text style={ink}>{screen.reset.lead}</Text>
    <View style={styles.field}>
      <Text style={ink}>{screen.email}</Text>
      <TextInput style={[styles.input, ink]} value={email} onChangeText={setEmail} placeholder={screen.email_placeholder}
        autoCapitalize="none" autoCorrect={false} spellCheck={false} autoComplete="email" keyboardType="email-address" editable={!busy} />
    </View>
    <Pressable accessibilityRole="button" disabled={busy || !email.trim()} style={[styles.button, accent]} onPress={() => void run(sendReset)}>
      {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>{screen.reset.send}</Text>}
    </Pressable>
    <Pressable accessibilityRole="button" onPress={() => { setReset(false); setError(''); setNotice('') }}>
      <Text style={[styles.link, { color: theme.accent }]}>{screen.reset.back}</Text>
    </Pressable>
    {!!notice && <Text accessibilityRole="alert" style={[styles.or, ink]}>{notice}</Text>}
    {!!error && <Text accessibilityRole="alert" style={[styles.error, { color: theme.accent }]}>{error}</Text>}
  </SafeAreaView>
  return <SafeAreaView style={[styles.page, ink]}>
    <Text accessibilityRole="header" style={[styles.title, ink]}>{signUp ? screen.create_account : screen.title}</Text>
    <Pressable accessibilityRole="button" disabled={busy} style={[styles.button, accent]}
      onPress={() => void run(() => authClient.signIn.social({ provider: 'google', callbackURL: returnTo }))}>
      <Text style={styles.buttonText}>{screen.sign_in_with_google}</Text>
    </Pressable>
    {Platform.OS === 'ios' && <Pressable accessibilityRole="button" disabled={busy} style={[styles.button, accent]} onPress={() => void run(apple)}>
      <Text style={styles.buttonText}>{screen.sign_in_with_apple}</Text>
    </Pressable>}
    <Text style={[styles.or, ink]}>{screen.or}</Text>
    {signUp && <View style={styles.field}>
      <Text style={ink}>{screen.name}</Text>
      <TextInput style={[styles.input, ink]} value={name} onChangeText={setName} autoComplete="name" textContentType="name" editable={!busy} />
    </View>}
    <View style={styles.field}>
      <Text style={ink}>{screen.email}</Text>
      <TextInput style={[styles.input, ink]} value={email} onChangeText={setEmail} placeholder={screen.email_placeholder}
        autoCapitalize="none" autoCorrect={false} spellCheck={false} autoComplete="email" keyboardType="email-address" editable={!busy} />
    </View>
    <View style={styles.field}>
      <Text style={ink}>{screen.password}</Text>
      <TextInput style={[styles.input, ink]} value={password} onChangeText={setPassword} placeholder="••••••••"
        secureTextEntry autoComplete="current-password" editable={!busy} />
    </View>
    <Pressable accessibilityRole="button" disabled={busy} style={[styles.button, accent]}
      onPress={() => void run(signUp ? register : () => authClient.signIn.email({ email: email.trim(), password }))}>
      {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>{signUp ? screen.create_account : screen.sign_in_with_email}</Text>}
    </Pressable>
    {!signUp && <Pressable accessibilityRole="button" onPress={() => { setReset(true); setError(''); setNotice('') }}>
      <Text style={[styles.link, { color: theme.accent }]}>{screen.forgot_password}</Text>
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
    {!!notice && <Text accessibilityRole="alert" style={[styles.or, ink]}>{notice}</Text>}
    {!!error && <Text accessibilityRole="alert" style={[styles.error, { color: theme.accent }]}>{error}</Text>}
  </SafeAreaView>
}

const styles = StyleSheet.create({
  page: { flex: 1, padding: 24, gap: 12, justifyContent: 'center' },
  title: { fontFamily: 'Jost-700', fontSize: 28, marginBottom: 12 },
  field: { gap: 6 },
  input: { borderWidth: 1, borderRadius: 10, padding: 12, fontFamily: 'Poppins-400', fontSize: 16 },
  button: { padding: 14, alignItems: 'center' },
  buttonText: { color: '#fff', fontFamily: 'Poppins-600', fontSize: 16 },
  or: { textAlign: 'center', fontFamily: 'Poppins-400' },
  error: { fontFamily: 'Poppins-400' },
  link: { textAlign: 'center', fontFamily: 'Poppins-600' },
})
