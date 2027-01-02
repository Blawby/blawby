import { platformText } from '~/shared/platform-locales'
import { memoize } from '~/shared/memoize'
import type { ProductKind } from '~/shared/product-details'
import { todayIcon, type TodayIcon } from '~/shared/dashboard-today'
import { isPlatformMessageAuthor, PLATFORM_MESSAGE_AUTHOR_KINDS_SQL } from '~/shared/messages-contract'
import { HTTPError } from 'nitro'
import { BOOKING_ENDS_SQL, bookingDay, parseGuestRequest, stayRequestPayBySql, stayRequestRespondBySql } from '~/server/domain/requests'
import {
  MEMBER_REPLY_EVENT, MIRRORED_EVENT, OPENING_EVENT, AIRBNB_SUPPORT_CONVERSATION_SQL, HELP_FORM_CASE_SQL, SUPPORT_CONVERSATION_SQL,
  addressedToSql, archiveQuery, muteQuery, isEventMessage, conversationAccessDenied, participantGuard, guestConversationMemberSql, guestVisibleSql, listUnreadIds, messageHasContentSql, newestNewsSql, unreadSql, type ConversationGuard, type MessageRow,
} from '~/server/domain/conversations'
import { messagePreview } from './attachments'
import { markedDeliverySql, REPLY_PURPOSES_SQL } from './deliveries'
import { conversationGuestName } from './inbox'
import { executeBatch, queryAll, queryFirst, withCte, type BatchQuery, type DbClient } from '~/server/db'
import { d1JsonStringSet } from '~/server/db/d1-limits'
import type { GuestThreadSubmissionType, InboxFilterKind, InboxRow, ListGuestThreadsOptions } from './types'
import { messageTimes } from '~/shared/message-times'
import { calendarDate, clockTime, conversationEventActor, conversationEventText, firstName, initial, jobNotice, jobTitle, type JobFacts, messageDayWords, providerInstant, stayWhen, visitWhen } from './presentation'
import { formatCalendarRange } from '~/utils/timezone'
import { productCoverPlacementIdSql } from '~/server/utils/media-asset-manager'
import { pastByRuleSql, pastSql, resolveGuestThreadMailbox, type GuestThreadMailbox } from './mailbox'
import { foldedTextSql, searchIndexMatch, searchMatchSql } from '~/server/domain/search'
import { jobLineText, type JobLine, jobAssigneeSeatedSql, jobBookingIdSql, jobPostAssigneeSql, jobPostMatchSql, JOB_TASK_KINDS, OWED_FIRST_SQL, owedTaskSql, owedWork, type OwedTask, PRIORITY_TASK_KINDS, joinedTaskScopeSql, taskScopeSql, withClock, taskStatusLabelKey, TURNOVER_TITLE_MARKERS, turnoverDetail, turnoverGuestSql, turnoverTitleForms, turnoverTitleFormSql, turnoverWindow, type TaskKind, type TaskStatus } from '~/server/domain/tasks'
import { isOrganizationWideRole, roleMatchesSql, rolesAllowing, workspaceManagementRoles } from '~/utils/organization-access'
import { BATCH_VIEWER, conversationBookingDetailsSql, ownConversationBookingSql } from '~/server/utils/member-access'
import { foldSearchText, searchWords } from '~/shared/search'
import { bookingAssignedMemberSql } from '~/server/utils/provider-allocation'

/**
 * The booking a conversation is about.
 *
 * A conversation carries no time, party size or status of its own, so lists
 * read them from the booking it names. `ends_at` is the end SQL compares (a
 * nights booking's end stored as a day reads as that day's last moment
 * anywhere); `stored_starts_at`/`stored_ends_at` are as stored, read in
 * `timezone`. A conversation with no booking yields NULLs, and the surface
 * says it has no booking rather than printing a fabricated slot.
 */
/** Built when read: requests.ts reaches this module through payments and notifications (the app badge). */
/** A session's conversation is about its session (`ps`) and every booking in it, so it names no booking. */
const operationalRecordSql = () => `
  LEFT JOIN bookings op ON op.id = gt.booking_id AND op.organization_id = gt.organization_id
  LEFT JOIN product_sessions ps ON gt.kind = 'session' AND ps.organization_id = gt.organization_id AND ps.id = gt.product_session_id`
const RECORD_UNIT_SQL = "CASE WHEN ps.id IS NOT NULL THEN 'slot' WHEN op.id IS NULL THEN NULL WHEN op.product_session_id IS NULL THEN 'nights' ELSE 'slot' END"

/** Business inbox labels use the home's private identity; buyer labels keep the location's public title. */
function threadLocationTitleSql(buyerAudience = false): string {
  if (buyerAudience) return 'bl.title'
  return `CASE WHEN (${RECORD_UNIT_SQL}) = 'nights' OR channel.product_id IS NOT NULL
    THEN (SELECT home.internal_name FROM product_stay_configs home WHERE home.organization_id = gt.organization_id
      AND home.product_id = COALESCE(op.product_id, channel.product_id)) ELSE bl.title END`
}

/**
 * The mailbox filter, `resolveGuestThreadMailbox` said to the database
 * (mailbox.ts `pastSql`) for the viewer `me`. A blocked guest's conversation
 * is in Blocked only, and a list with no mailbox leaves it out. A guest's own
 * inbox has no archive and reads the same quiet rule.
 */
function mailboxWhere(mailbox: GuestThreadMailbox | null, now: string, buyerAudience = false): { sql: string; params: string[] } {
  if (buyerAudience) {
    if (mailbox === null) return { sql: '', params: [] }
    const rule = pastByRuleSql(now)
    return { sql: ` AND ${mailbox === 'current' ? 'NOT ' : ''}${rule.sql}`, params: rule.params }
  }
  if (mailbox === 'blocked') return { sql: ' AND gt.blocked_at IS NOT NULL', params: [] }
  if (mailbox === null) return { sql: ' AND gt.blocked_at IS NULL', params: [] }
  const past = pastSql(now)
  return { sql: ` AND gt.blocked_at IS NULL AND ${mailbox === 'current' ? 'NOT ' : ''}${past.sql}`, params: past.params }
}

/** A stay's conversation: its booking is a home's nights, or it is an Airbnb conversation whose guest has not booked yet (an inquiry). Never NULL, so an Instagram or Facebook conversation, which has no booking, is listed with bookings rather than in neither. */
const STAY_CONVERSATION_SQL = `(gt.kind = 'booking' AND (COALESCE((${RECORD_UNIT_SQL}) = 'nights', 0) OR ((${RECORD_UNIT_SQL}) IS NULL AND EXISTS (SELECT 1 FROM channel_threads stay_channel WHERE stay_channel.conversation_id = gt.id AND stay_channel.provider = 'channex'))))`

/**
 * Every booking is a conversation in the inbox from the moment it is made, a stay's as much as any other, as Airbnb lists every reservation.
 * A checkout's conversation waits on the guest: it is a conversation once payment has created its booking.
 */
const HAS_CONVERSATION_SQL = `(gt.kind = 'team' OR json_extract(gt.payload_json, '$.provenance.creation_kind') IS NOT 'checkout' OR gt.booking_id IS NOT NULL)`
/** The name a session guest's message is from: the booking it came from by email, or the booking whose guest wrote it. */
export const SESSION_AUTHOR_NAME_SQL = (conversation: string, message: string) => `SELECT NULLIF(TRIM(json_extract(bc.payload_json, '$.guest.name')), '')
  FROM bookings sb JOIN conversations bc ON bc.organization_id = sb.organization_id AND bc.booking_id = sb.id AND bc.kind = 'booking'
  WHERE sb.organization_id = ${conversation}.organization_id AND sb.product_session_id = ${conversation}.product_session_id
    AND (sb.id = json_extract(${message}.payload_json, '$.booking_id') OR bc.user_id = ${message}.author_user_id)
  ORDER BY sb.id = json_extract(${message}.payload_json, '$.booking_id') DESC, sb.status = 'confirmed' DESC LIMIT 1`
/** A session's conversation is listed once someone has written in it; until then the session itself is where it is opened. */
const SESSION_WRITTEN_SQL = `(gt.kind <> 'session' OR EXISTS (SELECT 1 FROM messages written WHERE written.conversation_id = gt.id))`

/** A conversation's type as the inbox filters it: a contact, a stay's, or any other booking's. */
function threadTypeWhere(type: GuestThreadSubmissionType): string {
  if (type === 'contact') return " AND gt.kind = 'contact'"
  if (type === 'stay') return ` AND gt.kind = 'booking' AND ${STAY_CONVERSATION_SQL}`
  return ` AND (gt.kind = 'session' OR (gt.kind = 'booking' AND NOT ${STAY_CONVERSATION_SQL}))`
}

/** A job's conversation is the team conversation Blawby posted the job in: a clean, or a repair (cleaner-jobs.ts `postJobs`, keyed by tasks.ts `jobKey`): one seek per team conversation in the unique index of `messages.dedupe_key`, written by team-messages.ts `teamMessageKey`. */
const jobPostSql = (thread: string) => `job.dedupe_key > 'team:' || ${thread}.id || ':job:' AND job.dedupe_key < 'team:' || ${thread}.id || ':job;'`
const jobConversationSql = (thread: string) => `EXISTS (SELECT 1 FROM messages job WHERE ${jobPostSql(thread)})`
/** A job this member may see, by the task list's own rule. `m` is their membership. */
const jobVisibleSql = (task: string, user: string) => taskScopeSql(task, () => ({ organization: `${task}.organization_id`, user, member: 'm.id', organizationWide: roleMatchesSql('m.role', rolesAllowing({ task: ['assign'] })) }), JOB_TASK_KINDS)
/** The jobs posted in a conversation, each by its post's key. */
const postedJobsSql = (thread: string) => `messages job CROSS JOIN tasks t ON t.organization_id = ${thread}.organization_id AND t.id = substr(job.dedupe_key, length('team:' || ${thread}.id || ':job:') + 1,
          instr(substr(job.dedupe_key, length('team:' || ${thread}.id || ':job:') + 1), ':') - 1) WHERE ${jobPostSql(thread)}`
/** The last a job's conversation was told of a job: what someone who may see none of its jobs reads of the one they had. */
const toldJobSql = (thread: string, id = 'id') => `(SELECT told.id FROM messages told WHERE told.conversation_id = ${thread}.${id} AND told.author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL})
      AND json_type(told.payload_json, '$.job') = 'object' ORDER BY told.sequence DESC LIMIT 1)`
/**
 * The job a team conversation's row is titled by: of the jobs posted there that the viewer may see, the newest one still open and posted
 * there now (tasks.ts `jobPostMatchSql`), whatever the last message is about. With none open, the one the last message is about, else the last
 * posted. With none they may see, the row is the job as they were last told of it (`told_job`). A post's key is
 * `job:<task>:<product>`.
 */
