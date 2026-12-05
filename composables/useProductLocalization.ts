
type Field = { key: string }
const isResponse = (value: unknown): value is { localization: { values: Record<string, unknown> } } => isRecord(value) && isRecord(value.localization) && isRecord(value.localization.values)

/**
 * Loads and saves one product's translations. The resource writer replaces the whole snapshot, so a save carries
 * the translations of everything the screen does not show (marketing features, unit label, questions) unchanged.
 */
export function useProductLocalization(target: () => { organization_id: string; resource_id: string; fields: readonly Field[] } | undefined) {
  const dashboardApi = useDashboardApi()
  const current = () => target() ?? (() => { throw new Error('No product is being translated') })()
  const path = (locale: string) => `/api/editor/organizations/${encodeURIComponent(current().organization_id)}/localization/product/${encodeURIComponent(current().resource_id)}/${encodeURIComponent(locale)}`
  let state: { locale: string; values: Record<string, unknown> } | null = null

  async function load(locale: string): Promise<Record<string, unknown>> {
    state = null
    try {
      const response = await dashboardApi<{ localization: { values: Record<string, unknown> } }>(path(locale), { validate: isResponse })
      state = { locale, values: structuredClone(response.localization.values) }
      const values = { ...response.localization.values }
      const details = isRecord(values.details) ? values.details : {}
      for (const [handle, value] of Object.entries(details)) values[`detail:${handle}`] = value
      delete values.details
      return values
    } catch (cause) {
      // A language with no translation yet starts empty.
      if (isRecord(cause) && cause.statusCode === 404) {
        state = { locale, values: {} }
        return {}
      }
      throw cause
    }
  }

  async function save(locale: string, submitted: Record<string, unknown>): Promise<void> {
    if (!state || state.locale !== locale) throw new Error('Choose the language again before saving.')
    const values = Object.fromEntries(['name', 'description', 'marketing_features', 'unit_label', 'details', 'questions']
      .filter(key => Object.hasOwn(state!.values, key)).map(key => [key, structuredClone(state!.values[key])]))
    const details = isRecord(values.details) ? values.details : {}
    for (const field of current().fields) {
      const detail = field.key.startsWith('detail:')
      const key = detail ? field.key.slice('detail:'.length) : field.key
      const target = detail ? details : values
      const value = submitted[field.key]
      if (typeof value === 'string' && value.trim() || Array.isArray(value) && value.length) target[key] = value
      else {
        const prior = target[key]
        if (typeof prior === 'string' && prior.trim() || Array.isArray(prior) && prior.length) Reflect.deleteProperty(target, key)
      }
    }
    if (Object.keys(details).length || Object.hasOwn(values, 'details')) values.details = details
    const response = await dashboardApi(path(locale), { method: 'PUT', body: { values }, validate: isResponse })
    state = { locale, values: structuredClone(response.localization.values) }
  }

  return { load, save }
}
