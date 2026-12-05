import React, { useEffect, useState } from 'react'
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, TextInput, View, useColorScheme } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import * as AppleAuthentication from 'expo-apple-authentication'
import { authClient } from '../src/auth'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'
import { api } from '../src/host'

interface SignInScreen {
  presentation: DashboardPresentation
  title: string; email: string; email_placeholder: string; password: string
  sign_in_with_email: string; sign_in_with_google: string; sign_in_with_apple: string; or: string; failed: string
}

export default function SignIn() {
  const dark = useColorScheme() === 'dark'
  const [screen, setScreen] = useState<SignInScreen>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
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
    try {
      const result = await operation()
      if (result?.error) setError(screen!.failed)
    } catch {
      setError(screen!.failed)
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

  if (!screen) return <SafeAreaView style={styles.page}>{error ? <Pressable accessibilityRole="button" onPress={load}><Text accessibilityRole="alert" style={styles.error}>{error}</Text></Pressable> : <ActivityIndicator />}</SafeAreaView>
  const theme = screen.presentation[dark ? 'dark' : 'light']
  const ink = { backgroundColor: theme.background, color: theme.text, borderColor: theme.border }
  const accent = { backgroundColor: theme.accent, borderRadius: screen.presentation.corner_radius }
  return <SafeAreaView style={[styles.page, ink]}>
    <Text accessibilityRole="header" style={[styles.title, ink]}>{screen.title}</Text>
    <Pressable accessibilityRole="button" disabled={busy} style={[styles.button, accent]}
      onPress={() => void run(() => authClient.signIn.social({ provider: 'google', callbackURL: '/' }))}>
      <Text style={styles.buttonText}>{screen.sign_in_with_google}</Text>
    </Pressable>
    {Platform.OS === 'ios' && <Pressable accessibilityRole="button" disabled={busy} style={[styles.button, accent]} onPress={() => void run(apple)}>
      <Text style={styles.buttonText}>{screen.sign_in_with_apple}</Text>
    </Pressable>}
    <Text style={[styles.or, ink]}>{screen.or}</Text>
    <View style={styles.field}>
      <Text style={ink}>{screen.email}</Text>
      <TextInput style={[styles.input, ink]} value={email} onChangeText={setEmail} placeholder={screen.email_placeholder}
        autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="username" editable={!busy} />
    </View>
    <View style={styles.field}>
      <Text style={ink}>{screen.password}</Text>
      <TextInput style={[styles.input, ink]} value={password} onChangeText={setPassword} placeholder="••••••••"
        secureTextEntry autoComplete="current-password" textContentType="password" editable={!busy} />
    </View>
    <Pressable accessibilityRole="button" disabled={busy} style={[styles.button, accent]}
      onPress={() => void run(() => authClient.signIn.email({ email: email.trim(), password }))}>
      {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>{screen.sign_in_with_email}</Text>}
    </Pressable>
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
})