const jobTaskSql = () => `
    LEFT JOIN tasks job_task ON gt.kind = 'team' AND job_task.organization_id = gt.organization_id AND job_task.id = (
      SELECT id FROM (SELECT t.id, job.sequence, COALESCE(instr(latest.dedupe_key, t.id), 0) > 0 AS told_last, t.status = 'open' AND ${jobPostMatchSql('t', 'job')} AS held
        FROM ${postedJobsSql('gt')} AND ${joinedTaskScopeSql('t', JOB_TASK_KINDS)}) ORDER BY held DESC, NOT held AND told_last DESC, sequence DESC LIMIT 1)
    LEFT JOIN messages told_job ON told_job.id = CASE WHEN gt.kind = 'team' AND job_task.id IS NULL AND ${jobConversationSql('gt')} THEN ${toldJobSql('gt')} END`

/** What the post of every clean says after the guest's first name, whoever leaves and whichever home (cleaner-jobs.ts posts it in English), as the index folds it. */
const cleanPostWords = memoize(() => foldSearchText(platformText('en', 'cms.task_clean_home_after_guest_checks_out', { home: '|', guest: '|', when: '|' }).split('|')[2]!.replace(/[^\p{L}\s]/gu, '').trim()), { getKey: () => 'en' })
/** A keyboard types ' where a title has ’. One character for one, so a position in the text holds. */
const straightQuotes = (text: string) => text.replaceAll('’', "'")
/** Scripts written without spaces, where two characters already say as much as three letters. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u
type CleanTitleForm = { named: number; many: number; tokens: string[][]; countPhrase: string | undefined }
const cleanTitleForms = new Map<string, CleanTitleForm[]>()
/** The forms a clean's title takes in a language ("Clean up after a guest", "… Omar’s group of 2"), each word split around the name and the number. */
function cleanTitleFormsIn(locale: string): CleanTitleForm[] {
  const [, count] = TURNOVER_TITLE_MARKERS
  let forms = cleanTitleForms.get(locale)
  if (!forms) {
    forms = turnoverTitleForms(locale).map(({ group, title, ...form }) => ({
      ...form,
      tokens: straightQuotes(foldSearchText(title)).split(/\s+/).map(token => token.split(/([\uE000\uE001])/).filter(Boolean)),
      countPhrase: straightQuotes(foldSearchText(group)).split(/\S*\uE000\S*/).find(part => part.includes(count))?.trim(),
    }))
    cleanTitleForms.set(locale, forms)
  }
  return forms
}

/**
 * A clean is titled in the reader's language when it is read ("Clean up after Omar's group of 2"); the index holds its post, with the guest
 * and home, but not the rest. The query's words the title's own words answer are settled here, against each form the title takes; in SQL they
 * only ask that a conversation the index found is a clean titled in that form. A name inside a word ("omar's") is looked up where the post
 * says it. Null when no word is the title's.
 */
function cleanTitleWords(query: string, locale: string, user: string): { terms: string[]; sql: string; params: string[] } | null {
  const [NAME, COUNT] = TURNOVER_TITLE_MARKERS
  const words = searchWords(query)
  const forms = cleanTitleFormsIn(locale)
  const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')
  const anyOf = (texts: string[]) => `(?:${texts.map(escaped).join('|')})`
  type Answer = { named: number; many: number; word: number; party: string | null; name: string | null; /** Said in full, or the word being typed. */ whole: boolean }
  // A number in the localized group phrase belongs to the title. A checkout on the 30th must not make "group of 3" match two guests.
  const phrase = ` ${straightQuotes(foldSearchText(query)).trim().replace(/\s+/g, ' ')} `
  const party = words.find(word => /^\d+$/.test(word) && forms.some(({ countPhrase }) => {
    if (!countPhrase || countPhrase === COUNT) return false
    if (phrase.includes(` ${countPhrase.replace(COUNT, word)} `)) return true
    // A partial “grupo de Dee de 3” still says “grupo”. “Limpiar después de 10” can refer to the checkout time.
    const before = countPhrase.split(COUNT)[0]!
    return before !== '' && phrase.endsWith(` ${before}${word} `) && words.some(term =>
      forms.every(form => form.tokens.some(parts => parts.includes(term)) === Boolean(form.many)))
  }))
  const answers: Answer[] = forms.flatMap(({ named, many, tokens }) => tokens.flatMap(parts => words.flatMap((typed, word): Answer[] => {
    const text = straightQuotes(typed)
    const typing = word === words.length - 1 && Array.from(text).length >= (UNSPACED.test(text) ? 2 : 3)
    const answer = { named, many, word, party: party ? `*${party}*` : null, name: null, whole: true }
    const said = parts.filter(part => part !== NAME && part !== COUNT && part.includes(text))
    if (said.length) return [{ ...answer, whole: said.some(part => part === text || typing && part.startsWith(text)) }]
    if (parts.includes(COUNT) && /^\d+$/.test(text)) return [{ ...answer, party: `*${text}*` }]
    // A word across the name or number and the words around them, wherever it starts and ends: "omar's", "deeさんのグループ2名". A language written
    // without spaces lets it be read several ways; the post settles which name is the guest's.
    const readings: Answer[] = []
    for (let from = 0; from < parts.length; from++) for (let to = from + 1; to < parts.length; to++) {
      const pattern = parts.slice(from, to + 1).map((part, at) => part === NAME ? '(?<name>.+?)' : part === COUNT ? '(?<count>\\d+)'
        : at === 0 ? `(?<start>${anyOf(Array.from(part, (_, start) => part.slice(start)))})` : from + at === to ? `(?<end>${anyOf(Array.from(part, (_, end) => part.slice(0, part.length - end)))})` : escaped(part)).join('')
      const match = new RegExp(`^${pattern}$`, 'du').exec(text)
      if (!match) continue
      const found = match.groups!, name = match.indices!.groups!.name
      readings.push({ ...answer, name: name ? typed.slice(...name) : null, whole: (found.start ?? parts[from]) === parts[from] && (typing || (found.end ?? parts[to]) === parts[to]), party: found.count === undefined ? answer.party : `${parts[from] === COUNT ? '*' : ''}${found.count}${parts[to] === COUNT ? '*' : ''}` })
    }
    return readings
  })))
  if (!answers.length) return null
  // The index finds the candidates by the words only it can answer, else by the name inside a word, else, when the title's words are said in
  // full or being typed, by what every clean's post says.
  const indexed = words.flatMap((_, word) => answers.some(answer => answer.word === word) ? [] : [word])
  const names = [...new Set(answers.flatMap(answer => answer.name ?? []))]
  const everyClean = !indexed.length && forms.some(form => words.every((_, word) => answers.some(answer => answer.word === word && answer.whole && answer.name === null && answer.named === form.named && answer.many === form.many)))
  const terms = [...names.map(name => `${name} ${cleanPostWords()}`), ...everyClean ? [cleanPostWords()] : []]
  const candidates = indexed.length ? `SELECT id FROM matched WHERE word IN (${indexed.join()}) GROUP BY id HAVING count(DISTINCT word) = ${indexed.length}` : `SELECT DISTINCT id FROM matched WHERE word >= ${words.length}`
  return { terms, params: [`[${[...new Set(answers.map(answer => JSON.stringify([answer.named, answer.many, answer.word, answer.party, answer.name === null ? null : words.length + names.indexOf(answer.name)])))].join()}]`], sql: `SELECT id, word FROM (
      WITH candidate AS MATERIALIZED (${candidates}), clean AS MATERIALIZED (
        SELECT thread.rowid AS id, thread.id AS thread_id, thread.organization_id, thread.booking_id, EXISTS (SELECT 1 FROM ${postedJobsSql('thread')} AND ${jobVisibleSql('t', user)}) AS visible
        FROM candidate CROSS JOIN conversations thread ON thread.rowid = candidate.id WHERE thread.kind = 'team' AND thread.booking_id IS NOT NULL AND thread.name IS NULL
      ), titled(id, guest, party) AS MATERIALIZED (
        SELECT clean.id, ${turnoverGuestSql('clean')}, stay.party_size FROM clean CROSS JOIN bookings stay ON stay.id = clean.booking_id WHERE clean.visible
        UNION ALL SELECT clean.id, json_extract(told.payload_json, '$.job.guest'), json_extract(told.payload_json, '$.job.party')
        FROM clean CROSS JOIN messages told ON told.id = ${toldJobSql('clean', 'thread_id')} WHERE NOT clean.visible
      ) SELECT titled.id, json_extract(answer.value, '$[2]') AS word FROM titled CROSS JOIN json_each(?) answer
        WHERE 2 * json_extract(answer.value, '$[0]') + json_extract(answer.value, '$[1]') = ${turnoverTitleFormSql('trim(titled.guest)', 'titled.party')}
          AND (json_extract(answer.value, '$[3]') IS NULL OR titled.party GLOB json_extract(answer.value, '$[3]'))
          AND (json_extract(answer.value, '$[4]') IS NULL OR EXISTS (SELECT 1 FROM matched WHERE matched.id = titled.id AND matched.word = json_extract(answer.value, '$[4]'))))` }
}

/** A repair is found by the title its row shows: one renamed since it was posted is matched by its title now, for whoever may see it. */
function renamedRepairWords(query: string, organizationId: string | { sql: string }, user: string): { sql: string; params: string[] } {
  const organization = typeof organizationId === 'string' ? '?' : organizationId.sql
  return { params: [...typeof organizationId === 'string' ? [organizationId] : [], JSON.stringify(searchWords(query))], sql: `SELECT id, word FROM (
      WITH renamed AS MATERIALIZED (SELECT thread.rowid AS id, ${foldedTextSql('t.title')} AS title
        FROM conversations thread CROSS JOIN ${postedJobsSql('thread')} AND thread.organization_id = ${organization} AND thread.kind = 'team' AND thread.booking_id IS NULL
          AND t.kind = 'maintenance' AND instr(job.body, t.title) = 0 AND ${jobVisibleSql('t', user)}
      ) SELECT renamed.id, word.key AS word FROM renamed CROSS JOIN json_each(?) word WHERE instr(renamed.title, word.value) > 0)` }
}

/** The list kinds: a guest's conversation, a support case, a job's, the team's own about anything else, or all the staff's, both of those. */
function kindWhere(kind: InboxFilterKind): string {
  if (kind === 'staff') return " AND gt.kind = 'team'"
  if (kind === 'team' || kind === 'job') return ` AND gt.kind = 'team' AND ${kind === 'job' ? '' : 'NOT '}${jobConversationSql('gt')}`
  return ` AND gt.kind IN ('contact', 'booking', 'session') AND ${kind === 'support' ? '' : 'NOT '}${SUPPORT_CONVERSATION_SQL('gt')}`
}

