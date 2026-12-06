import React, { useMemo, useState } from 'react'
import { Text, View, useColorScheme } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { router, useLocalSearchParams, usePathname, type Href } from 'expo-router'
import { WorkspaceTabs } from '@blawby/dashboard/native'
import { resolveDashboardRoute } from '../../../../shared/dashboard-route'
import { Calendar } from '../../src/Calendar'
import { createHost } from '../../src/host'
import { Screen } from '../../src/Screen'
import { useWorkspace } from '../../src/workspace'

/** Every dashboard URL: resolved by the same route table the web uses, drawn by the shared renderer, under the workspace's own tabs. */
export default function DashboardRoute() {
  const pathname = usePathname()
  const { path: _path, ...params } = useLocalSearchParams<{ path: string[] } & Record<string, string>>()
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light'
  const [unread, setUnread] = useState(false)
  const query = Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  const url = pathname + (Object.keys(query).length ? '?' + new URLSearchParams(query) : '')
  const scope = pathname.split('/')[2]
  const { workspace, organizationId, ready, error } = useWorkspace(scope === 'account' ? null : scope ?? null)
  const resolved = useMemo(() => {
    if (!ready && !error) return undefined
    try { return resolveDashboardRoute(url, organizationId) ?? new Error(`Blawby has no screen for ${pathname}`) } catch (cause) { return cause as Error }
  }, [url, pathname, organizationId, ready, error])
  const route = resolved instanceof Error ? undefined : resolved
  const host = useMemo(() => ({ ...createHost({ org: route?.org ?? null, path: pathname, query }), loaded: (document: { has_unread?: boolean }) => setUnread(Boolean(document.has_unread)) }), [url, route?.org])
  if (!resolved) return error ? <Text accessibilityRole="alert">{error}</Text> : null
  if (!route) return <Text accessibilityRole="alert">{(resolved as Error).message}</Text>
  const calendar = route.tab === 'calendar' && route.org !== null && /^\/dashboard\/[^/]+\/calendar$/.test(pathname)
  return <View style={{ flex: 1, backgroundColor: workspace?.presentation[scheme].background }}>
    {calendar
      ? <SafeAreaView style={{ flex: 1 }} edges={['top']}><Calendar host={host} documentPath={route.documentPath} route={url} /></SafeAreaView>
      : <Screen host={host} screen={route.screen} documentPath={route.documentPath} route={url} />}
    {error ? <Text accessibilityRole="alert">{error}</Text> : null}
    {workspace && <SafeAreaView edges={['bottom']} style={{ backgroundColor: workspace.presentation[scheme].background }}>
      <WorkspaceTabs workspace={workspace} active={route.tab} unread={unread} colorScheme={scheme} select={to => router.replace(to as Href)} />
    </SafeAreaView>}
  </View>
}
