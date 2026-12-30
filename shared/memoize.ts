/**
 * Calls `compute` once per key and returns the first result thereafter. A locale-keyed table is built when a locale first asks for it,
 * not when the module loads; this is the whole of what `@vueuse/core` was imported for, and importing it evaluated that entire library at Worker startup.
 */
export function memoize<Args extends unknown[], Result>(compute: (...args: Args) => Result, options: { getKey: (...args: Args) => string }): (...args: Args) => Result {
  const results = new Map<string, Result>()
  return (...args) => {
    const key = options.getKey(...args)
    if (!results.has(key)) results.set(key, compute(...args))
    return results.get(key) as Result
  }
}