/** The filter a conversation is under. */
const filterOfSql = (thread: string) => `CASE WHEN ${thread}.kind = 'team' THEN iif(${jobConversationSql(thread)}, 'jobs', 'team') WHEN ${SUPPORT_CONVERSATION_SQL(thread)} THEN 'support' ELSE 'guests' END`

/** The filter of a workspace's list nobody has filtered: Guests for its owners and admins, All for everyone else. */
export const defaultInboxFilter = (role: string) => isOrganizationWideRole(role) ? 'guests' : 'all'
/** That filter in the reader's batch, or that of the conversation the list is beside, so the open conversation is in its list. */
export function openingFilterQuery(conversationId?: string): BatchQuery {
  const own = `CASE WHEN ${roleMatchesSql(BATCH_VIEWER.role, workspaceManagementRoles)} THEN 'guests' ELSE 'all' END`
  if (!conversationId) return { query: `SELECT ${own} AS filter` }
  return { query: `SELECT COALESCE((SELECT ${filterOfSql('open')}
    FROM conversations open WHERE open.id = ? AND open.organization_id = ${BATCH_VIEWER.organization}), ${own}) AS filter`, params: [conversationId] }
}

/**
 * The scope every list read shares: whose conversations, which location,
 * which mailbox, which kind, what was searched, joined to the viewer's own
 * participant row `me`. `inbox_reader` is the viewer and the business, bound once: a SQL term for either stands on its own.
 * Params run in SQL order: FROM, then the `listed` column, then the WHERE.
 * `beside` is the open conversation, kept whatever mailbox or read state the
 * list is narrowed to; a blocked guest's is not.
 */
function inboxScope(organizationId: string | { sql: string } | null, opts: Omit<ListGuestThreadsOptions, 'userId'> & { userId: string | { sql: string } }, now: string, beside?: string) {
  if (!organizationId && !opts.buyerAudience) throw new Error('Conversation list requires organization scope')
  if (!opts.userId) throw new Error('Conversation list requires the viewer')
  // Named apart: `unreadSql` has a `reader` of its own, and a predicate placed inside it would read that one.
  const user = 'inbox_reader.user_id'
  const bound = [opts.userId, ...organizationId ? [organizationId] : []]
  const reader = `(SELECT ${bound.map((value, index) => `${typeof value === 'string' ? '?' : value.sql} AS ${index ? 'organization_id' : 'user_id'}`).join(', ')}) inbox_reader`
  const fromParams: Array<string | number> = bound.filter(value => typeof value === 'string')
  const params: Array<string | number> = []

  let where = organizationId ? 'gt.organization_id = inbox_reader.organization_id' : '1'
  if (opts.conversationIds) {
    where += " AND gt.id IN (SELECT value FROM json_each(?))"
    params.push(d1JsonStringSet(opts.conversationIds))
  }
  if (opts.locationId) { where += ' AND gt.location_id = ?'; params.push(opts.locationId) }
  if (opts.assignedMemberId) { where += ` AND ${bookingAssignedMemberSql('op')} = ?`; params.push(opts.assignedMemberId) }
  if (opts.type) where += threadTypeWhere(opts.type)
  let kind = ''
  if (typeof opts.kind === 'string') kind = kindWhere(opts.kind)
  else if (opts.kind) {
    kind = ` AND CASE (${opts.kind.filter.query}) WHEN 'all' THEN 1 WHEN ${filterOfSql('gt')} THEN 1 ELSE 0 END`
    params.push(...(opts.kind.filter.params ?? []) as string[])
  }
  // Search covers Current and Past (#2103): the mailbox narrows only a list nobody is searching. Blocked stays out of search.
  const searchUser = typeof opts.userId === 'string' ? `'${opts.userId.replaceAll("'", "''")}'` : opts.userId.sql
  const titled = opts.q && !opts.buyerAudience ? cleanTitleWords(opts.q, opts.locale ?? 'en', searchUser) : null
  const retitled = opts.q && !opts.buyerAudience && organizationId ? [...titled ? [titled] : [], renamedRepairWords(opts.q, organizationId, searchUser)] : []
  const search = opts.q ? searchMatchSql(opts.q, hits => {
    // The list's own scope holds the viewer to their seats. A guest's search has no business to scope the index by, so it also narrows here.
    const access = opts.buyerAudience ? ` AND ${participantGuard('thread', { sql: searchUser }, 'guest').sql}` : ''
    const found = [
      `SELECT thread.rowid AS id, hit.word FROM ${hits} hit CROSS JOIN conversations thread
        WHERE ${searchIndexMatch('conversations', 'thread', 'hit')}${access}${opts.buyerAudience ? ` AND thread.user_id = ${searchUser}` : ''}`,
      `SELECT thread.rowid AS id, hit.word FROM ${hits} hit CROSS JOIN messages entry CROSS JOIN conversations thread
        WHERE ${searchIndexMatch('messages', 'entry', 'hit')} AND thread.id = entry.conversation_id${access}
          ${opts.buyerAudience ? `AND ${guestVisibleSql('entry', `thread.user_id = ${searchUser}`)}` : ''}`,
      `SELECT thread.rowid AS id, hit.word FROM ${hits} hit CROSS JOIN business_locations place CROSS JOIN conversations thread
        WHERE ${searchIndexMatch('business_locations', 'place', 'hit')} AND thread.organization_id = place.organization_id AND thread.location_id = place.id${access}`,
    ]
    // A job's conversation is found by its home as its post named it.
    if (!opts.buyerAudience) found.push(
      `SELECT thread.rowid AS id, hit.word FROM ${hits} hit CROSS JOIN product_stay_configs home CROSS JOIN bookings booking CROSS JOIN conversations thread
        WHERE ${searchIndexMatch('product_stay_configs', 'home', 'hit')} AND booking.organization_id = home.organization_id AND booking.product_id = home.product_id
          AND thread.organization_id = booking.organization_id AND thread.booking_id = booking.id AND NOT (thread.kind = 'team' AND ${jobConversationSql('thread')})`,
      `SELECT thread.rowid AS id, hit.word FROM ${hits} hit CROSS JOIN product_stay_configs home CROSS JOIN channel_threads channel CROSS JOIN conversations thread
        WHERE ${searchIndexMatch('product_stay_configs', 'home', 'hit')} AND channel.organization_id = home.organization_id AND channel.product_id = home.product_id
          AND thread.organization_id = channel.organization_id AND thread.id = channel.conversation_id`,
    )
    return found.join(' UNION ALL ')
  }, { sources: opts.buyerAudience ? ['conversations', 'messages', 'business_locations'] : ['conversations', 'messages', 'business_locations', 'product_stay_configs'], organization: organizationId,
    ...retitled.length && { derived: { terms: titled?.terms ?? [], sql: retitled.map(source => source.sql).join(' UNION ALL '), params: retitled.flatMap(source => source.params) } } }) : null
  if (search) { where += ' AND gt.rowid = found.id'; fromParams.push(...search.params) }
  where += ` AND (${HAS_CONVERSATION_SQL}${opts.buyerAudience ? ' OR gt.user_id IS NOT me.user_id' : ''}) AND ${SESSION_WRITTEN_SQL}${kind}`
  const mailbox = mailboxWhere(search ? null : opts.mailbox ?? null, now, opts.buyerAudience)
  const unread = opts.unreadOnly ? ` AND ${unreadSql('gt', { sql: user }, undefined, opts.buyerAudience ? 'guest' : 'member').sql}` : ''
  const listed = { sql: `(1${mailbox.sql}${unread})`, params: mailbox.params }
  if (beside === undefined) { where += mailbox.sql + unread; params.push(...mailbox.params) }
  else { where += ` AND (listed OR (gt.id = ?${mailboxWhere(null, now, opts.buyerAudience).sql}))`; params.push(beside) }
  const from = `${reader} CROSS JOIN ${search ? `(${search.sql}) found CROSS JOIN ` : ''}conversations gt${operationalRecordSql()}
    LEFT JOIN conversation_participants me ON me.conversation_id = gt.id AND me.user_id = ${user}`
  // The access rule is the deepest term: last, it does not stand under every AND before it.
  where += ` AND ${participantGuard('gt', { sql: user }, opts.buyerAudience ? 'guest' : 'member').sql}`
  return { from, where, listed, params: [...fromParams, ...params], user }
}

type ListRow = {
  id: string
  off_page?: 0 | 1
  kind: 'contact' | 'booking' | 'team' | 'session'
  user_id: string | null
  name: string | null
  created_at: string
  last_message_at: string
  placed_at: string
  reply_channel: 'email' | 'airbnb' | 'instagram' | 'facebook'
  readable_booking_id?: string | null
  support: number
  help_case: number
  organization_name: string
  location_title: string | null
  time_zone: string
  record_unit: 'slot' | 'nights' | null
  record_starts_at: string | null
  blocked_at: string | null
  viewer_archived_at: string | null
  viewer_muted_at: string | null
  record_stored_ends_at: string | null
  record_timezone: string | null
  record_title: string | null
  order_number: number | null
  order_status: 'pending' | 'paid' | 'released' | 'cancelled' | null
  record_status: string | null
  session_booked: number | null
  /** The kind of the viewer's oldest open task about this conversation's booking, class date or order. */
  owed_task: string | null
  /** A message here was not delivered and nobody has sent it again or dismissed it. */
  not_delivered: number
  product_kind: ProductKind | null
  vertical: string | null
  record_image_url: string | null
  latest_message_id: string | null
  /** The newest message that is news to the viewer, and how far they have read. */
  news_sequence: number | null
  read_sequence: number
  latest_author_kind: MessageRow['author_kind'] | null
  latest_author_user_id: string | null
  latest_actor_name: string | null
  latest_event_name: string | null
  latest_body: string | null
  latest_payload_json: string | null
  latest_dedupe_key: string | null
  latest_provider_inserted_at: string | null
  latest_occurred_at: string | null
  latest_photos: number
  /** A team conversation's members, in seat order, as JSON. */
  team_people: string | null
  /** The job a team conversation is titled by, and the guest and party who check out before a clean. */
  job_id: string | null
  job_kind: TaskKind | null
  job_status: TaskStatus | null
  job_title: string | null
  job_starts_at: string | null
  job_due_at: string | null
  job_checkout_at: string | null
  latest_is_current_turnover: 0 | 1
  job_notes: string | null
  job_guest_name: string | null
  job_party: number | null
  /** For a viewer who may see none of its jobs, the job as they were last told of it (`JobFacts`). */
  told_job: string | null
  /** The repair the last message closed, when the viewer may see it. */
  closed_title: string | null
}

