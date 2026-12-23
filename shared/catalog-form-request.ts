import type { CatalogField } from './catalog-screen'

/** A dotted path into a request body: a numeric step is an array index. */
export function setPath(target: Record<string, unknown>, path: string, value: unknown) {
  const keys = path.split('.')
  const last = keys.pop()!
  let node = target as Record<string, unknown>
  keys.forEach((key, at) => {
    const next = keys[at + 1] ?? last
    node = (typeof node[key] === 'object' && node[key] !== null ? node[key] : node[key] = /^\d+$/.test(next) ? [] : {}) as Record<string, unknown>
  })
  node[last] = value
}
export function getPath(source: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((node, key) => typeof node === 'object' && node !== null ? (node as Record<string, unknown>)[key] : undefined, source)
}

export function catalogListField(field: CatalogField, entries: readonly string[]) {
  const entry = field.entry
  const value = field.submit?.format === 'integer_list' ? entries.map(Number)
    : !entries.length && field.empty_as_null ? null
    : entry ? entries.map((id, index) => ({ [entry.key]: id, ...(index === 0 ? entry.first : entry.rest) })) : entries
  return { key: field.key, section: field.section, value }
}

/**
 * The form's values once `field` has changed. A key it clears is empty while any field that clears that key differs from its saved value. Back at the
 * saved values, a cleared field returns to its own saved value, whatever was chosen meanwhile; a key that is no field (a pin's coordinates) was never in
 * the draft, so once cleared it leaves the draft again and is not sent, and one set meanwhile (a pin a search placed) stays.
 */
export function applyClears(fields: readonly CatalogField[], field: CatalogField, values: Record<string, string>, saved: (field: CatalogField) => string) {
  let next = { ...values }
  const restored: string[] = []
  for (const key of field.clears ?? []) {
    const own = fields.find(other => other.key === key)
    if (fields.some(other => other.clears?.includes(key) && (values[other.key] ?? '') !== saved(other))) next[key] = ''
    else if (own) { next[key] = saved(own); restored.push(key) }
    else if (next[key] === '') { next = Object.fromEntries(Object.entries(next).filter(([other]) => other !== key)); restored.push(key) }
  }
  return { values: next, restored }
}

/** Serialize visible fields and the request fragments owned by their selected choices. */
export function catalogRequestBody(base: Record<string, unknown> | undefined, fields: readonly CatalogField[],
  sent: ReadonlyArray<{ key: string; value: unknown }>, draft: Readonly<Record<string, string>>, shown: (field: CatalogField) => boolean = () => true) {
  const body = structuredClone(base ?? {})
  const optioned = new Set(fields.filter(field => field.choices?.some(choice => choice.body)).map(field => field.key))
  for (const field of fields) {
    const targets = field.place?.targets
    if (!field.disabled && shown(field) && targets?.latitude && targets.longitude &&
      Object.hasOwn(draft, targets.latitude) && Object.hasOwn(draft, targets.longitude)) {
      const latitude = draft[targets.latitude]
      const longitude = draft[targets.longitude]
      setPath(body, targets.latitude, latitude && longitude ? Number(latitude) : null)
      setPath(body, targets.longitude, latitude && longitude ? Number(longitude) : null)
    }
    // A place chosen in the search replaces the address, so its language replaces the stored one's.
    if (!field.disabled && shown(field) && targets?.language_code && Object.hasOwn(draft, targets.language_code)) setPath(body, targets.language_code, draft[targets.language_code] || null)
  }
  for (const field of sent) {
    // An options field is the product save itself: its parts sit at the body's top level.
    const kind = fields.find(entry => entry.key === field.key)
    if (kind?.keep_stored && draft[field.key] === kind.value) continue
    if (kind?.kind === 'options') Object.assign(body, field.value)
    else if (kind?.kind === 'pin') { for (const [axis, degrees] of Object.entries(field.value as Record<string, unknown>)) setPath(body, kind.pin!.target ? `${kind.pin!.target}.${axis}` : axis, degrees) }
    else if (kind?.entry?.into) { const into = getPath(body, kind.entry.into); setPath(body, kind.entry.into, [...Array.isArray(into) ? into : [], ...field.value as unknown[]]) }
    else if (!optioned.has(field.key)) setPath(body, kind?.submit?.key ?? field.key, field.value)
  }
  // A chosen option's own body lands beside its field: a redirect's type sets its status code or its behavior.
  for (const field of fields.filter(entry => optioned.has(entry.key) && !entry.disabled && shown(entry))) {
    const parent = field.key.split('.').slice(0, -1).join('.')
    for (const [key, value] of Object.entries(field.choices?.find(choice => choice.value === draft[field.key])?.body ?? {})) setPath(body, parent ? `${parent}.${key}` : key, value)
  }
  for (const entry of sent) {
    const copy = fields.find(field => field.key === entry.key)?.submit?.copy
    for (const [target, source] of Object.entries(copy ?? {})) {
      const value = getPath(body, source)
      if (value === undefined) throw new Error(`The form's request is missing ${source}`)
      setPath(body, target, value)
    }
  }
  return body
}

/** The exit label and writer share the document's definition of an untouched form. */
export function catalogExitIsEmpty(empty: { field: string; defaults?: Record<string, unknown> } | undefined, values: Record<string, unknown>): boolean {
  if (!empty) return false
  if (!empty.defaults) return !(values[empty.field] ?? getPath(values, empty.field))
  const source = getPath(values, empty.field) ?? Object.fromEntries(Object.entries(values).filter(([key]) => key.startsWith(empty.field + '.')).map(([key, value]) => [key.slice(empty.field.length + 1), value]))
  if (!source || typeof source !== 'object') return true
  const normalized = (value: unknown) => typeof value === 'boolean' ? String(Number(value)) : typeof value === 'string' ? value.trim().replace(/^(true|false)$/, text => text === 'true' ? '1' : '0') : String(value)
  return Object.entries(source).every(([key, value]) => value == null || typeof value === 'string' && !value.trim() || Array.isArray(value) && value.length === 0 || typeof value !== 'object' && Object.hasOwn(empty.defaults!, key) && normalized(value) === normalized(empty.defaults![key]))
}
