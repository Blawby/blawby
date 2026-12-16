import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, View } from 'react-native'
import { Text } from '../Typography'
import { catalogRowsFromSchema, catalogValuesFromSchema, type CatalogRowsFrom, type CatalogScreenDocument, type CatalogValuesFrom } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { ReadFailure } from '../ReadFailure'
import { useMessage, type CatalogInk } from './ink'

type Reading<T> = { source: string | CatalogScreenDocument | undefined; result?: T; failure?: string }

/**
 * What a screen reads once it has painted, from the one request its document names, as Insights reads a Marketing page's numbers.
 * Each read of the document reads it again, so a choice made on the screen is answered by the read after it.
 */
function useAfterPaint<T>(host: DashboardHost, document: CatalogScreenDocument | undefined, request: { path: string; loading_label: string } | undefined, parse: (value: unknown) => T, held = false) {
  const say = useMessage(undefined, host)
  const [reading, setReading] = useState<Reading<T>>()
  const [attempt, setAttempt] = useState(0)
  const currentHost = useRef(host)
  currentHost.current = host
  const path = request?.path
  const active = useRef<Promise<Reading<T> | undefined>>(undefined)
  // A stored-value read belongs to the endpoint, even if the form's document was refreshed.
  const source = held ? path : document
  useEffect(() => {
    if (!document || !path) return
    const controller = new AbortController()
    const read = held && currentHost.current.readValues
      ? currentHost.current.readValues(path, controller.signal)
      : currentHost.current.request(path, 'GET', undefined, controller.signal)
    active.current = read.then(value => ({ source, result: parse(value) })).catch(cause => {
      if (controller.signal.aborted) return undefined
      return { source, failure: say(cause, 'read') }
    }).then(result => {
      if (result && !controller.signal.aborted) setReading(result)
      return result
    })
    return () => controller.abort()
  }, [source, path, attempt, parse, say, held])
  useEffect(() => {
    if (held && path) return currentHost.current.subscribeDocument?.(path, () => setAttempt(count => count + 1))
  }, [path, held, host.subscribeDocument])
  const current = reading?.source === source ? reading : undefined
  const seeded = held && path ? host.heldDocument?.(path) : undefined
  const initial = useMemo(() => seeded !== undefined ? parse(seeded) : undefined, [seeded, parse])
  const result = current?.result ?? (!current?.failure ? initial : undefined)
  const retry = useCallback(() => setAttempt(count => count + 1), [])
  return { result, failure: current?.failure, loading: Boolean(path && !result && !current?.failure), label: request?.loading_label, retry,
    settled: async () => {
      let pending = active.current
      while (pending) {
        const answered = await pending
        if (pending === active.current) return answered?.result
        pending = active.current
      }
      return result
    } }
}

const parseRows = (value: unknown) => catalogRowsFromSchema.parse(value)
const parseValues = (value: unknown) => catalogValuesFromSchema.parse(value)

/** A screen's provider rows, from its `rows_from` request. */
export const useRowsFrom = (host: DashboardHost, document: CatalogScreenDocument | undefined) => useAfterPaint<CatalogRowsFrom>(host, document, document?.rows_from, parseRows)

/** A form's stored values, from its `values_from` request. */
export const useValuesFrom = (host: DashboardHost, document: CatalogScreenDocument | undefined) => useAfterPaint<CatalogValuesFrom>(host, document, document?.values_from, parseValues, true)

/**
 * The document with its stored values: once answered, each named field holds its stored value. Until then the named fields are off and say the loading
 * label; a failure is said in them with a way to read again. `waiting` keeps Save off until the values have arrived.
 */
export function withValuesFrom(document: CatalogScreenDocument, state: Pick<ReturnType<typeof useValuesFrom>, 'result' | 'loading' | 'failure' | 'retry'>): { document: CatalogScreenDocument; waiting?: ValuesWaiting } {
  const request = document.values_from
  if (!request) return { document }
  const named = (key: string) => request.fields.includes(key)
  const answered = state.result
  if (answered) return { document: { ...document, fields: document.fields.map(field => named(field.key) ? { ...field, value: answered[field.key] ?? '' } : field) } }
  return { document: { ...document, fields: document.fields.map(field => named(field.key) ? { ...field, disabled: true, ...state.loading ? { placeholder: request.loading_label } : {} } : field) },
    waiting: { fields: request.fields, failure: state.failure, retry_label: request.retry_label, retry: state.retry } }
}

/** Fields still waiting for their stored values: Save stays off, and a failed read says why and can be read again. */
export type ValuesWaiting = { fields: string[]; failure?: string; retry_label: string; retry(): void }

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