/**
 * The one list of conversations (inbox-parity.md, "The list"), as `InboxRow`s
 * for the business's inbox (guests, Airbnb Support and the team's own), a
 * guest's own inbox, the iOS Messages tab and MCP: the person first, the dates
 * and home, the last message and its time, newest first. A stay nobody has
 * written about is not listed.
 */
export async function listConversations(
  db: DbClient,
  organizationId: string | null,
  opts: ListGuestThreadsOptions,
  now = new Date(),
): Promise<InboxRow[]> {
  const { query, params } = conversationListQuery(organizationId, opts, now)
  return presentConversationList(await queryAll<ListRow>(db, query, params), opts, now)
}

/**
 * A team conversation is placed by its newest message that is for the viewer: a job post addressed to someone else does not move it,
 * and a conversation with nothing for the viewer comes after every one that has something. `user` is used once.
 */
const placedAtSql = (user: string) => `CASE WHEN gt.kind = 'team' THEN COALESCE((SELECT placed.occurred_at FROM messages placed WHERE placed.conversation_id = gt.id
  AND ${addressedToSql('placed', 'gt', user)} ORDER BY placed.sequence DESC LIMIT 1), '') ELSE gt.last_message_at END`
const LIST_ORDER = 'placed_at DESC, gt.last_message_at DESC, gt.id'

/** The list's first conversation and its booking, by the list's own scope and order: the row a wide screen opens beside the list. */
function firstListedConversationQuery(organizationId: Parameters<typeof conversationListQuery>[0], opts: Parameters<typeof conversationListQuery>[1], now: Date): BatchQuery {
  const scope = inboxScope(organizationId, opts, now.toISOString())
  return { query: `SELECT gt.id, gt.booking_id, ${placedAtSql(scope.user)} AS placed_at FROM ${scope.from} WHERE ${scope.where} ORDER BY ${LIST_ORDER} LIMIT 1 OFFSET ?`,
    params: [...scope.params, opts.offset ?? 0] }
}

export function conversationListQuery(organizationId: string | { sql: string } | null, opts: Omit<ListGuestThreadsOptions, 'userId'> & { userId: string | { sql: string } }, now: Date, beside?: string): BatchQuery {
  const filter = beside !== undefined && typeof opts.kind === 'object' ? opts.kind?.filter : undefined
  const scope = inboxScope(organizationId, filter ? { ...opts, kind: { filter: { query: 'SELECT filter FROM opening_filter' } } } : opts, now.toISOString(), beside)
  const visible = opts.buyerAudience ? ` AND ${guestVisibleSql('e', 'page.viewer_is_buyer')}` : ''
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 200))
  const candidate = `gt.id, gt.rowid AS thread_rowid, me.archived_at AS viewer_archived_at, me.muted_at AS viewer_muted_at, me.last_read_message_id AS viewer_read_message_id, ${scope.user} AS viewer_user_id, ${placedAtSql(scope.user)} AS placed_at${opts.buyerAudience ? ', gt.user_id = me.user_id AS viewer_is_buyer' : ''}`
  // The page and the conversation kept beside it are picked in one pass: D1 plans the access rule again wherever a CTE is named, materialized or not.
  const page = beside === undefined ? { query: `page AS MATERIALIZED (
      SELECT ${candidate}
      FROM ${scope.from}
      WHERE ${scope.where}
      ORDER BY ${LIST_ORDER}
      LIMIT ? OFFSET ?
    )`, params: [...scope.params, limit, opts.offset ?? 0] }
    : { query: `candidate AS MATERIALIZED (
      SELECT ${scope.listed.sql} AS listed, gt.id = ? AS beside, gt.last_message_at, ${candidate}
      FROM ${scope.from}
      WHERE ${scope.where}
    ), page AS MATERIALIZED (
      SELECT * FROM (SELECT *, listed IS NOT TRUE OR ROW_NUMBER() OVER (PARTITION BY listed ORDER BY placed_at DESC, last_message_at DESC, id) NOT BETWEEN ? AND ? AS off_page FROM candidate)
      WHERE beside OR NOT off_page
    )`, params: [...scope.listed.params, beside, ...scope.params, (opts.offset ?? 0) + 1, (opts.offset ?? 0) + limit] }
  const statement = withClock(now, { query: `
    WITH ${page.query}
    SELECT gt.id, gt.organization_id, gt.kind, gt.user_id, gt.name, gt.payload_json, gt.location_id, gt.booking_id, gt.blocked_at,
      gt.created_at, gt.last_message_at, page.placed_at, page.viewer_archived_at, page.viewer_muted_at, ${beside === undefined ? '' : 'page.off_page, '}
      COALESCE(CASE channel.provider WHEN 'channex' THEN 'airbnb' ELSE channel.provider END,
        CASE WHEN op.owner = 'channel' THEN 'airbnb' ELSE 'email' END) AS reply_channel,
      ${AIRBNB_SUPPORT_CONVERSATION_SQL('gt')} AS support, ${HELP_FORM_CASE_SQL('gt')} AS help_case,
      o.name AS organization_name, ${threadLocationTitleSql(opts.buyerAudience)} AS location_title,
      -- A job's times are its home's: a clean's conversation names no location.
      COALESCE(job_task.timezone, bl.timezone, o.timezone) AS time_zone,
      ${RECORD_UNIT_SQL} AS record_unit, COALESCE(op.starts_at, ps.starts_at) AS record_starts_at, COALESCE(op.ends_at, ps.ends_at) AS record_stored_ends_at,
      COALESCE(op.timezone, ps.timezone) AS record_timezone,
      (SELECT COALESCE(sc.internal_name, p.name) FROM products p LEFT JOIN product_stay_configs sc ON sc.organization_id = p.organization_id AND sc.product_id = p.id
        WHERE p.organization_id = gt.organization_id AND p.id = CASE WHEN job_task.kind = 'turnover' THEN job_task.product_id
          ELSE COALESCE(json_extract(told_job.payload_json, '$.job.product_id'), op.product_id, ps.product_id, job_task.product_id) END) AS record_title,
      -- A buyer's order conversation is about its order, not the branch it ships from.
      ord.number AS order_number, ord.status AS order_status,
      ${opts.includeReservation ? `CASE WHEN gt.kind = 'booking' AND ${opts.buyerAudience
        ? ownConversationBookingSql('gt', 'op', 'page.viewer_user_id')
        : conversationBookingDetailsSql('op', 'm.id', 'm.role')} THEN op.id END AS readable_booking_id,` : ''}
      op.status AS record_status,
      -- A class date's row says how many are booked on it, as its roster counts them.
      ${opts.buyerAudience ? 'NULL' : "CASE WHEN ps.id IS NOT NULL THEN (SELECT COALESCE(SUM(sb.party_size), 0) FROM bookings sb WHERE sb.organization_id = gt.organization_id AND sb.product_session_id = ps.id AND sb.status = 'confirmed') END"} AS session_booked,
      -- The work the viewer owes in this conversation, which takes its row as Airbnb's Priority does.
      ${opts.buyerAudience ? 'NULL' : `(SELECT json_array(t.kind, t.starts_at) FROM tasks t WHERE t.organization_id = gt.organization_id AND t.status = 'open' AND ${owedTaskSql('gt', 'ord.id')}
        AND ${joinedTaskScopeSql('t', PRIORITY_TASK_KINDS)} ORDER BY ${OWED_FIRST_SQL}, t.id LIMIT 1)`} AS owed_task,
      ${opts.buyerAudience ? '0' : `CASE WHEN gt.kind = 'team' THEN 0 ELSE ${notDeliveredSql('gt')} END`} AS not_delivered,
      booked_product.kind AS product_kind, o.vertical,
      job_task.id AS job_id, job_task.kind AS job_kind, job_task.status AS job_status, job_task.title AS job_title, job_task.starts_at AS job_starts_at, job_task.due_at AS job_due_at, job_task.notes AS job_notes,
      CASE WHEN job_task.kind = 'turnover' THEN ${turnoverGuestSql('gt')} END AS job_guest_name, op.party_size AS job_party, json_extract(told_job.payload_json, '$.job') AS told_job,
      COALESCE(op.actual_check_out_date, op.ends_at) AS job_checkout_at,
      CASE WHEN job_task.kind = 'turnover' AND job_task.status = 'open' AND latest.author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL})
        AND (${jobBookingIdSql('job_task')}) = gt.booking_id
        AND ${jobPostMatchSql('job_task', 'latest')} AND ${jobAssigneeSeatedSql('job_task', 'gt')} AND ${jobPostAssigneeSql('job_task', 'latest')}
        THEN 1 ELSE 0 END AS latest_is_current_turnover,
      closed_task.title AS closed_title,
      -- The listing's cover, as Airbnb's inbox shows it beside each conversation.
      (SELECT CASE ma.kind WHEN 'video' THEN ma.thumbnail_url ELSE ma.public_url END FROM media_placements mp
        JOIN media_assets ma ON ma.organization_id = mp.organization_id AND ma.id = mp.asset_id
        WHERE mp.id = ${productCoverPlacementIdSql('gt.organization_id', `COALESCE(json_extract(told_job.payload_json, '$.job.product_id'), op.product_id, ps.product_id, job_task.product_id,
          channel.product_id)`)}) AS record_image_url,
      latest.id AS latest_message_id,
      ${newestNewsSql('gt', 'page.viewer_user_id', opts.buyerAudience ? 'guest' : 'member')} AS news_sequence,
      COALESCE((SELECT read_message.sequence FROM messages read_message WHERE read_message.id = page.viewer_read_message_id), 0) AS read_sequence,
      latest.author_kind AS latest_author_kind, latest.author_user_id AS latest_author_user_id,
      -- A host message typed on Airbnb names its sender in the provider's meta.
      -- A session's guest is named as they booked; one who replied by email may have no account.
      COALESCE(CASE WHEN gt.kind = 'session' AND latest.author_kind = 'guest' THEN (${SESSION_AUTHOR_NAME_SQL('gt', 'latest')}) END,
        u.name, CASE WHEN latest.event_name = '${MIRRORED_EVENT}' AND json_type(latest.payload_json, '$.meta.name') = 'text'
        THEN NULLIF(trim(json_extract(latest.payload_json, '$.meta.name')), '') END) AS latest_actor_name,
      latest.event_name AS latest_event_name, latest.body AS latest_body,
      CASE WHEN gt.kind = 'team' OR latest.author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL}) OR latest.event_name = '${MIRRORED_EVENT}'
        THEN latest.payload_json END AS latest_payload_json,
      CASE WHEN gt.kind = 'team' THEN latest.dedupe_key END AS latest_dedupe_key,
      json_extract(latest.payload_json, '$.provider_inserted_at') AS latest_provider_inserted_at, latest.occurred_at AS latest_occurred_at,
      (SELECT COUNT(*) FROM media_placements mp WHERE mp.owner_type = 'message' AND mp.owner_id = latest.id AND mp.slot = 'attachments' AND mp.status = 'active') AS latest_photos,
      CASE WHEN gt.kind = 'team' THEN (SELECT json_group_array(json_object('user_id', person.user_id, 'name', person.name))
        FROM (SELECT p.user_id, pu.name FROM conversation_participants p
          JOIN member m ON m.organizationId = p.organization_id AND m.userId = p.user_id
          JOIN user pu ON pu.id = p.user_id
          WHERE p.role = 'member' AND p.conversation_id = gt.id ORDER BY p.created_at, p.user_id) person) END AS team_people
    FROM (SELECT page.*, (SELECT e.id FROM messages e WHERE e.conversation_id = page.id${visible} AND ${messageHasContentSql('e')} ORDER BY e.sequence DESC LIMIT 1) AS latest_id FROM page) page
    CROSS JOIN conversations gt ON gt.rowid = page.thread_rowid${operationalRecordSql()}
    LEFT JOIN messages latest ON latest.id = page.latest_id
    CROSS JOIN organization o ON o.id = gt.organization_id
    LEFT JOIN business_locations bl ON bl.id = gt.location_id
    LEFT JOIN channel_threads channel ON channel.conversation_id = gt.id AND channel.organization_id = gt.organization_id
    LEFT JOIN orders ord ON ord.conversation_id = gt.id AND ord.organization_id = gt.organization_id
    LEFT JOIN member m ON m.organizationId = gt.organization_id AND m.userId = page.viewer_user_id
    LEFT JOIN user u ON u.id = latest.author_user_id${jobTaskSql()}
    LEFT JOIN products booked_product ON booked_product.organization_id = gt.organization_id AND booked_product.id = COALESCE(json_extract(told_job.payload_json, '$.job.product_id'), op.product_id, ps.product_id, job_task.product_id)
    LEFT JOIN tasks closed_task ON gt.kind = 'team' AND latest.dedupe_key GLOB 'task-closed:*' AND closed_task.organization_id = gt.organization_id
      AND closed_task.id = substr(latest.dedupe_key, length('task-closed:') + 1, instr(substr(latest.dedupe_key, length('task-closed:') + 1), ':') - 1)
      AND ${joinedTaskScopeSql('closed_task', JOB_TASK_KINDS)}
    ORDER BY page.placed_at DESC, gt.last_message_at DESC, gt.id
  `, params: page.params })
  return filter ? withCte('opening_filter', filter, statement, true) : statement
}

