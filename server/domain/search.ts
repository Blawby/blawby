import { HTTPError } from 'nitro'
import { SEARCH_ROW_STRIDE, SEARCH_SOURCES } from '~/server/db/search-index'
import { d1JsonStringSet } from '~/server/db/d1-limits'
import { searchWords } from '~/shared/search'

/** The first word exposed by stayGuestFirstName, using JavaScript's whitespace code points. */
export function guestFirstNameSql(name: string): string {
  const spaces = '9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279'
  const trimmedName = `ltrim(${name}, char(${spaces}))`
  return `substr(${trimmedName}, 1, (SELECT min(at) FROM (
    SELECT instr(${trimmedName} || ' ', char(value)) AS at FROM json_each('[${spaces}]')
  ) WHERE at > 0) - 1)`
}

type Source = typeof SEARCH_SOURCES[number]['table']

/** FTS runs once per query word; canonical row lookups start from those hits. */
export function searchMatchSql(query: string, matchingRows: (hits: string) => string, scope: {
  sources: readonly Source[]; organization: string | { sql: string } | null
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
  const searchHits = `WITH search_hits AS MATERIALIZED (
    SELECT search_index.rowid, search_word.key AS word FROM json_each(?) search_word
    CROSS JOIN search_index WHERE search_index MATCH (${expression})
  )`
  const matched = matchingRows('search_hits')
  const termsJson = d1JsonStringSet(terms)
  if (words.length === 1 && !scope.derived) {
    return { sql: `${searchHits} SELECT DISTINCT id FROM (${matched})`, params: [termsJson] }
  }
  return {
    sql: `${searchHits}, matched AS MATERIALIZED (${matched})
    SELECT id FROM ${scope.derived ? `(SELECT id, word FROM matched WHERE word < ${words.length} UNION ALL ${scope.derived.sql})` : 'matched'} GROUP BY id HAVING count(DISTINCT word) = ?`,
    params: [termsJson, ...scope.derived?.params ?? [], words.length],
  }
}

export function searchIndexMatch(table: Source, alias: string, hit: string): string {
  const lane = SEARCH_SOURCES.findIndex(source => source.table === table)
  return `${alias}.rowid = ${hit}.rowid / ${SEARCH_ROW_STRIDE} AND ${hit}.rowid % ${SEARCH_ROW_STRIDE} = ${lane}`
}

/** A text without an FTS index, folded as the index folds one. */
export const foldedTextSql = (text: string) => {
  const character = 'substr(input.text, position + 1, 1)'
  return `(WITH RECURSIVE input(text) AS MATERIALIZED (SELECT ${text}),
      characters(position, folded) AS (
        SELECT 0, ''
        UNION ALL
        SELECT position + 1, CASE WHEN unicode(${character}) < 128 THEN lower(${character})
          ELSE COALESCE(json_extract((SELECT characters FROM search_character_folds), '$."' || unicode(${character}) || '"'), ${character}) END
        FROM characters CROSS JOIN input WHERE position < length(input.text)
      ) SELECT CASE WHEN length(CAST(text AS BLOB)) = length(text) THEN lower(text)
        ELSE (SELECT group_concat(folded, '' ORDER BY position) FROM characters) END FROM input)`
}

/** Match a small scoped projection, including fields without an FTS index (such as a home address). */
export function searchFieldsMatchSql(query: string, fields: string[]): { sql: string; params: string[] } | null {
  const words = searchWords(query)
  if (!words.length) return null
  const text = fields.map(field => `COALESCE(${field}, '')`).join(' || char(10) || ')
  return {
    sql: `(WITH candidate(value) AS MATERIALIZED (SELECT ${foldedTextSql(text)})
      SELECT NOT EXISTS (
        SELECT 1 FROM json_each(?) word WHERE instr(candidate.value, word.value) = 0
      ) FROM candidate)`,
    params: [JSON.stringify(words)],
  }
}
