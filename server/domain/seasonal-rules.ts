import { executeBatch, queryAll, type BatchQuery, type DbClient } from '~/server/db'
import { count, fail, homeToday, requireManager, seasonalRulesFrom, seasonalRulesQuery, setStayNightsAtHomes, type SeasonalRule, type StayAccess } from '~/server/domain/stays'
import { MAX_STAY_NIGHTS, SEASONAL_PRICE_CHANGE, STAY_CALENDAR_DAYS, STAY_RESTRICTED_WEEKDAY_FIELDS, isStayWeekdayList, parseStayCalendarRules } from '~/shared/bookings'
import { addLocalDays } from '~/shared/calendar-date'

/** The business's seasonal rules, and the dates each is on: runs of nights at a home, `to` the morning after the last. */
export interface SeasonalRuleDates { seasonal_rule_id: string; product_id: string; internal_name: string; from: string; to: string }

/** The whole-business rules belong to those who manage every home. */
export function requireSeasonalRules(access: StayAccess) {
  requireManager(access)
  if (access.listingId) fail(403, 'STAY_ROLE_REQUIRED', 'Only workspace owners and admins can change seasonal rules')
}

/** The earliest date still today at any home. */
const yesterday = () => addLocalDays(new Date().toISOString().slice(0, 10), -1)

export function seasonalRulesQueries(organization: BatchQuery): BatchQuery[] {
  return [seasonalRulesQuery(organization), {
    query: `SELECT night.seasonal_rule_id, night.product_id, home.internal_name, min(night.date) AS "from", date(max(night.date), '+1 day') AS "to"
      FROM (SELECT n.seasonal_rule_id, n.product_id, n.date, julianday(n.date) - row_number() OVER (PARTITION BY n.seasonal_rule_id, n.product_id ORDER BY n.date) AS run
        FROM seasonal_rules r JOIN product_nights n ON n.seasonal_rule_id = r.id AND n.date >= ? WHERE r.organization_id = ${organization.query}) night
      JOIN product_stay_configs home ON home.product_id = night.product_id
      JOIN products p ON p.id = night.product_id AND p.removed_at IS NULL
      GROUP BY night.seasonal_rule_id, night.product_id, night.run ORDER BY 4, home.internal_name`,
    params: [yesterday(), ...organization.params ?? []],
  }]
}

export function readSeasonalRules([rules, dates]: Array<{ results: unknown[] }>) {
  const byRule = Map.groupBy(dates!.results as SeasonalRuleDates[], row => row.seasonal_rule_id)
  return seasonalRulesFrom(rules).map(rule => ({ ...rule, dates: (byRule.get(rule.id) ?? []).map(({ seasonal_rule_id: _rule, ...run }) => run) }))
}

export async function listSeasonalRules(db: DbClient, access: StayAccess) {
  requireSeasonalRules(access)
  return readSeasonalRules(await executeBatch(db, seasonalRulesQueries({ query: '?', params: [access.organizationId] }), { operation: 'Read seasonal rules' }))
}

const FIELDS = ['name', 'price_change_percent', 'min_nights', 'day_of_week_min_nights', 'max_nights', ...STAY_RESTRICTED_WEEKDAY_FIELDS] as const

/** A rule as sent: a field left out keeps its value, and null clears it. */
function ruleFrom(input: Record<string, unknown>, current: SeasonalRule | null, id: string): SeasonalRule {
  const unknown = Object.keys(input).find(key => !(FIELDS as readonly string[]).includes(key))
  if (unknown) fail(422, 'INVALID_STAY_FIELD', `${unknown} is not a seasonal rule setting`, unknown)
  const sent = <Key extends keyof SeasonalRule>(key: Key) => input[key] === undefined ? current?.[key] ?? null : input[key]
  const whole = (key: 'price_change_percent' | 'min_nights' | 'max_nights', min: number, max: number) => {
    const value = sent(key)
    return value === null ? null : count(value, key, min, max)
  }
  const name = typeof sent('name') === 'string' ? (sent('name') as string).trim() : ''
  if (!name || name.length > 100) fail(422, 'INVALID_STAY_FIELD', 'Name the season in up to 100 characters', 'name')
  const weekdays = (key: typeof STAY_RESTRICTED_WEEKDAY_FIELDS[number]) => {
    const value = sent(key) ?? []
    if (!isStayWeekdayList(value)) fail(422, 'INVALID_STAY_FIELD', `${key} must list distinct whole numbers from 0 (Sunday) to 6 (Saturday)`, key)
    return [...value].sort()
  }
  const byDay = parseStayCalendarRules({ day_of_week_min_nights: sent('day_of_week_min_nights') })?.day_of_week_min_nights
  const rule: SeasonalRule = {
    id, name, price_change_percent: whole('price_change_percent', SEASONAL_PRICE_CHANGE.min, SEASONAL_PRICE_CHANGE.max) || null,
    min_nights: whole('min_nights', 1, MAX_STAY_NIGHTS), day_of_week_min_nights: byDay?.some(nights => nights !== -1) ? byDay : null, max_nights: whole('max_nights', 1, MAX_STAY_NIGHTS),
    restricted_checkin_weekdays: weekdays('restricted_checkin_weekdays'), restricted_checkout_weekdays: weekdays('restricted_checkout_weekdays'),
  }
  if (rule.price_change_percent === null && rule.min_nights === null && rule.day_of_week_min_nights === null && rule.max_nights === null
    && !rule.restricted_checkin_weekdays.length && !rule.restricted_checkout_weekdays.length) fail(422, 'INVALID_STAY_FIELD', 'Set a price change or a stay rule for the season', 'price_change_percent')
  if (rule.max_nights !== null && Math.max(rule.min_nights ?? 1, ...rule.day_of_week_min_nights ?? []) > rule.max_nights) {
    fail(422, 'INVALID_STAY_FIELD', 'The maximum nights must be at least the minimum nights', 'max_nights')
  }
  return rule
}