function presentConversationList(rows: ListRow[], opts: ListGuestThreadsOptions, now: Date): InboxRow[] {
  const locale = opts.locale ?? 'en'
  const dayWords = messageDayWords(locale)
  return rows.map(row => {
    if (row.latest_message_id && (row.latest_author_kind === null || row.latest_occurred_at === null)) throw new Error(`The latest message of conversation ${row.id} could not be read`)
    const line = row.latest_payload_json === null ? undefined : (JSON.parse(row.latest_payload_json) as { line?: JobLine }).line
    const message: LatestMessage | undefined = row.latest_author_kind !== null && row.latest_occurred_at !== null ? {
      authorKind: row.latest_author_kind, actorUserId: row.latest_author_user_id, actorName: row.latest_actor_name, eventName: row.latest_event_name,
      text: line ? jobLineText(line, row.latest_body ?? '', locale) : row.latest_body,
      photos: row.latest_photos,
      sentAt: row.latest_provider_inserted_at ? providerInstant(row.latest_provider_inserted_at) : row.latest_occurred_at,
    } : undefined
    const canRestore = opts.mailbox === 'past' && !opts.q && !opts.buyerAudience && row.viewer_archived_at !== null && resolveGuestThreadMailbox(
      { blocked_at: row.blocked_at, archived_at: row.viewer_archived_at },
      row.record_stored_ends_at ? { ends_at: row.record_stored_ends_at } : null,
      now.toISOString(), { lastMessageAt: row.last_message_at },
    ).canUnarchive
    // The viewer's own Mute, read by members; a guest's seat has none.
    const seat = opts.buyerAudience ? {} : { muted_at: row.viewer_muted_at }
    const request = row.kind === 'team' || row.kind === 'session' ? null : parseGuestRequest(row)
    const support = row.support === 1
    const news = { unread: row.news_sequence !== null && row.news_sequence > row.read_sequence, markable: row.news_sequence !== null }
    const guestName = request ? conversationGuestName(request, support, row.reply_channel === 'airbnb') : platformText(locale, 'cms_metadata.messages.guests')
    if (message && isEventMessage({ author_kind: message.authorKind, event_name: message.eventName })) {
      const mine = message.actorUserId === opts.userId
      const actor = conversationEventActor({ author_kind: message.authorKind, author_user_id: message.actorUserId, event_name: message.eventName }, { userId: opts.userId, primaryGuestId: row.user_id, buyer: Boolean(opts.buyerAudience), name: message.actorName, guestName, organizationName: row.organization_name })
      message.text = conversationEventText({ id: row.latest_message_id!, event_name: message.eventName, body: row.latest_body, payload_json: row.latest_payload_json! }, actor, guestName, Boolean(opts.buyerAudience), row.reply_channel === 'airbnb', locale, row.product_kind, row.vertical, row.order_number, mine ? undefined : { userId: opts.userId, booker: Boolean(opts.buyerAudience) && row.user_id === opts.userId })
    }
    // Someone who no longer has the job reads it as they had it, not its stay's dates since.
    const told = row.told_job === null ? null : JSON.parse(row.told_job) as JobFacts
    // A stay's dates, and the today they are counted from, are the booking's own zone's, as Today reads them.
    const zone = row.record_timezone
    // Where the booking stands comes first, with its dates, as Airbnb's row says "Canceled · Dec 23 – 29"; a request waits on the business.
    const standing = row.record_status === 'cancelled' ? platformText(locale, 'cms_metadata.messages.canceled')
      : row.record_status === 'pending' ? platformText(locale, 'cms_metadata.messages.request') : null
    const start = told || !row.record_starts_at || !zone ? null : { at: row.record_starts_at, day: bookingDay(row.record_starts_at, zone), zone }
    const checkOut = start && row.record_unit === 'nights' && row.record_stored_ends_at ? bookingDay(row.record_stored_ends_at, start.zone) : null
    // A live booking is said from today, "Check in tomorrow"; one that stands apart is said by its dates.
    const dated = !start ? null : checkOut
      ? (standing ? null : stayWhen(start.day, checkOut, now, start.zone, locale)) ?? formatCalendarRange(start.day, checkOut, locale)
      : standing ? `${calendarDate(start.day, locale)}, ${clockTime(start.at, start.zone, locale)}` : visitWhen(start.at, start.day, now, start.zone, locale)
    const when = dated && [standing, dated].filter(Boolean).join(' · ')
    const sentAt = message ? message.sentAt : row.created_at
    const sent = { time: messageTimes(row.time_zone, now, locale, dayWords).list(new Date(sentAt)), ...opts.includeSentAt && { sent_at: sentAt } }
    // Blawby's own notice: an event it recorded, or a team post it wrote with no event (a job). An opening, a scheduled message or a mirrored one is someone's words.
    const notice = Boolean(message && (isEventMessage({ author_kind: message.authorKind, event_name: message.eventName }) || isPlatformMessageAuthor(message.authorKind) && message.eventName === null))
    if (row.kind === 'team') {
      if (row.team_people === null) throw new Error(`The members of team conversation ${row.id} could not be read`)
      const others = (JSON.parse(row.team_people) as { user_id: string; name: string }[]).filter(person => person.user_id !== opts.userId).map(person => person.name)
      const work = row.job_kind === null && !told ? null : jobRow(row, told, message?.text ?? null, when !== null && Boolean(opts.releasedApp), locale)
      const title = row.name ?? work?.title ?? row.record_title ?? (others.length ? new Intl.ListFormat(locale, { type: 'conjunction' }).format(others) : platformText(locale, 'cms.you_08b041'))
      return {
        id: row.id, ...opts.includeSortKey && { last_message_at: row.placed_at }, kind: 'team', title, avatar_initial: initial(row.name ?? others[0] ?? row.record_title ?? title), image_url: row.record_image_url, channel: 'direct',
        home: told ? told.home : row.record_unit === 'nights' ? row.record_title : work ? row.record_title ?? row.location_title : row.location_title, when,
        ...work && { job_icon: work.icon },
        preview: work?.preview ?? (message ? [work?.about, messagePreview(message.text, message.photos, locale)].filter(Boolean).join(' · ') : ''),
        preview_from: !message || work?.preview === '' ? null : work?.preview !== undefined ? 'Blawby' : message.actorUserId === opts.userId ? platformText(locale, 'cms.you_08b041') : message.actorName ? firstName(message.actorName) : 'Blawby',
        preview_notice: notice || work?.preview !== undefined,
        ...sent, ...news, ...seat, ...(canRestore && { can_restore: true }),
      } satisfies InboxRow
    }
    if (row.kind === 'session') {
      // A class or experience date is headed by itself, for its hosts and its guests alike.
      const title = row.record_title ?? row.organization_name
      const from = !message ? null
        : message.actorUserId === opts.userId ? platformText(locale, 'cms.you_08b041')
          : message.authorKind === 'guest' ? message.actorName ? firstName(message.actorName) : platformText(locale, 'cms.guest')
            : opts.buyerAudience ? row.organization_name
              : message.authorKind === 'member' && message.actorName ? firstName(message.actorName) : 'Blawby'
      // A class date's row says how many are booked on it, as its roster does.
      const booked = when && row.session_booked !== null && !opts.buyerAudience ? `${when} · ${platformText(locale, 'cms_metadata.messages.count_booked', { count: row.session_booked })}` : when
      return {
        id: row.id, ...opts.includeSortKey && { last_message_at: row.placed_at }, kind: 'guest', title, avatar_initial: initial(title), image_url: row.record_image_url,
        channel: 'direct', home: title, when: booked,
        preview: message ? messagePreview(message.text, message.photos, locale) : '', preview_from: notice && !opts.buyerAudience ? update(locale) : from, preview_notice: notice,
        ...row.not_delivered === 1 && { not_delivered: true as const },
        ...sent, ...news, ...seat, ...(canRestore && { can_restore: true }),
      } satisfies InboxRow
    }
    // A booking for more than one is "Connor’s group of 2", as Airbnb heads it; a client is named alone.
    const party = row.job_party ?? 0
    const shownName = opts.buyerAudience ? row.organization_name
      : request && !support && party > 1 && row.product_kind !== 'service' ? platformText(locale, 'cms_metadata.today.name_s_group_of_count', { name: firstName(guestName), count: party }) : guestName
    const traveler = opts.buyerAudience && row.user_id !== opts.userId
    const owed = support ? null : owedText(row, guestName, locale, now)
    const inquiry = request?.kind === 'booking' ? request.payload.inquiry : undefined
    return {
      id: row.id,
      ...row.readable_booking_id && !support && row.help_case !== 1 && { booking_id: row.readable_booking_id },
      ...opts.includeSortKey && { last_message_at: row.placed_at },
      // Its sender reads a help case as any conversation of theirs.
      kind: support || row.help_case === 1 && !opts.buyerAudience && !opts.installedApp ? 'support' : 'guest',
      title: shownName,
      // The initial is the person's, never the translated "group of" title's.
      avatar_initial: initial(opts.buyerAudience ? row.organization_name : guestName),
      image_url: support ? null : row.record_image_url,
      channel: row.reply_channel === 'email' ? 'direct' : row.reply_channel,
      // A booking made at no location (an online consultation) is headed by its offering, so the row never opens on where it stands.
      home: row.order_number === null ? row.location_title ?? row.record_title : [platformText(locale, 'cms.order_value_1', { value_1: row.order_number }),
        row.order_status === 'paid' ? platformText(locale, 'cms_metadata.messages.paid') : row.order_status === 'cancelled' ? platformText(locale, 'cms_metadata.messages.canceled') : null].filter(Boolean).join(' · '),
      when: support || traveler ? null : when ?? (inquiry ? `${platformText(locale, 'cms_metadata.messages.inquiry')} · ${formatCalendarRange(inquiry.check_in_date, inquiry.check_out_date, locale)}`
        // A business's form message is an inquiry; a job application or a help case is not.
        : request?.kind === 'contact' && !request.payload.career_application && row.help_case !== 1 && row.order_number === null && !opts.buyerAudience ? platformText(locale, 'cms_metadata.messages.inquiry') : null),
      // The work the viewer owes here, as Airbnb's Priority row says "Add note for guest request".
      ...owed && { owed },
      ...row.not_delivered === 1 && { not_delivered: true as const },
      preview: message ? messagePreview(message.text, message.photos, locale) : '',
      preview_notice: notice,
      // Blawby's own notice is "Blawby update: …" to the business, as Airbnb heads its own; to its guest, it is the business's.
      preview_from: !message ? null : notice && !opts.buyerAudience ? update(locale) : previewFrom(message, { guestName: row.reply_channel === 'airbnb' ? guestName : firstName(guestName), viewerId: opts.userId, primaryGuestId: row.user_id, buyer: Boolean(opts.buyerAudience), business: row.organization_name, locale }),
      ...sent,
      ...news, ...seat, ...(canRestore && { can_restore: true }),
    } satisfies InboxRow
  })
}

