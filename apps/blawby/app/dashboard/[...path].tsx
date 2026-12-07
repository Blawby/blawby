import React, { useMemo, useState } from 'react'
import { Text, View, useColorScheme } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useLocalSearchParams, usePathname } from 'expo-router'
import { DashboardShell } from '@blawby/dashboard/native'
import { resolveDashboardLevels } from '../../../../shared/dashboard-route'
import { authClient } from '../../src/auth'
import { createHost } from '../../src/host'
import { useWorkspace } from '../../src/workspace'

/** Every dashboard URL: resolved to its panes by the same route table the web uses and drawn by the shared shell, under the workspace's own tabs. */
export default function DashboardRoute() {
  const pathname = usePathname()
  const { path: _path, ...params } = useLocalSearchParams<{ path: string[] } & Record<string, string>>()
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light'
  const session = authClient.useSession()
  const [unread, setUnread] = useState(false)
  const query = Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  const url = pathname + (Object.keys(query).length ? '?' + new URLSearchParams(query) : '')
  const scope = pathname.split('/')[2]
  const { workspace, organizationId, ready, error } = useWorkspace(scope === 'account' ? null : scope ?? null)
  const resolved = useMemo(() => {
    if (!ready && !error) return undefined
    try {
      const levels = resolveDashboardLevels(url, organizationId)
      return levels.length ? levels : new Error(`Blawby has no screen for ${pathname}`)
    } catch (cause) { return cause as Error }
  }, [url, pathname, organizationId, ready, error])
  const org = Array.isArray(resolved) ? resolved.at(-1)!.org : null
  const host = useMemo(() => ({ ...createHost({ org, path: pathname, query }), loaded: (document: { has_unread?: boolean }) => { if (typeof document.has_unread === 'boolean') setUnread(document.has_unread) } }), [url, org])
  if (!resolved) return error ? <Text accessibilityRole="alert">{error}</Text> : null
  if (!Array.isArray(resolved)) return <Text accessibilityRole="alert">{resolved.message}</Text>
  const user = session.data?.user
  const impersonated = (session.data?.session as { impersonatedBy?: string } | undefined)?.impersonatedBy
  return <View style={{ flex: 1, backgroundColor: workspace?.presentation[scheme].background }}>
    <SafeAreaView style={{ flex: 1 }} edges={['top', 'bottom']}>
      <DashboardShell key={session.data?.session.id} host={host} url={url} levels={resolved} workspace={workspace} personal={org === null} colorScheme={scheme} unread={unread}
        account={user ? { name: user.name || user.email, image: user.image ?? null } : undefined} impersonating={impersonated ? user?.email : undefined} />
      {error ? <Text accessibilityRole="alert">{error}</Text> : null}
    </SafeAreaView>
  </View>
}
