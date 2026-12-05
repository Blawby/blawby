import React, { useEffect, useState } from 'react'
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native'
import * as AppleAuthentication from 'expo-apple-authentication'
import { z } from 'zod'
import { apiBaseUrl, authClient } from '../src/native/auth'

const wording = z.object({ title: z.string(), google_label: z.string(), email_label: z.string(), password_label: z.string() })

export default function SignIn() {
  const [labels, setLabels] = useState<z.infer<typeof wording>>()
  const [error, setError] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  useEffect(() => {
    fetch(`${apiBaseUrl}/api/account/sign-in-screen`, { headers: { 'accept-language': Intl.DateTimeFormat().resolvedOptions().locale } })
      .then(response => response.ok ? response.json() : Promise.reject(new Error(`Sign-in could not load (${response.status})`)))
      .then(value => setLabels(wording.parse(value)), cause => setError(cause instanceof Error ? cause.message : String(cause)))
  }, [])
  async function apple() {
    try {
      const credential = await AppleAuthentication.signInAsync({
        requestedScopes: [AppleAuthentication.AppleAuthenticationScope.FULL_NAME, AppleAuthentication.AppleAuthenticationScope.EMAIL],
      })
      if (!credential.identityToken) throw new Error('Apple returned no identity token')
      const result = await authClient.signIn.social({ provider: 'apple', idToken: { token: credential.identityToken } })
      if (result.error) throw new Error(result.error.message)
    } catch (cause) {
      if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ERR_REQUEST_CANCELED') return
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }
  async function emailSignIn() {
    const result = await authClient.signIn.email({ email, password })
    if (result.error) setError(result.error.message ?? result.error.statusText)
  }
  async function google() {
    const result = await authClient.signIn.social({ provider: 'google', callbackURL: '/' })
    if (result.error) setError(result.error.message ?? 'Google sign-in failed')
  }
  if (!labels && !error) return <ActivityIndicator />
  return <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', gap: 16, padding: 24 }}>
    {labels && <Text accessibilityRole="header" style={{ fontSize: 28, fontWeight: '700' }}>{labels.title}</Text>}
    <AppleAuthentication.AppleAuthenticationButton buttonType={AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN}
      buttonStyle={AppleAuthentication.AppleAuthenticationButtonStyle.BLACK} cornerRadius={8} style={{ width: 280, height: 44 }} onPress={() => void apple()} />
    {labels && <>
      <TextInput accessibilityLabel={labels.email_label} placeholder={labels.email_label} value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" textContentType="username"
        style={{ width: 280, height: 44, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12 }} />
      <TextInput accessibilityLabel={labels.password_label} placeholder={labels.password_label} value={password} onChangeText={setPassword} secureTextEntry textContentType="password"
        style={{ width: 280, height: 44, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12 }} />
      <Pressable accessibilityRole="button" onPress={() => void emailSignIn()} style={{ width: 280, height: 44, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: '#111' }}>
        <Text style={{ color: '#fff' }}>{labels.title}</Text></Pressable>
    </>}
    {labels && <Pressable accessibilityRole="button" onPress={() => void google()} style={{ width: 280, height: 44, borderWidth: 1, borderRadius: 8, alignItems: 'center', justifyContent: 'center' }}>
      <Text>{labels.google_label}</Text></Pressable>}
    {!!error && <Text accessibilityRole="alert">{error}</Text>}
  </View>
}