/**
 * A job's row: the work as its title, as Today's card names it, and the kind's picture for a home with none. The preview is the last
 * message's words, but where a job wrote it, it is what the title and home do not say: how the job ended, or while it is open a clean's
 * checkout, or when a repair is due and its notes, with the lines of its post after the first, which names the job and the home. A notice
 * that a job left the conversation is always its own words, naming the job where the row is another's, and so are the words someone closed
 * another job with (`about`). A released iPhone app draws a dated row without its title, so there the preview names the job.
 */
function jobRow(row: ListRow, told: JobFacts | null, text: string | null, untitled: boolean, locale: string): { title: string; icon: TodayIcon; preview?: string; about?: string } {
  const clean = row.job_kind === 'turnover'
  const title = jobTitle(told ?? { kind: clean ? 'turnover' : 'maintenance', title: row.job_title, guest: row.job_guest_name, party: row.job_party }, locale)
  const words = { title, icon: row.product_kind ? todayIcon(row.product_kind) : 'i-lucide-list-checks' as const }
  const [, left, event, closing, about] = /^(?:team:[^:]+:(?:(released|cancelled|closed)|(job|reminder|warning))|(task-closed)):([^:]+)/.exec(row.latest_dedupe_key ?? '') ?? []
  if (text === null || !about) return words
  const own = about === (told?.task_id ?? row.job_id)
  const say = (line: string) => ({ ...words, preview: untitled && line ? `${title} · ${line}` : line })
  if (left) {
    const { job } = JSON.parse(row.latest_payload_json!) as { job?: JobFacts }
    return !job ? words : own ? say(jobNotice(job, true, locale)) : { ...words, preview: jobNotice(job, false, locale) }
  }
  if (told) return words
  if (closing && !own) return { ...words, ...row.closed_title !== null && { about: row.closed_title } }
  // The person's own closing words say how it ended.
  if (row.job_status !== 'open') return own && closing ? words : say(platformText(locale, `cms.${taskStatusLabelKey({ kind: row.job_kind!, status: row.job_status! })}`))
  const post = own && event === 'job' ? text.split('\n').slice(1) : null
  if (clean) {
    if (!row.latest_is_current_turnover && !(event === 'reminder' && own && !untitled)) return words
    const checkoutDay = row.job_checkout_at !== null && row.record_timezone !== null ? bookingDay(row.job_checkout_at, row.record_timezone) : null
    const window = turnoverWindow({ starts_at: row.job_starts_at, due_at: row.job_due_at, timezone: row.time_zone }, checkoutDay, locale)
    if (untitled) {
      if (!row.record_title) throw new Error('The active turnover has no home')
      const guest = row.job_guest_name ? firstName(row.job_guest_name) : platformText(locale, 'cms.guest')
      return { ...words, preview: [turnoverDetail(window, row.record_title, guest, locale), ...post ?? []].join('\n') }
    }
    const checkout = platformText(locale, 'cms.checkout_value_1', { value_1: [calendarDate(window.startDay, locale), window.start].filter(Boolean).join(', ') })
    return say([[checkout, window.deadline].filter(Boolean).join(' · '), ...post ?? []].join('\n'))
  }
  // A warning says what is late, and a reminder of another job names it.
  if (event === 'warning' || event === 'reminder' && !own || own && event && untitled) return words
  const at = (instant: string) => `${calendarDate(bookingDay(instant, row.time_zone), locale)}, ${clockTime(instant, row.time_zone, locale)}`
  return say((post ?? [row.job_due_at && platformText(locale, 'cms.due_value_1', { value_1: at(row.job_due_at) }), row.job_notes]).filter(Boolean).join('\n'))
}

type LatestMessage = { authorKind: MessageRow['author_kind']; actorUserId: string | null; actorName: string | null; eventName: string | null; text: string | null; photos: number; sentAt: string }

/** "You", or the sender's first name, before the preview. */
/** "Blawby update", the sender of Blawby's own notices in a row's preview. */
const update = (locale: string) => platformText(locale, 'cms_metadata.messages.blawby_update')

/** What the viewer owes in a conversation, as its Priority row says it. */
const owedText = (row: ListRow, guestName: string, locale: string, now: Date) => row.owed_task === null ? null
  : owedWork(JSON.parse(row.owed_task) as OwedTask, firstName(guestName), row.product_kind === 'service', locale, now)

function previewFrom(message: LatestMessage, context: { guestName: string; viewerId: string; primaryGuestId: string | null; buyer: boolean; business: string; locale: string }): string {
  // The booking's own opening message is the guest's, as the conversation draws it.
  if (message.authorKind === 'guest' || message.eventName === OPENING_EVENT) {
    if (message.actorUserId === context.viewerId || (context.buyer && context.primaryGuestId === context.viewerId && message.actorUserId === null)) return platformText(context.locale, 'cms.you_08b041')
    if (message.actorUserId && message.actorUserId !== context.primaryGuestId && message.actorName) return firstName(message.actorName)
    return context.guestName
  }
  if (isPlatformMessageAuthor(message.authorKind) && message.eventName === MIRRORED_EVENT) return 'Airbnb Support'
  if (context.buyer) return context.business
  // The reader's own words are theirs whoever delivered them, a scheduled send included, as the conversation heads them.
  if (message.actorUserId === context.viewerId) return platformText(context.locale, 'cms.you_08b041')
  if (message.authorKind === 'member' && message.actorUserId) {
    if (!message.actorName) throw new Error('A team reply has no author name')
    return firstName(message.actorName)
  }
  // Typed on Airbnb by whoever hosts there; older mirrors carry no sender name.
  if (message.authorKind === 'member' && message.eventName === MIRRORED_EVENT) return message.actorName ?? context.business
  return isPlatformMessageAuthor(message.authorKind) ? 'Blawby' : platformText(context.locale, 'cms_metadata.messages.deleted_account')
}

function guestUnreadScope(userId: string | { sql: string }, now: Date) {
  return inboxScope(null, { userId, buyerAudience: true, mailbox: 'current', unreadOnly: true }, now.toISOString())
}

/** One flat join: nothing in the rule stands inside another subquery of it. An unread message also proves the session was written in. No conversation the member is a guest of passes. */
function workspaceUnreadScope(now: Date) {
  const unread = unreadSql('gt', { sql: 'mailbox_member.userId' }, undefined, 'member')
  const past = pastSql(now.toISOString())
  return { from: `conversations gt${operationalRecordSql()}
      LEFT JOIN conversation_participants me ON me.conversation_id = gt.id AND me.organization_id = gt.organization_id AND me.user_id = mailbox_member.userId`,
  where: `gt.organization_id = mailbox_member.organizationId AND gt.blocked_at IS NULL AND ${HAS_CONVERSATION_SQL} AND ${unread.sql}
      AND NOT ${past.sql} AND CASE WHEN gt.kind = 'team' THEN me.role = 'member' ELSE ${guestConversationMemberSql('gt', 'mailbox_member')} END`,
  params: [...unread.params, ...past.params] }
}

/** Whether `from` holds a row. SQLite adds an expression's whole height again for each subquery inside it, and D1 allows 100: read as a table, the scope starts from none. */
const hasRowSql = (from: string) => `SELECT COUNT(*) AS has_unread FROM (SELECT 1 FROM ${from} LIMIT 1)`