/** The writes of each home whose coming nights hold a rule: one for each stretch the calendar writes at once, leaving out the nights between them that do not. */
async function nightsHolding(db: DbClient, organizationId: string, ruleId: string, seasonal_rule_id: string | null) {
  const rows = await queryAll<{ product_id: string; timezone: string; date: string }>(db, `SELECT n.product_id, l.timezone, n.date FROM product_nights n
    JOIN products p ON p.id = n.product_id AND p.removed_at IS NULL
    JOIN product_stay_configs c ON c.product_id = n.product_id JOIN business_locations l ON l.organization_id = c.organization_id AND l.id = c.location_id
    WHERE n.seasonal_rule_id = ? AND n.organization_id = ? AND n.date >= ? ORDER BY n.product_id, n.date`, [ruleId, organizationId, yesterday()])
  return [...Map.groupBy(rows, row => row.product_id)].flatMap(([product_id, nights]) => {
    const today = homeToday(nights[0]!.timezone)
    const held = new Set(nights.map(night => night.date).filter(date => date >= today))
    const inputs: Array<{ product_id: string; from: string; to: string; exclude_dates: string[]; seasonal_rule_id: string | null }> = []
    for (const date of held) {
      const last = inputs.at(-1)
      if (last && date < addLocalDays(last.from, STAY_CALENDAR_DAYS)) {
        for (let between = last.to; between < date; between = addLocalDays(between, 1)) last.exclude_dates.push(between)
        last.to = addLocalDays(date, 1)
      } else inputs.push({ product_id, from: date, to: addLocalDays(date, 1), exclude_dates: [], seasonal_rule_id })
    }
    return inputs
  })
}

type SeasonalEnv = Parameters<typeof setStayNightsAtHomes>[1]

async function writeRule(db: DbClient, env: SeasonalEnv, access: StayAccess, nights: Awaited<ReturnType<typeof nightsHolding>>, rule: SeasonalRule | null, writes: BatchQuery[]) {
  if (nights.length) return setStayNightsAtHomes(db, env, access, nights, { requireUnbooked: false, seasonalRule: { rule, writes } })
  await executeBatch(db, writes, { operation: 'Save seasonal rule' })
  return []
}

/** Name a season's price and stay rules, or change them: every coming night it is on takes the change in the same write. */
export async function saveSeasonalRule(db: DbClient, env: SeasonalEnv, access: StayAccess, input: Record<string, unknown>, id: string | null = null) {
  requireSeasonalRules(access)
  const rules = await listSeasonalRules(db, access)
  const current = id === null ? null : rules.find(rule => rule.id === id) ?? fail(404, 'SEASONAL_RULE_NOT_FOUND', 'That seasonal rule was not found', 'seasonal_rule_id')
  const rule = ruleFrom(input, current, id ?? crypto.randomUUID())
  if (rules.some(other => other.id !== rule.id && other.name === rule.name)) fail(409, 'SEASONAL_RULE_EXISTS', `There is already a seasonal rule named ${rule.name}`, 'name')
  const now = new Date().toISOString()
  const values = [rule.name, rule.price_change_percent, rule.min_nights, rule.day_of_week_min_nights && JSON.stringify(rule.day_of_week_min_nights), rule.max_nights,
    JSON.stringify(rule.restricted_checkin_weekdays), JSON.stringify(rule.restricted_checkout_weekdays), now, access.actorId]
  const homes = await writeRule(db, env, access, current ? await nightsHolding(db, access.organizationId, rule.id, rule.id) : [], rule, [current ? {
    query: `UPDATE seasonal_rules SET ${FIELDS.map(field => `${field} = ?`).join(', ')}, updated_at = ?, updated_by = ? WHERE organization_id = ? AND id = ?`,
    params: [...values, access.organizationId, rule.id],
  } : {
    query: `INSERT INTO seasonal_rules (${FIELDS.join(', ')}, updated_at, updated_by, created_at, created_by, organization_id, id) VALUES (${FIELDS.map(() => '?').join(', ')}, ?, ?, ?, ?, ?, ?)`,
    params: [...values, now, access.actorId, access.organizationId, rule.id],
  }])
  return { seasonal_rule: rule, homes: homes.map(({ product_id, channel_push }) => ({ product_id, channel_push })) }
}

/** Delete a season: its coming nights return to each listing's own settings, and nights already past keep what they were sold at. */
export async function deleteSeasonalRule(db: DbClient, env: SeasonalEnv, access: StayAccess, id: string) {
  requireSeasonalRules(access)
  if (!(await listSeasonalRules(db, access)).some(rule => rule.id === id)) fail(404, 'SEASONAL_RULE_NOT_FOUND', 'That seasonal rule was not found', 'seasonal_rule_id')
  const homes = await writeRule(db, env, access, await nightsHolding(db, access.organizationId, id, null), null, [
    { query: 'UPDATE product_nights SET seasonal_rule_id = NULL WHERE organization_id = ? AND seasonal_rule_id = ?', params: [access.organizationId, id] },
    { query: 'DELETE FROM seasonal_rules WHERE organization_id = ? AND id = ?', params: [access.organizationId, id] },
  ])
  return { seasonal_rule_id: id, homes: homes.map(({ product_id, channel_push }) => ({ product_id, channel_push })) }
}
