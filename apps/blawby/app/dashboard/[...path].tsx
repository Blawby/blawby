import React, { useMemo } from 'react'
import { Platform, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useGlobalSearchParams, useIsFocused, useLocalSearchParams, usePathname } from 'expo-router'
import { DashboardShell } from '@blawby/dashboard/native'
import { resolveDashboardLevels } from '../../../../shared/dashboard-route'
import { authClient } from '../../src/auth'
import { createHost } from '../../src/host'
import { platform } from '../../src/platform'
import { useWorkspace } from '../../src/workspace'

const web = Platform.OS === 'web'

/**
 * Every dashboard URL: resolved to its panes by the dashboard's route table and drawn by the shared shell, under the workspace's own tabs. The apps
 * stack one per screen they push; the browser draws one, from the root layout, that follows its address (app/_layout.tsx).
 */
export function DashboardScreen() {
  const pathname = usePathname()
  const { path: _path, ...params } = (web ? useGlobalSearchParams : useLocalSearchParams)<{ path: string[] } & Record<string, string>>()
  const session = authClient.useSession()
  // A screen the app has pushed another over keeps its sheet closed; the browser has one screen.
  const covered = !(web || useIsFocused())
  const query = Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  const url = pathname + (Object.keys(query).length ? '?' + new URLSearchParams(query) : '')
  const scope = pathname.split('/')[2]
  const activeOrganizationId = (session.data?.session as { activeOrganizationId?: string | null } | undefined)?.activeOrganizationId
  const { workspace, business, routed, ready, error } = useWorkspace(scope === 'account' ? null : scope ?? null, activeOrganizationId)
  const resolved = useMemo(() => {
    if (!ready && !error) return undefined
    try {
      const levels = resolveDashboardLevels(url, routed?.id)
      return levels.length ? levels : new Error(`Blawby has no screen for ${pathname}`)
    } catch (cause) { return cause as Error }
  }, [url, pathname, routed?.id, ready, error])
  const levels = Array.isArray(resolved) ? resolved : []
  const user = session.data?.user
  const shell = platform.useShell({ pathname, url, levels, organizationId: business?.id ?? null, userId: user?.id, sessionId: session.data?.session.id })
  const org = levels.at(-1)?.org ?? null
  const host = useMemo(() => ({ ...createHost({ org, organizationId: routed?.id ?? null, path: pathname, query }), loaded: shell.loaded }), [url, org, routed?.id])
  if (!resolved) return error ? <Text accessibilityRole="alert">{error}</Text> : null
  if (!Array.isArray(resolved)) return <Text accessibilityRole="alert">{resolved.message}</Text>
  const impersonated = (session.data?.session as { impersonatedBy?: string } | undefined)?.impersonatedBy
  return <View style={{ flex: 1, backgroundColor: workspace?.presentation[shell.colorScheme ?? 'light'].background }}>
    <SafeAreaView style={{ flex: 1 }} edges={['top', 'bottom']}>
      <DashboardShell key={session.data?.session.id} host={host} url={url} levels={resolved} workspace={workspace} personal={!business} covered={covered} colorScheme={shell.colorScheme} unread={shell.unread}
        initialDocuments={shell.initialDocuments} account={user ? { name: user.name || user.email, image: user.image ?? null } : undefined} impersonating={impersonated ? user?.email : undefined} />
      {error ? <Text accessibilityRole="alert">{error}</Text> : null}
    </SafeAreaView>
  </View>
}

// The browser's history moves through this route while the root layout's one screen draws each address.
export default web ? () => null : DashboardScreen