export function hasUnreadQuery(organizationId: string | { sql: string } | null, userId: string | { sql: string }, now: Date): BatchQuery {
  if (organizationId === null) {
    const scope = guestUnreadScope(userId, now)
    return { query: hasRowSql(`${scope.from} WHERE ${scope.where}`), params: scope.params }
  }
  const scope = workspaceUnreadScope(now)
  return { query: hasRowSql(`member mailbox_member CROSS JOIN ${scope.from}
    WHERE mailbox_member.userId = ${typeof userId === 'string' ? '?' : userId.sql}
      AND mailbox_member.organizationId = ${typeof organizationId === 'string' ? '?' : organizationId.sql}
      AND ${scope.where}`),
  params: [...typeof userId === 'string' ? [userId] : [], ...typeof organizationId === 'string' ? [organizationId] : [], ...scope.params] }
}

export function presentHasUnread(result: D1Result | undefined): boolean {
  const row = result?.results[0] as { has_unread: number } | undefined
  if (!row) throw new Error('Unread conversations could not be read')
  return row.has_unread === 1
}

/** The Better Auth member row distinguishes an empty inbox from a workspace the user cannot read. */
function workspaceMembershipQuery(organizationId: string, userId: string | { sql: string }): BatchQuery {
  return { query: `SELECT id FROM member WHERE userId = ${typeof userId === 'string' ? '?' : userId.sql} AND organizationId = ?`,
    params: typeof userId === 'string' ? [userId, organizationId] : [organizationId] }
}

function requireInboxMembership(result: D1Result | undefined) {
  if (!result?.results[0]) throw new HTTPError({ statusCode: 404, message: 'Not found or access denied', data: { code: 'ORGANIZATION_NOT_FOUND', field: 'organizationId' } })
}

/** Share the precise list and unread scope between a standalone inbox read and a signed screen's membership batch. `beside` is the open conversation, read under the same filter whatever page or mailbox holds it. */
export function prepareInboxRead(organization: string | { sql: string } | null, options: Omit<ListGuestThreadsOptions, 'userId'>, user: string | { sql: string }, now = new Date(), beside?: string) {
  const scope = { ...options, buyerAudience: organization === null }
  return {
    queries: [conversationListQuery(organization, { ...scope, userId: user }, now, beside), hasUnreadQuery(organization, user, now)],
    first: firstListedConversationQuery(organization, { ...scope, userId: user }, now),
    read([list, unread]: D1Result[], userId: string) {
      if (!list) throw new Error('Conversation list could not be read')
      const rows = list.results as ListRow[]
      const present = (items: ListRow[], mailbox = scope.mailbox) => presentConversationList(items, { ...scope, mailbox, userId }, now)
      const threads = present(beside === undefined ? rows : rows.filter(row => !row.off_page))
      const offPage = beside === undefined ? undefined : rows.find(row => row.off_page === 1)
      // The selected thread can be the lookahead row used to compute pagination.
      const open = offPage ? present([offPage], 'past')[0] : beside === undefined ? undefined : threads.find(row => row.id === beside)
      return { threads, has_unread: presentHasUnread(unread), beside: open }
    },
  }
}

export function prepareWorkspaceInboxRead(organizationId: string, options: Omit<ListGuestThreadsOptions, 'userId'>, user: string | { sql: string }, now = new Date()) {
  const plan = prepareInboxRead(organizationId, options, user, now)
  return {
    queries: [workspaceMembershipQuery(organizationId, user), ...plan.queries],
    read([membership, ...rows]: D1Result[], userId: string) {
      requireInboxMembership(membership)
      return plan.read(rows, userId)
    },
  }
}

export function prepareWorkspaceUnreadRead(organizationId: string, user: string | { sql: string }, now = new Date()) {
  return {
    queries: [workspaceMembershipQuery(organizationId, user), hasUnreadQuery(organizationId, user, now)],
    read([membership, unread]: D1Result[]) {
      requireInboxMembership(membership)
      return { has_unread: presentHasUnread(unread) }
    },
  }
}

export async function readWorkspaceInbox(db: DbClient, organizationId: string, opts: ListGuestThreadsOptions, now = new Date()) {
  const plan = prepareWorkspaceInboxRead(organizationId, opts, opts.userId, now)
  return plan.read(await executeBatch(db, plan.queries, { operation: 'Read workspace inbox' }), opts.userId)
}

/** A guest's own inbox: their conversations with every business, and whether its Current mailbox holds an unread one. */
export async function readGuestInbox(db: DbClient, opts: ListGuestThreadsOptions, now = new Date()) {
  const plan = prepareInboxRead(null, opts, opts.userId, now)
  return plan.read(await executeBatch(db, plan.queries, { operation: 'Read guest inbox' }), opts.userId)
}

/** The unread count used by notifications and the app's cross-workspace badge. */
export function unreadBadgeQuery(userId: string | { sql: string }, now = new Date()): BatchQuery {
  const guest = guestUnreadScope(userId, now)
  const workspace = workspaceUnreadScope(now)
  return { query: `SELECT SUM(unread) AS count FROM (SELECT COUNT(*) AS unread FROM ${guest.from} WHERE ${guest.where}
      UNION ALL SELECT COUNT(*) FROM member mailbox_member CROSS JOIN ${workspace.from}
        WHERE mailbox_member.userId = ${typeof userId === 'string' ? '?' : userId.sql} AND ${workspace.where})`,
    params: [...guest.params, ...typeof userId === 'string' ? [userId] : [], ...workspace.params] }
}

function unreadBadgeFrom(result: D1Result | undefined): number {
  const row = result?.results[0] as { count: number } | undefined
  if (!row || !Number.isSafeInteger(row.count) || row.count < 0) throw new Error('Unread conversations for the app badge could not be counted')
  return row.count
}

export async function unreadBadge(db: DbClient, userId: string): Promise<number> {
  const [result] = await executeBatch(db, [unreadBadgeQuery(userId)])
  return unreadBadgeFrom(result)
}

/** The account and every current membership use the same unread scope, with no per-workspace requests. */
export function prepareUnreadMailboxes(now = new Date()) {
  const guest = guestUnreadScope({ sql: BATCH_VIEWER.user }, now)
  const workspace = workspaceUnreadScope(now)
  // Start with the guest's distinct organizations, including booking seats for shared sessions.
  // The inbox still checks each conversation inside those organizations.
  return { queries: [{
    query: `SELECT COUNT(*) AS count FROM
      (SELECT DISTINCT organization_id FROM conversation_participants WHERE user_id = ${BATCH_VIEWER.user} AND role = 'guest') guest_org
      CROSS JOIN ${guest.from} WHERE gt.organization_id = guest_org.organization_id AND ${guest.where}`, params: guest.params,
  }, {
    // Every membership has a row, whatever its inbox holds.
    query: `SELECT organization_id, SUM(unread) AS unread_count
      FROM (SELECT organizationId AS organization_id, 0 AS unread FROM member WHERE userId = ${BATCH_VIEWER.user}
        UNION ALL SELECT mailbox_member.organizationId, 1 FROM member mailbox_member CROSS JOIN ${workspace.from}
          WHERE mailbox_member.userId = ${BATCH_VIEWER.user} AND ${workspace.where})
      GROUP BY organization_id ORDER BY organization_id`, params: workspace.params,
  }], read([guestRows, organizationRows]: D1Result[]) {
    const guestCount = unreadBadgeFrom(guestRows)
    const organizations = organizationRows!.results as { organization_id: string; unread_count: number }[]
    return { account_has_unread: guestCount > 0,
      organizations: organizations.map(row => ({ organization_id: row.organization_id, has_unread: row.unread_count > 0 })),
      badge_count: organizations.reduce((sum, row) => sum + row.unread_count, guestCount),
    }
  } }
}

/** Which of these conversations the viewer has unread, by the one statement. */
export { listUnreadIds }

/** Booking mutations also reconcile approval and change requests. */
export function conversationTaskQueries(conversationId: string | BatchQuery, now: string): BatchQuery[] {
  const conversation = typeof conversationId === 'string' ? { query: '?', params: [conversationId] } : conversationId
  const conversationParams = conversation.params ?? []
  return [{
    // A booking waiting for the business's approval is work until it is approved, declined or cancelled.
    query: `UPDATE tasks SET status = CASE WHEN b.status = 'cancelled' THEN 'cancelled' ELSE 'done' END, closed_at = ?, version = tasks.version + 1, updated_at = ?,
        closed_by_user_id = (SELECT e.author_user_id FROM messages e WHERE e.conversation_id = c.id AND e.event_name IN ('booking.confirm', 'booking.reject', 'booking.cancel') ORDER BY e.sequence DESC LIMIT 1)
      FROM conversations c JOIN bookings b ON b.id = c.booking_id AND b.organization_id = c.organization_id
      WHERE c.id = ${conversation.query} AND tasks.dedupe_key = 'booking_review:' || b.id AND tasks.status = 'open'
        AND (b.status <> 'pending' OR ${stayRequestPayBySql('c.id')} IS NOT NULL)`,
    params: [now, now, ...conversationParams],
  }, {
    query: `INSERT INTO tasks (id, organization_id, kind, subject_type, subject_id, product_id, location_id, assigned_member_id, due_at, timezone, status, dedupe_key, version, created_at, updated_at)
      SELECT ?, b.organization_id, 'booking_review', 'booking', b.id, b.product_id, b.location_id,
        CASE WHEN b.product_session_id IS NOT NULL THEN ${bookingAssignedMemberSql('b')} END,
        CASE WHEN ${stayRequestRespondBySql('b')} IS NOT NULL THEN b.created_at ELSE b.starts_at END,
        b.timezone, 'open', 'booking_review:' || b.id, 1, ?, ?
        FROM conversations c
        JOIN bookings b ON b.id = c.booking_id AND b.organization_id = c.organization_id
       WHERE c.id = ${conversation.query} AND c.kind = 'booking' AND b.status = 'pending' AND ${stayRequestPayBySql('c.id')} IS NULL
      ON CONFLICT (dedupe_key) DO NOTHING`,
    params: [crypto.randomUUID(), now, now, ...conversationParams],
  }, {
    // A change is answered, or replaced by a newer proposal or a move: its task is done, by whoever answered or replaced it.
    // A change on a cancelled booking has nothing left to answer: its task is cancelled.
    query: `UPDATE tasks SET status = CASE WHEN ${CHANGE_ANSWERED_SQL} THEN 'done' ELSE 'cancelled' END, closed_at = ?, version = tasks.version + 1, updated_at = ?,
        closed_by_user_id = (SELECT answer.author_user_id FROM messages answer WHERE answer.conversation_id = p.conversation_id
          AND (answer.dedupe_key = 'booking-change-decision:' || p.id OR (answer.event_name IN ('booking_change.requested', 'booking_change.moved') AND answer.sequence > p.sequence))
          ORDER BY answer.sequence LIMIT 1)
      FROM messages p
      WHERE tasks.kind = 'booking_change' AND tasks.status = 'open' AND tasks.dedupe_key = 'booking_change:' || p.id
        AND p.conversation_id = ${conversation.query} AND p.event_name = 'booking_change.requested'
        AND (${CHANGE_ANSWERED_SQL} OR EXISTS (SELECT 1 FROM bookings cancelled WHERE cancelled.id = tasks.subject_id AND cancelled.status = 'cancelled'))`,
    params: [now, now, ...conversationParams],
  }, {
    // A change that needs the business: one the guest asked for, or a business proposal on a booking, open until
    // its `starts_at`, when it expires unanswered (expireDueTasks).
    query: `INSERT INTO tasks (id, organization_id, kind, subject_type, subject_id, product_id, location_id, starts_at, timezone, status, dedupe_key, version, created_at, updated_at)
      SELECT lower(hex(randomblob(16))), r.organization_id, 'booking_change', 'booking', record.id, record.product_id, r.location_id,
          CASE WHEN p.event_name = 'booking_change.requested' AND NOT (${GUEST_CAUSED_SQL('p', 'r')})
            THEN min(strftime('%Y-%m-%dT%H:%M:%fZ', p.occurred_at, '+7 days'), ${BOOKING_ENDS_SQL('record')}) END,
          record.timezone, 'open', 'booking_change:' || p.id, 1, ?, ?
        FROM conversations r
        JOIN bookings record ON record.id = r.booking_id AND record.organization_id = r.organization_id
        JOIN messages p ON p.conversation_id = r.id
       WHERE r.id = ${conversation.query} AND p.event_name = 'booking_change.requested' AND NOT ${CHANGE_ANSWERED_SQL}
           AND record.status <> 'cancelled'
           -- A stay's change proposed by the business waits on the guest's channel, not on the business.
           AND (${GUEST_CAUSED_SQL('p', 'r')} OR record.product_session_id IS NOT NULL)
      ON CONFLICT (dedupe_key) DO NOTHING`,
    params: [now, now, ...conversationParams],
  }]
}

