import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, View } from 'react-native'
import { Text } from '../Typography'
import { catalogRowsFromSchema, type CatalogRowsFrom, type CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { ReadFailure } from '../ReadFailure'
import { useMessage, type CatalogInk } from './ink'

type Reading<T> = { document: CatalogScreenDocument; result?: T; failure?: string }

/**
 * What a screen reads once it has painted, from the one request its document names, as Insights reads a Marketing page's numbers.
 * Each read of the document reads it again, so a choice made on the screen is answered by the read after it.
 */
function useAfterPaint<T>(host: DashboardHost, document: CatalogScreenDocument | undefined, request: { path: string; loading_label: string } | undefined, parse: (value: unknown) => T) {
  const say = useMessage(undefined, host)
  const [reading, setReading] = useState<Reading<T>>()
  const [attempt, setAttempt] = useState(0)
  const currentHost = useRef(host)
  currentHost.current = host
  const path = request?.path
  useEffect(() => {
    if (!document || !path) return
    const controller = new AbortController()
    setReading({ document })
    currentHost.current.request(path, 'GET', undefined, controller.signal)
      .then(value => { if (!controller.signal.aborted) setReading({ document, result: parse(value) }) })
      .catch(cause => { if (!controller.signal.aborted) setReading({ document, failure: say(cause, 'read') }) })
    return () => controller.abort()
  }, [document, path, attempt, parse, say])
  const current = reading?.document === document ? reading : undefined
  const retry = useCallback(() => setAttempt(count => count + 1), [])
  return { result: current?.result, failure: current?.failure, loading: Boolean(path && !current?.result && !current?.failure), label: request?.loading_label, retry }
}

const parseRows = (value: unknown) => catalogRowsFromSchema.parse(value)

/** A screen's provider rows, from its `rows_from` request. */
export const useRowsFrom = (host: DashboardHost, document: CatalogScreenDocument | undefined) => useAfterPaint<CatalogRowsFrom>(host, document, document?.rows_from, parseRows)

/** The document with its provider rows: one of the same id replaces the painted row, the rest join their groups. */
export function withRowsFrom(document: CatalogScreenDocument, result: CatalogRowsFrom | undefined): CatalogScreenDocument {
  if (!result) return document
  const answered = new Map(result.rows.map(row => [row.id, row]))
  const rows = document.rows.map(row => answered.get(row.id) ?? row)
  const added = result.rows.filter(row => !document.rows.some(painted => painted.id === row.id))
  // The added rows sit with their groups, in the groups' order, before the rows of any later group.
  const order = new Map((document.groups ?? []).map((group, index) => [group.id, index]))
  const at = (group: string | undefined) => order.get(group ?? '') ?? Number.POSITIVE_INFINITY
  const merged = [...rows]
  for (const row of added) {
    const index = merged.findIndex(painted => at(painted.group) > at(row.group))
    merged.splice(index < 0 ? merged.length : index, 0, row)
  }
  const labels = result.group_labels ?? {}
  return { ...document, rows: merged, ...document.groups ? { groups: document.groups.map(group => group.id in labels ? { ...group, label: labels[group.id]! } : group) } : {} }
}

/** While the provider rows read, the screen says so; a failure says why, and tapping it reads again. */
export function RowsFromState({ state, ink }: { state: ReturnType<typeof useRowsFrom>; ink: CatalogInk }) {
  if (state.loading) return <View accessibilityLabel={state.label} accessibilityRole="progressbar" style={{ flexDirection: 'row', gap: 8, alignItems: 'center', padding: 12 }}>
    <ActivityIndicator /><Text style={{ color: ink.secondary }}>{state.label}</Text></View>
  if (state.failure) return <ReadFailure message={state.failure} retry={state.retry} color={ink.accent} />
  return null
}
