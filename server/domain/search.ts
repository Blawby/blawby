import { HTTPError } from 'nitro'
import { SEARCH_ROW_STRIDE, SEARCH_SOURCES } from '~/server/db/search-index'
import { d1JsonStringSet } from '~/server/db/d1-limits'
import { searchWords } from '~/shared/search'

type Source = typeof SEARCH_SOURCES[number]['table']

/** FTS runs once per query word; canonical row lookups start from those hits. */
export function searchMatchSql(query: string, matchingRows: (hits: string) => string, scope: {
  sources: readonly Source[]; organization: string | { sql: string } | null
  /** More `(id, word)` rows, from text the index does not hold. Apart from `matchingRows`, as D1 allows a compound of five. */
  unindexed?: { sql: string; params: string[] }
  /** More terms to look up, keyed after the query's own words, and the `(id, word)` rows made from everything `matched`. */
  derived?: { terms: string[]; sql: string; params: string[] }
}): { sql: string; params: Array<string | number> } | null {
  if (query.length > 200 || query.includes('\0')) throw new HTTPError({ statusCode: 422, message: 'Search for up to 200 characters without null characters', data: { code: 'INVALID_SEARCH', field: 'q' } })
  const words = searchWords(query)
  if (!words.length) return null
  const kinds = scope.sources.map(table => `kind : "t${String(SEARCH_SOURCES.findIndex(source => source.table === table)).padStart(2, '0')};"`).join(' OR ')
  const terms = [...words, ...scope.derived?.terms ?? []].map(word => {
    const points = Array.from(word)
    const term = points.length < 3
      ? `short_grams : "${points.length === 1 ? 'u' : 'b'}${points.map(point => point.codePointAt(0)!.toString(16).padStart(6, '0')).join('')};"`
      : `text : "${word.replaceAll('"', '""')}"`
    const organization = typeof scope.organization === 'string'
      ? ` AND scope : "o${Array.from(new TextEncoder().encode(scope.organization), byte => byte.toString(16).padStart(2, '0')).join('')};"` : ''
    return `(${term}) AND (${kinds})${organization}`
  })
  const expression = scope.organization && typeof scope.organization !== 'string'
    ? `search_word.value || ' AND scope : "o' || lower(hex(${scope.organization.sql})) || ';"'` : 'search_word.value'
  return {
    sql: `WITH search_hits AS MATERIALIZED (
      SELECT search_index.rowid, search_word.key AS word FROM json_each(?) search_word
      CROSS JOIN search_index WHERE search_index MATCH (${expression})
    ), matched AS MATERIALIZED (${scope.unindexed ? `SELECT id, word FROM (${matchingRows('search_hits')}) UNION ALL ${scope.unindexed.sql}` : matchingRows('search_hits')})
    SELECT id FROM ${scope.derived ? `(SELECT id, word FROM matched WHERE word < ${words.length} UNION ALL ${scope.derived.sql})` : 'matched'} GROUP BY id HAVING count(DISTINCT word) = ?`,
    params: [d1JsonStringSet(terms), ...scope.unindexed?.params ?? [], ...scope.derived?.params ?? [], words.length],
  }
}

export function searchIndexMatch(table: Source, alias: string, hit: string): string {
  const lane = SEARCH_SOURCES.findIndex(source => source.table === table)
  return `${alias}.rowid = ${hit}.rowid / ${SEARCH_ROW_STRIDE} AND ${hit}.rowid % ${SEARCH_ROW_STRIDE} = ${lane}`
}

/** One field of an indexed row in the folded letters the index keeps (search-index.ts `fields`, one to a line). */
export function indexedFieldSql(table: Source, alias: string, field: string): string {
  const lane = SEARCH_SOURCES.findIndex(source => source.table === table)
  const position = (SEARCH_SOURCES[lane]!.fields as readonly string[]).indexOf(field)
  if (position < 0) throw new Error(`${table} has no indexed field ${field}`)
  let lines = `SELECT text || char(10) AS lines FROM search_index WHERE rowid = ${alias}.rowid * ${SEARCH_ROW_STRIDE} + ${lane}`
  for (let line = 0; line < position; line++) lines = `SELECT substr(lines, instr(lines, char(10)) + 1) AS lines FROM (${lines})`
  return `(SELECT substr(lines, 1, instr(lines, char(10)) - 1) FROM (${lines}))`
}

/** Fields the index does not hold, one to a line, in the letters it folds to. */
export function foldedFieldsSql(fields: string[]): string {
  const text = fields.map(field => `COALESCE(${field}, '')`).join(' || char(10) || ')
  return `(WITH RECURSIVE input(text) AS MATERIALIZED (SELECT ${text}),
      characters(position, folded) AS (
        SELECT 0, ''
        UNION ALL
        SELECT position + 1, COALESCE(
          json_extract((SELECT characters FROM search_character_folds), '$."' || unicode(substr(input.text, position + 1, 1)) || '"'),
          substr(input.text, position + 1, 1))
        FROM characters CROSS JOIN input WHERE position < length(input.text)
      )
      SELECT group_concat(folded, '' ORDER BY position) FROM characters)`
}

/** Match a small scoped projection, including fields without an FTS index (such as a home address). */
export function searchFieldsMatchSql(query: string, fields: string[]): { sql: string; params: string[] } | null {
  const words = searchWords(query)
  if (!words.length) return null
  return {
    sql: `(WITH shown(folded) AS MATERIALIZED (SELECT ${foldedFieldsSql(fields)}) SELECT NOT EXISTS (SELECT 1 FROM json_each(?) word, shown WHERE instr(shown.folded, word.value) = 0))`,
    params: [JSON.stringify(words)],
  }
}