/** Airbnb records who initiated its proposal even when the guest has no account. */
const GUEST_CAUSED_SQL = (message: string, conversation: string) => `(CASE
  WHEN ${message}.channel = 'airbnb' AND ${message}.payload_json ->> '$.source' = 'airbnb'
    THEN ${message}.payload_json ->> '$.initiated_by' IS 'guest'
  ELSE ${message}.author_user_id IS ${conversation}.user_id AND ${conversation}.user_id IS NOT NULL
END)`

/** A change proposal (message `p`) has its answer, or a newer proposal or a move replaced it. */
const CHANGE_ANSWERED_SQL = `(EXISTS (SELECT 1 FROM messages answer WHERE answer.conversation_id = p.conversation_id AND answer.dedupe_key = 'booking-change-decision:' || p.id)
  OR EXISTS (SELECT 1 FROM messages later WHERE later.conversation_id = p.conversation_id AND later.event_name IN ('booking_change.requested', 'booking_change.moved') AND later.sequence > p.sequence))`

/** The conversation's tasks follow its messages, after a message lands outside a batch that already carried them. */
export async function reconcileConversationTasks(db: DbClient, conversationId: string): Promise<void> {
  await executeBatch(db, conversationTaskQueries(conversationId, new Date().toISOString()), { operation: 'Reconcile conversation tasks' })
}

/**
 * A member's own Mute: true mutes (already muted keeps its time), false clears it. Answers with the seat as saved. Only a member with access to
 * the conversation has one; a guest, or a member of another organization, is refused as not finding it.
 */
export async function setConversationSeat(db: DbClient, input: { organizationId: string; conversationId: string; userId: string; muted_at?: boolean }): Promise<{ muted_at: string | null }> {
  if (typeof input.muted_at !== 'boolean') throw new HTTPError({ statusCode: 422, message: 'Specify muted_at', data: { code: 'INVALID_BODY_FIELD', field: 'muted_at' } })
  const [written, saved] = await executeBatch(db, [
    muteQuery({ ...input, guard: participantGuard('c', input.userId, 'member'), on: input.muted_at, now: new Date().toISOString() }),
    { query: 'SELECT muted_at FROM conversation_participants WHERE conversation_id = ? AND user_id = ?', params: [input.conversationId, input.userId] },
  ], { operation: 'Set conversation mute' })
  if (!written?.meta?.changes) conversationAccessDenied()
  const seat = saved!.results[0] as { muted_at: string | null } | undefined
  if (!seat) throw new Error(`The seat of conversation ${input.conversationId} was not saved`)
  return seat
}

/**
 * Archive or unarchive a conversation for one person (D2): it leaves their
 * Current list for Past, and a new message from someone else brings it back.
 * A conversation the quiet rule keeps in Past cannot be brought back by
 * unarchiving, and a blocked one is in Blocked, not in either.
 */
/** A scheduled message of this conversation that has no transcript entry yet. */
export const unpostedSendSql = (conversation: string, scheduled: string) => `${scheduled}.organization_id = ${conversation}.organization_id
  AND ${scheduled}.message_id IS NULL AND ${scheduled}.task_id IS NULL
  AND (${scheduled}.conversation_id = ${conversation}.id OR (${scheduled}.conversation_id IS NULL AND ${conversation}.kind = 'booking' AND ${scheduled}.booking_id = ${conversation}.booking_id))`

/** The business's own reply that reached the conversation: typed here on the web, accepted by its provider, or written on the channel itself. */
const successfulBusinessReplySql = (reply: string) => `${reply}.author_kind = 'member' AND ${messageHasContentSql(reply)} AND (${reply}.event_name = '${MIRRORED_EVENT}'
  OR (${reply}.event_name = '${MEMBER_REPLY_EVENT}' AND (${reply}.channel = 'web' OR EXISTS (SELECT 1 FROM guest_thread_deliveries sent
    WHERE sent.message_id = ${reply}.id AND sent.purpose = 'member_reply' AND sent.status IN ('accepted', 'sent', 'delivered', 'read')))))`

/** A scheduled message with no transcript entry is marked until it is dismissed or the business replies after it failed. */
export const markedUnpostedSendSql = (conversation: string, scheduled: string) => `(${scheduled}.dismissed_at IS NULL AND NOT EXISTS (SELECT 1 FROM messages reply
  WHERE reply.conversation_id = ${conversation}.id AND julianday(COALESCE(json_extract(reply.payload_json, '$.provider_inserted_at'), reply.occurred_at)) > julianday(${scheduled}.updated_at)
    AND ${successfulBusinessReplySql('reply')}))`

/**
 * Whether a message in this conversation was not delivered, as iOS Messages marks the conversation: a reply with any delivery still
 * marked (markedDeliverySql), or a scheduled message that never reached it. Sending it again, or dismissing it, takes the mark away.
 */
export const notDeliveredSql = (conversation: string) => `(EXISTS (SELECT 1 FROM messages fm JOIN guest_thread_deliveries fd ON fd.message_id = fm.id
    WHERE fm.conversation_id = ${conversation}.id AND ${markedDeliverySql('fd')})
  OR EXISTS (SELECT 1 FROM scheduled_guest_messages fs WHERE ${unpostedSendSql(conversation, 'fs')} AND fs.status IN ('failed', 'sending') AND fs.reason IS NOT NULL AND ${markedUnpostedSendSql(conversation, 'fs')}))`

/** Clear the Inbox mark while keeping each message and its delivery failure in the thread. */
export async function dismissNotDelivered(db: DbClient, input: { organizationId: string; conversationId: string; guard: ConversationGuard }): Promise<{ not_delivered: boolean }> {
  const now = new Date().toISOString()
  // The seat that may send here, checked by each write itself.
  const seated = `EXISTS (SELECT 1 FROM conversations c WHERE c.organization_id = ? AND c.id = ? AND c.kind <> 'team' AND (${input.guard.sql}))`
  const seatedParams = [input.organizationId, input.conversationId, ...input.guard.params]
  const [, , after] = await executeBatch(db, [{
    query: `UPDATE guest_thread_deliveries SET dismissed_at = ? WHERE (status = 'failed' OR (status = 'pending' AND error IS NOT NULL)) AND dismissed_at IS NULL AND purpose IN ${REPLY_PURPOSES_SQL}
      AND message_id IN (SELECT id FROM messages WHERE organization_id = ? AND conversation_id = ?) AND ${seated}`,
    params: [now, input.organizationId, input.conversationId, ...seatedParams],
  }, {
    query: `UPDATE scheduled_guest_messages SET dismissed_at = ? WHERE dismissed_at IS NULL
      AND id IN (SELECT fs.id FROM conversations c JOIN scheduled_guest_messages fs ON ${unpostedSendSql('c', 'fs')}
        WHERE fs.status IN ('failed', 'sending') AND fs.reason IS NOT NULL AND c.organization_id = ? AND c.id = ?) AND ${seated}`,
    params: [now, input.organizationId, input.conversationId, ...seatedParams],
  }, {
    query: `SELECT ${notDeliveredSql('c')} AS not_delivered FROM conversations c WHERE c.organization_id = ? AND c.id = ? AND (${input.guard.sql})`,
    params: seatedParams,
  }], { operation: 'Dismiss not delivered' })
  const left = after!.results[0] as { not_delivered: number } | undefined
  if (!left) conversationAccessDenied()
  return { not_delivered: left.not_delivered === 1 }
}

export async function archiveConversation(db: DbClient, input: { organizationId: string; conversationId: string; userId: string; archived: boolean; guard?: ConversationGuard }): Promise<{ archived: boolean }> {
  const now = new Date().toISOString()
  const rule = pastByRuleSql(now)
  const row = await queryFirst<{ blocked_at: string | null; past_by_rule: number }>(db, `
    SELECT gt.blocked_at, ${rule.sql} AS past_by_rule FROM conversations gt${operationalRecordSql()}
     WHERE gt.organization_id = ? AND gt.id = ?`, [...rule.params, input.organizationId, input.conversationId])
  if (!row) throw new HTTPError({ statusCode: 404, message: 'Conversation not found', data: { code: 'THREAD_NOT_FOUND', field: 'conversation_id' } })
  if (row.blocked_at !== null) throw new HTTPError({ statusCode: 409, message: 'A blocked guest’s conversation is in Blocked; unblock it first', data: { code: 'INVALID_TRANSITION', field: 'archived' } })
  if (!input.archived && row.past_by_rule === 1) throw new HTTPError({ statusCode: 409, message: 'This conversation is past because it has been quiet for 30 days', data: { code: 'INVALID_TRANSITION', field: 'archived' } })
  const [written] = await executeBatch(db, [archiveQuery({ ...input, now })], { operation: input.archived ? 'Archive conversation' : 'Unarchive conversation' })
  if (!written?.meta?.changes) conversationAccessDenied()
  return { archived: input.archived }
}
