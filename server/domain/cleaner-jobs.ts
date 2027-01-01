import { PLATFORM_MESSAGE_AUTHOR_KINDS_SQL } from '~/shared/messages-contract'
import { d1JsonStringSet, d1JsonValue, execute, executeBatch, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { isOrganizationWideRole } from '~/server/utils/member-access'
import { MAX_BODY, jobSeating, jobThreadParticipantsKey, postAutomaticTeamMessage } from '~/server/domain/team-messages'
import { firstName, jobHandover, type JobFacts } from '~/server/domain/guest-threads/presentation'
import { bookingDay } from '~/server/domain/requests'
import { isJobTask, jobBookingIdSql, jobEndKeys, jobKey, jobSubject, planTurnoverClockChange, jobLineText, taskPresentationForUser, turnoverStartDay, type JobLine, type JobSubject, type ReportQuote, type TaskRow, type TaskView } from '~/server/domain/tasks'
import { notifyTaskStarting, resumeTeamAssignmentNotification } from '~/server/utils/notifications'
import { addLocalDays, formatTimestampWithZone, localDateAt, localDateTimeToInstant } from '~/utils/timezone'
import { publishDashboardInvalidation } from '~/server/cloudflare/guest-inbox-events'
import type { CloudflareEnv } from '~/server/utils/auth'

/*
  A person's jobs live in team conversations. Each job given to a member is
  posted into the stay's conversation with that person and every owner and admin, the same conversation the app's "Message host" opens.
  A stay's job keeps that one conversation when someone else is given it: they join it and whoever had the job leaves; a repair goes to its place's conversation with them.
  Reminders follow in it: the evening before, the morning of, and a warning to
  the hosts when the home is not done two hours before the guests arrive. A
  move or a cancellation is told there at once. Every post has its own key, so
  a wake that runs twice sends nothing twice.

  The write queues the IDs of the tasks it changed. The consumer posts what a
  job says now and stores what it says later as rows of the one outbox. The
  business hub sends those rows when they are due. Nothing here
  runs on a timer. Every job has a conversation, a job an owner keeps for
  themselves too. Every other assigned task with a start time has its
  morning-of reminder as the task alert.
*/

const EVENING_BEFORE = '18:00'
const MORNING_OF = '08:00'
const WARNING_BEFORE_ARRIVAL_MS = 2 * 3_600_000

interface Member { id: string; userId: string; role: string; name: string }

interface Roster {
  acceptance: string | null
  /** Every seat: the cleaner and every owner and admin. */
  seats: string[]
  /** The people the job is for, as users: told by every channel they keep. */
  cleaners: string[]
  /** The owners and admins, as users: told when a job runs late. */
  hosts: string[]
}

function rosterFor(task: TaskRow, members: Member[]): Roster | null {
  const hosts = members.filter(member => isOrganizationWideRole(member.role))
  // Whoever has the job, an owner who keeps it for themselves too, hears about it in its conversation.
  const cleaner = members.find(member => member.id === task.assigned_member_id)
  if (!cleaner) return null
  return {
    acceptance: task.accepted_member_id === cleaner.id ? firstName(cleaner.name) : null,
    seats: [...new Set([cleaner, ...hosts].map(member => member.id))].sort(),
    cleaners: [cleaner.userId],
    hosts: [...new Set(hosts.map(member => member.userId))],
  }
}

/** An assignment's post: the facts it is read from, and its English. */
function jobCard(task: TaskRow & { party: number | null }, facts: JobFacts, view: TaskView, quote: ReportQuote | null, acceptance: string | null): { line: JobLine; body: string } {
  const shared = { notes: view.notes, declined: view.confirmation?.declined ?? [], earlier_declines_omitted: false, accepted: acceptance }
  if (task.kind === 'maintenance' && !view.place) throw new Error(`Repair ${task.id} has no place`)
  const line: JobLine = task.kind === 'turnover'
    ? { ...shared, said: 'clean', home: view.sheet.title, guest: facts.guest, day: facts.date!, starts_at: task.starts_at, due_at: task.due_at, timezone: task.timezone }
    : { ...shared, said: 'repair', place: view.place!, title: view.title, due_at: task.due_at, timezone: task.timezone, quote }
  const body = jobLineText(line, '', 'en').trim()
  if (!line.declined.length || body.length <= MAX_BODY) return { line, body }
  // The job keeps the full history. Never crowd instructions or the new cleaner’s answer out of the post.
  const omitted: JobLine = { ...line, declined: [], earlier_declines_omitted: true }
  return { line: omitted, body: jobLineText(omitted, '', 'en').trim() }
}

/** How a post names the job in a sentence: "maintenance at Ocean Avenue Studio: AC not cooling", "clean at Cabin 63". */
function jobPhrase(view: TaskView, about: 'at' | 'with', when: string): string {
  if (view.kind === 'maintenance') return `maintenance at ${view.place}: ${view.title}`
  return `${view.sheet.heading.toLowerCase()} ${about} ${view.sheet.title}${when}`
}

type ReminderTask = Pick<TaskRow, 'id' | 'starts_at' | 'due_at' | 'timezone' | 'kind' | 'subject_type' | 'subject_id' | 'dedupe_key' | 'location_id'>

/** The reminders a job gets, each with its key and delivery window. */
function reminders(task: ReminderTask): Array<{ key: string; at: Date; until: Date; kind: 'evening' | 'morning' | 'warning' }> {
  const anchor = task.starts_at ?? task.due_at
  if (anchor === null) return []
  const day = localDateAt(new Date(anchor), task.timezone)
  const at = (date: string, time: string) => localDateTimeToInstant(date, time, task.timezone, 'compatible')
  const windowEnd = task.due_at !== null ? new Date(task.due_at) : new Date(Date.parse(anchor) + 12 * 3_600_000)
  const out: ReturnType<typeof reminders> = [
    // It says "Tomorrow", which stops being true when the job's day begins.
    { kind: 'evening', key: `reminder:${task.id}:evening:${day}`, at: at(addLocalDays(day, -1), EVENING_BEFORE), until: at(day, '00:00') },
    { kind: 'morning', key: `reminder:${task.id}:morning:${day}`, at: at(day, MORNING_OF), until: windowEnd },
  ]
  // Only a stay has guests arriving at a home that must be ready.
  if (task.due_at !== null && isJobTask(task) && jobSubject(task).unit === 'nights') out.push({ kind: 'warning', key: `warning:${task.id}:${task.due_at}`, at: new Date(Date.parse(task.due_at) - WARNING_BEFORE_ARRIVAL_MS), until: new Date(task.due_at) })
  return out
}

function startReminder(task: ReminderTask) {
  const morning = reminders(task).find(reminder => reminder.kind === 'morning')
  if (!morning) return null
  const day = localDateAt(morning.at, task.timezone)
  return { ...morning, key: `task-starting:${task.id}:${day}` }
}

/** A later send for a task, stored in the outbox under its key: a reminder in the job's conversation, or the start alert of a task that has none. */
interface PlannedSend { id: string; due_at: string; body: string; conversation_id: string | null }

/** The task's pending sends become exactly these: new ones stored, changed ones rewritten, the rest cancelled. A sent one is never touched. */
function plannedSendQueries(organizationId: string, tasks: Array<{ id: string; timezone: string; version: number; plan: PlannedSend[] }>, now: string, warningsOnly = false): BatchQuery[] {
  if (!tasks.length) return []
  const plans = d1JsonValue(tasks.map(({ id, timezone, version, plan }) => ({ id, timezone, version, plan })))
  const current = `EXISTS (SELECT 1 FROM tasks t WHERE t.id = task.value ->> 'id' AND t.organization_id = ?
    AND t.version = task.value ->> 'version')`
  return [{
    query: `UPDATE scheduled_guest_messages SET status = 'cancelled', error_code = 'job_changed', reason = NULL, updated_at = ?
      FROM json_each(?) task WHERE organization_id = ? AND task_id = task.value ->> 'id' AND status = 'pending'
        AND ${current}
        ${warningsOnly ? "AND substr(scheduled_guest_messages.id, 1, 8) = 'warning:'" : ''}
        AND scheduled_guest_messages.id NOT IN (SELECT value ->> 'id' FROM json_each(task.value -> 'plan'))`,
    params: [now, plans, organizationId, organizationId],
  }, {
    query: `INSERT INTO scheduled_guest_messages (id, organization_id, task_id, conversation_id, body, due_at, timezone, status, created_at, updated_at)
      SELECT send.value ->> 'id', ?, task.value ->> 'id', send.value ->> 'conversation_id', send.value ->> 'body',
        send.value ->> 'due_at', task.value ->> 'timezone', 'pending', ?, ?
      FROM json_each(?) task CROSS JOIN json_each(task.value -> 'plan') send WHERE ${current}
      ON CONFLICT (id) DO UPDATE SET conversation_id = excluded.conversation_id, body = excluded.body, due_at = excluded.due_at,
        timezone = excluded.timezone, status = 'pending', reason = NULL, error_code = NULL, started_at = NULL, updated_at = excluded.updated_at
        WHERE (scheduled_guest_messages.status = 'cancelled' AND scheduled_guest_messages.error_code IN ('job_changed', 'job_reminder_passed'))
          OR (scheduled_guest_messages.status = 'pending'
          AND (scheduled_guest_messages.conversation_id IS NOT excluded.conversation_id OR scheduled_guest_messages.body <> excluded.body
            OR scheduled_guest_messages.due_at <> excluded.due_at OR scheduled_guest_messages.timezone <> excluded.timezone))`,
    params: [organizationId, now, now, plans, organizationId],
  }]
}

function warningBody(task: ReminderTask, home: string) {
  const arrival = formatTimestampWithZone(task.due_at!, 'en', task.timezone, { hour: 'numeric', minute: '2-digit' })
  return `${home} is not marked done and the next guests arrive at ${arrival}.`
}

export async function turnoverClockQueries(db: DbClient, organizationId: string, change: Parameters<typeof planTurnoverClockChange>[2], now: string) {
  const { queries, tasks } = await planTurnoverClockChange(db, organizationId, change, now)
  const schedules = tasks.map(task => {
    const plan = task.conversation_id === null ? [] : reminders(task).filter(reminder => reminder.kind === 'warning' && now < reminder.until.toISOString())
      .map(reminder => ({ id: reminder.key, due_at: reminder.at.toISOString(), body: warningBody(task, task.home_name), conversation_id: task.conversation_id }))
    return { id: task.id, timezone: task.timezone, version: task.version + 1, plan }
  })
  return { queries: [...queries, ...plannedSendQueries(organizationId, schedules, now, true)], tasks }
}

/** Post and schedule only the tasks recorded by the write. */
export async function postJobs(env: CloudflareEnv, db: DbClient, organizationId: string, taskIds: string[], quiet: boolean, actorUserId: string | null, deferAlertFailure?: (failure: AggregateError) => void, alertLater = false): Promise<void> {
  const now = new Date()
  // A repair reported by a guest carries the active photos of their message, read with the task.
  const tasks = await queryAll<TaskRow & { job_booking_id: string | null; report_photo_ids: string; home: string; guest: string | null; party: number | null; checkout: string | null; checkout_day: string | null; stay_timezone: string | null }>(db, `SELECT t.*, ${jobBookingIdSql('t')} AS job_booking_id,
    (SELECT json_group_array(asset_id) FROM (SELECT mp.asset_id FROM media_placements mp WHERE t.subject_type = 'message' AND mp.organization_id = t.organization_id
      AND mp.owner_type = 'message' AND mp.owner_id = t.subject_id AND mp.slot = 'attachments' AND mp.status = 'active' ORDER BY mp.sort_order)) AS report_photo_ids,
    COALESCE((SELECT COALESCE(home.internal_name, p.name) FROM products p LEFT JOIN product_stay_configs home ON home.organization_id = p.organization_id AND home.product_id = p.id
      WHERE p.organization_id = t.organization_id AND p.id = t.product_id), (SELECT title FROM business_locations WHERE organization_id = t.organization_id AND id = t.location_id)) AS home,
    (SELECT json_extract(c.payload_json, '$.guest.name') FROM conversations c WHERE c.organization_id = stay.organization_id AND c.booking_id = stay.id AND c.kind = 'booking') AS guest,
    stay.party_size AS party, stay.ends_at AS checkout, stay.actual_check_out_date AS checkout_day, stay.timezone AS stay_timezone
    FROM tasks t LEFT JOIN bookings stay ON t.kind = 'turnover' AND t.subject_type = 'booking' AND stay.organization_id = t.organization_id AND stay.id = t.subject_id WHERE t.organization_id = ? AND t.id IN (SELECT value FROM json_each(?))`,
  [organizationId, d1JsonStringSet(taskIds)])
  if (!tasks.length) return
  const [organization, members] = await Promise.all([
    queryFirst<{ name: string }>(db, 'SELECT name FROM organization WHERE id = ?', [organizationId]),
    queryAll<Member>(db, 'SELECT m.id, m.userId, m.role, u.name FROM member m JOIN user u ON u.id = m.userId WHERE m.organizationId = ?', [organizationId]),
  ])
  if (!organization) throw new Error(`Organization ${organizationId} is missing`)
  const subjectIds = [...new Set(tasks.flatMap(task => task.job_booking_id && isJobTask(task) ? [task.job_booking_id] : []))]
  // A repair's conversation is its place's.
  const placeIds = [...new Set(tasks.flatMap(task => task.kind === 'maintenance' && task.location_id ? [task.location_id] : []))]
  const posted = subjectIds.length || placeIds.length ? await queryAll<{ message_id: string; thread_id: string; subject_id: string; participants_key: string; pending_email_id: string | null; pending_non_email: number; idempotency_key: string; member_id: string | null; job: string | null; body: string }>(db, `
    WITH relevant_threads AS (
      SELECT id FROM conversations WHERE organization_id = ? AND kind = 'team' AND booking_id IN (SELECT value FROM json_each(?))
      UNION
      SELECT id FROM conversations WHERE organization_id = ? AND kind = 'team' AND booking_id IS NULL AND location_id IN (SELECT value FROM json_each(?))
    )
    SELECT m.id AS message_id, m.conversation_id AS thread_id, COALESCE(t.booking_id, t.location_id) AS subject_id, t.participants_key,
      (SELECT d.id FROM guest_thread_deliveries d WHERE d.message_id = m.id AND d.status = 'pending'
        AND d.channel = 'email' AND d.purpose = 'owner_alert' AND d.provider_message_id IS NULL) AS pending_email_id,
      EXISTS (SELECT 1 FROM guest_thread_deliveries d WHERE d.message_id = m.id AND d.status = 'pending'
        AND d.channel IN ('push', 'whatsapp') AND d.purpose = 'owner_alert') AS pending_non_email,
      json_extract(m.payload_json, '$.key') AS idempotency_key, json_extract(m.payload_json, '$.member_id') AS member_id, json_extract(m.payload_json, '$.job') AS job, m.body
    FROM relevant_threads r JOIN conversations t ON t.id = r.id JOIN messages m ON m.conversation_id = t.id
    WHERE m.author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL}) AND json_type(m.payload_json, '$.key') = 'text' ORDER BY m.conversation_id, m.sequence`,
    [organizationId, d1JsonStringSet(subjectIds), organizationId, d1JsonStringSet(placeIds)]) : []
  /** What each conversation was told, by key. A post from before posts carried their job has only its words. */
  const postsByThread = new Map<string, Map<string, { id: string; job?: JobFacts; body: string }>>()
  const threads = new Map<string, { subject_id: string; participants_key: string }>()
  for (const row of posted) {
    postsByThread.set(row.thread_id, (postsByThread.get(row.thread_id) ?? new Map()).set(row.idempotency_key, { id: row.message_id, job: row.job === null ? undefined : JSON.parse(row.job) as JobFacts, body: row.body }))
    threads.set(row.thread_id, { subject_id: row.subject_id, participants_key: row.participants_key })
  }
  const postedById = new Map(posted.map(row => [row.message_id, row]))
  const seatUsers = new Map<string, string[]>()
  if (threads.size) {
    for (const seat of await queryAll<{ thread_id: string; user_id: string }>(db, `SELECT s.conversation_id AS thread_id, s.user_id FROM conversation_participants s
        JOIN member m ON m.userId = s.user_id AND m.organizationId = s.organization_id WHERE s.organization_id = ? AND s.role = 'member'
          AND s.conversation_id IN (SELECT value FROM json_each(?))`,
    [organizationId, d1JsonStringSet([...threads.keys()])])) seatUsers.set(seat.thread_id, [...seatUsers.get(seat.thread_id) ?? [], seat.user_id])
  }
  const hostUsers = members.filter(member => isOrganizationWideRole(member.role)).map(member => member.userId)
  // The person whose change to the stay or job this event records already knows it: every notice it posts is read for them and alerts only the others.
  const post = async (task: TaskRow, job: JobFacts | undefined, subject: JobSubject, seats: readonly string[], key: string, body: string, alertUserIds: readonly string[], threadId?: string, delivery?: { photoAssetIds?: readonly string[]; memberId?: string; seating?: BatchQuery[]; leavingUserIds?: readonly string[]; line?: JobLine }) => {
    const result = await postAutomaticTeamMessage(env, db, { organizationId, subject, seatMemberIds: seats, body, idempotencyKey: key, alertUserIds: quiet ? [] : alertUserIds.filter(userId => userId !== actorUserId),
      addressedUserIds: alertUserIds.filter(userId => !hostUsers.includes(userId)), senderName: organization.name, threadId, job, ...delivery, alertLater, readByUserIds: actorUserId ? [actorUserId] : [], guard: { sql: 'EXISTS (SELECT 1 FROM tasks current_task WHERE current_task.organization_id = c.organization_id AND current_task.id = ? AND current_task.version = ?)', params: [task.id, task.version] } })
    postsByThread.set(result.threadId, (postsByThread.get(result.threadId) ?? new Map()).set(key, { id: result.messageId, job, body }))
    return result
  }
  const failures: unknown[] = []
  const alertFailures: unknown[] = []
  const stamp = now.toISOString()
  /** The start alert of a task with no conversation, stored for the morning of its day. */
  const startAlert = (task: TaskRow): PlannedSend[] => {
    const morning = startReminder(task)
    if (!morning || now >= morning.until || !task.assigned_member_id) return []
    return [{ id: morning.key, due_at: morning.at.toISOString(), body: 'Starts today', conversation_id: null }]
  }
  for (const task of tasks) {
    try {
      // What the job says later; a task that is not open says nothing more.
      const plan: PlannedSend[] = []
      const subject: JobSubject | null = isJobTask(task) ? jobSubject(task) : null
      if (task.kind === 'turnover' && task.party === null) throw new Error(`The stay of clean ${task.id} could not be read`)
      const date = task.kind === 'turnover'
        ? turnoverStartDay(task, task.checkout_day ?? (task.checkout === null ? null : bookingDay(task.checkout, task.stay_timezone!)))
        : task.due_at === null ? null : localDateAt(new Date(task.due_at), task.timezone)
      const facts: JobFacts | null = isJobTask(task) ? { task_id: task.id, kind: task.kind as JobFacts['kind'], status: task.status, product_id: task.product_id, home: task.home, title: task.title, guest: task.guest?.trim() ? firstName(task.guest) : null, party: task.party,
        date } : null
      const jobPrefix = `job:${task.id}:`
      const endKeys = jobEndKeys(task.id)
      const isJobPost = (key: string) => key.startsWith(jobPrefix)
      // The last recorded assignment or release says whether the thread still
      // carries this work.
      const lastPost = (threadId: string) => [...postsByThread.get(threadId) ?? []].findLast(([key]) =>
        isJobPost(key) || endKeys.some(end => key === end || key.startsWith(`${end}:`)))
      const lastCard = (threadId: string) => [...postsByThread.get(threadId) ?? []].findLast(([key]) => isJobPost(key))
      const carries = (threadId: string) => { const last = lastPost(threadId); return last !== undefined && isJobPost(last[0]) }
      // Whose job the conversation's last card was. A card posted before cards said so is in a conversation with its one cleaner, or with the hosts alone.
      const holder = (threadId: string) => postedById.get(lastCard(threadId)![1].id)?.member_id
        ?? (members.find(member => seatUsers.get(threadId)?.includes(member.userId) && !hostUsers.includes(member.userId))
          ?? members.find(member => member.id === task.assigned_member_id && hostUsers.includes(member.userId)))?.id
      // The conversation that carries the job now comes first.
      const elsewhere = [...threads].filter(([threadId, thread]) => thread.subject_id === subject?.id && lastCard(threadId))
        .sort(([a], [b]) => Number(carries(b)) - Number(carries(a)))
      const roster = subject ? rosterFor(task, members) : null
      if (!subject && !elsewhere.length) {
        await executeBatch(db, plannedSendQueries(organizationId, [{ ...task, plan: task.status === 'open' ? startAlert(task) : [] }], stamp), { operation: 'Store task start alert' })
        continue
      }
      const presented = roster || task.status === 'open' ? await taskPresentationForUser(db, env, organizationId, task.id, roster?.cleaners[0] ?? hostUsers[0] ?? null, now) : null
      const view = presented?.view ?? null
      // A booking may have changed while loading the card. Re-read on the
      // next queue delivery instead of using a new client's card in an old thread.
      if (view && view.version !== task.version) throw new Error(`Task ${task.id} changed while its job was being posted`)
      const about = subject?.unit === 'nights' || subject?.unit === 'location' ? 'at' : 'with'
      const targetKey = roster && subject ? await jobThreadParticipantsKey(subject, roster.seats) : null
      let seating: BatchQuery[] = []
      let leaving: string[] = []
      let heldIn = elsewhere.find(([, thread]) => thread.subject_id === subject?.id && thread.participants_key === targetKey)?.[0] ?? null
      if (task.status === 'open' && roster && subject && heldIn === null) {
        const kept = elsewhere.find(([threadId]) => subject.unit !== 'location' || holder(threadId) === task.assigned_member_id)
        if (kept) {
          const seated = await jobSeating(db, { organizationId, threadId: kept[0], seatMemberIds: roster.seats, participantsKey: targetKey! })
          threads.set(seated.threadId, { subject_id: subject.id, participants_key: targetKey! })
          heldIn = seated.threadId
          seating = seated.queries
          leaving = seating.length ? (seatUsers.get(heldIn) ?? []).filter(userId => !members.some(member => member.userId === userId && roster.seats.includes(member.id))) : []
        }
      }
      for (const [threadId, thread] of elsewhere) {
        const held = holder(threadId)
        // Between one person leaving and the next being given the job there is nobody to name.
        if (task.status === 'open' && (!roster || threadId === heldIn && held === task.assigned_member_id)) continue
        const last = lastPost(threadId)
        if (!last || !isJobPost(last[0])) continue
        if (task.status !== 'open' && task.status !== 'cancelled' && task.closed_by_user_id !== null) continue
        const end = `${task.status === 'open' ? 'released' : task.status === 'cancelled' ? 'cancelled' : 'closed'}:${task.id}`
        const alreadyTold = postsByThread.get(threadId)?.has(end)
        const [, had] = last
        const endKey = alreadyTold ? `${end}:${had.id}` : end
        const former = members.filter(member => member.id === held && !hostUsers.includes(member.userId)).map(member => member.userId)
        // Whoever has it now, or nobody yet while it is offered to the home's cleaners.
        const taker = task.status !== 'open' || view?.confirmation?.state === 'offered' ? null : firstName(members.find(member => member.id === task.assigned_member_id)!.name)
        // The job is named as the conversation's own post named it: it may have been renamed or moved since.
        const job = had.job && { ...had.job, status: task.status, given_to: taker }
        const body = `${jobHandover({ status: task.status, given_to: taker }, 'en')}: ${had.body.split('\n')[0]}`
        // The notice of a handover and the seats it changes are one write.
        await post(task, job, { id: thread.subject_id, unit: subject?.unit ?? 'slot' }, [], endKey, body, former, threadId,
          threadId === heldIn ? { seating, leavingUserIds: former } : undefined)
        if (threadId === heldIn) seating = []
      }
      if (seating.length) await executeBatch(db, seating, { operation: 'Bring a job conversation up to today’s roster' })
      for (const userId of leaving) await publishDashboardInvalidation(env, { event_id: crypto.randomUUID(), type: 'CONVERSATION_LEAVE', organization_id: organizationId, conversation_id: heldIn!, user_id: userId, occurred_at: stamp })
      if (task.status !== 'open' || !view || !task.assigned_member_id) {
        await executeBatch(db, plannedSendQueries(organizationId, [{ ...task, plan }], stamp), { operation: 'Cancel job reminders' })
        continue
      }
      if (!roster || !subject || !facts) {
        await executeBatch(db, plannedSendQueries(organizationId, [{ ...task, plan: startAlert(task) }], stamp), { operation: 'Store task start alert' })
        continue
      }
      const last = heldIn ? lastPost(heldIn) : undefined
      const baseKey = jobKey(task)
      // A newer release ends an assignment. A later reactivation is a new post
      // keyed by that message, so retries still announce it once.
      const postedForAssignment = last && (last[0] === baseKey || last[0].startsWith(`${baseKey}:after:`))
      let replay: { threadId: string; messageId: string; body: string } | undefined
      if (!postedForAssignment) {
        const { line, body } = jobCard(task, facts, view, presented!.quote, roster.acceptance)
        const result = await post(task, facts, subject, roster.seats, jobKey(task, last?.[1].id), body, roster.cleaners, heldIn ?? undefined, {
          photoAssetIds: JSON.parse(task.report_photo_ids) as string[], memberId: task.assigned_member_id, line,
        })
        threads.set(result.threadId, { subject_id: subject.id, participants_key: targetKey! })
        heldIn = result.threadId
        if (result.alertFailure) alertFailures.push(result.alertFailure.error)
        if (!result.created) replay = { threadId: result.threadId, messageId: result.messageId, body }
      } else {
        const assignment = postedById.get(last[1].id)
        if (assignment?.member_id === task.assigned_member_id && (assignment.pending_non_email || (!quiet && assignment.pending_email_id))) {
          replay = { threadId: assignment.thread_id, messageId: assignment.message_id, body: assignment.body }
        }
      }
      if (replay && !alertLater) {
        await resumeTeamAssignmentNotification(env, db, {
          organizationId, threadId: replay.threadId, messageId: replay.messageId, category: 'tasks',
          senderName: organization.name, messagePreview: replay.body, recipientUserIds: roster.cleaners.filter(userId => userId !== actorUserId),
        }, quiet).catch((error: unknown) => { alertFailures.push(error) })
      }
      for (const reminder of reminders(task)) {
        if (now >= reminder.until) continue
        const when = view.when ? `, ${view.when}` : ''
        // A clean is "Today: clean Ocean Avenue Studio after the 11:00 AM checkout."
        const job = task.kind === 'turnover' && task.starts_at
          ? `clean ${view.sheet.title} after the ${formatTimestampWithZone(task.starts_at, 'en', task.timezone, { hour: 'numeric', minute: '2-digit' })} checkout`
          : jobPhrase(view, about, when)
        const body = reminder.kind === 'evening' ? `Tomorrow: ${job}.`
          : reminder.kind === 'morning' ? `Today: ${job}.`
            : warningBody(task, view.sheet.title)
        plan.push({ id: reminder.key, due_at: reminder.at.toISOString(), body, conversation_id: heldIn! })
      }
      await executeBatch(db, plannedSendQueries(organizationId, [{ ...task, plan }], stamp), { operation: 'Store job reminders' })
    } catch (error) {
      failures.push(error)
    }
  }
  const errors = [...failures, ...alertFailures]
  if (!errors.length) return
  const label = failures.length ? `${failures.length} jobs of ${organizationId} could not be posted in their conversations` : `Assignment alerts for ${organizationId} failed`
  const error = new AggregateError(errors, `${label}: ${errors.map(error => error instanceof Error ? error.message : String(error)).join('; ')}`)
  if (!failures.length && deferAlertFailure) return deferAlertFailure(error)
  throw error
}

/**
 * The outbox's sender sends a task's due row: a reminder as Blawby's
 * message in the job's conversation (the warning alerts the hosts, the rest
 * the person doing the job), or the start alert of a task that has no
 * conversation. A task no longer open sends nothing.
 */
export async function sendTaskSend(env: CloudflareEnv, db: DbClient, row: { id: string; organization_id: string; task_id: string }, now: string): Promise<'sent' | 'not_due'> {
  // The organization's outbox alarm is the only sender. The post and alert each have a stable delivery key.
  const send = await queryFirst<ReminderTask & { home: string | null; body: string; conversation_id: string | null; status: TaskRow['status'] | null; assigned_member_id: string | null }>(db,
    `SELECT m.body, m.conversation_id, (SELECT COALESCE(home.internal_name, p.name) FROM products p LEFT JOIN product_stay_configs home ON home.organization_id = p.organization_id AND home.product_id = p.id
        WHERE p.organization_id = t.organization_id AND p.id = t.product_id) AS home, t.id, t.status, t.assigned_member_id, t.starts_at, t.due_at, t.timezone,
      t.kind, t.subject_type, t.subject_id, t.dedupe_key, t.location_id
      FROM scheduled_guest_messages m LEFT JOIN tasks t ON t.organization_id = m.organization_id AND t.id = m.task_id
      WHERE m.id = ? AND m.organization_id = ? AND m.status = 'pending' AND m.due_at <= ?`, [row.id, row.organization_id, now])
  if (!send) return 'not_due'
  if (send.status === null) throw new Error(`Scheduled task send ${row.id} has no task`)
  const finish = (status: 'sent' | 'cancelled', messageId: string | null, code: 'job_changed' | 'job_reminder_passed' | null = null) => execute(db,
    "UPDATE scheduled_guest_messages SET status = ?, error_code = ?, reason = NULL, message_id = ?, sent_at = ?, started_at = ?, updated_at = ? WHERE id = ? AND status = 'pending' AND due_at <= ?",
    [status, code, messageId, status === 'sent' ? now : null, now, now, row.id, now])
  if (send.status !== 'open') { await finish('cancelled', null, 'job_changed'); return 'not_due' }
  const reminder = send.conversation_id === null ? startReminder(send) : reminders(send).find(item => item.key === row.id)
  if (!reminder || reminder.key !== row.id || now < reminder.at.toISOString()) {
    await finish('cancelled', null, 'job_changed')
    return 'not_due'
  }
  if (now >= reminder.until.toISOString()) {
    await finish('cancelled', null, 'job_reminder_passed')
    return 'not_due'
  }
  const [organization, members] = await Promise.all([
    queryFirst<{ name: string }>(db, 'SELECT name FROM organization WHERE id = ?', [row.organization_id]),
    queryAll<Omit<Member, 'name'>>(db, 'SELECT id, userId, role FROM member WHERE organizationId = ?', [row.organization_id]),
  ])
  if (!organization) throw new Error(`Organization ${row.organization_id} is missing`)
  const doing = members.filter(member => member.id === send.assigned_member_id).map(member => member.userId)
  if (send.conversation_id === null) {
    await notifyTaskStarting(env, db, { organizationId: row.organization_id, taskId: row.task_id, day: localDateAt(reminder.at, send.timezone), recipientUserIds: doing })
    await finish('sent', null)
    return 'sent'
  }
  const hosts = members.filter(member => isOrganizationWideRole(member.role)).map(member => member.userId)
  // A job's conversation is its booking's, or a repair's place's.
  const conversation = await queryFirst<JobSubject>(db,
    `SELECT COALESCE(c.booking_id, c.location_id) AS id, CASE WHEN c.booking_id IS NULL THEN 'location' WHEN b.product_session_id IS NULL THEN 'nights' ELSE 'slot' END AS unit
      FROM conversations c LEFT JOIN bookings b ON b.organization_id = c.organization_id AND b.id = c.booking_id
      WHERE c.organization_id = ? AND c.id = ? AND (c.booking_id IS NULL) = (b.id IS NULL) AND COALESCE(c.booking_id, c.location_id) IS NOT NULL`, [row.organization_id, send.conversation_id])
  if (!conversation) throw new Error(`Job conversation ${send.conversation_id} of send ${row.id} is missing`)
  // The newest card above it: under its own job's card a reminder says only when; under another's it names its job.
  const card = reminder.kind === 'warning' ? null : await queryFirst<{ key: string }>(db, `SELECT json_extract(payload_json, '$.key') AS key FROM messages
    WHERE conversation_id = ? AND author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL}) AND substr(json_extract(payload_json, '$.key'), 1, 4) = 'job:' ORDER BY sequence DESC LIMIT 1`, [send.conversation_id])
  if (reminder.kind === 'warning' && send.home === null) throw new Error(`The home of late clean ${row.task_id} could not be read`)
  const posted = await postAutomaticTeamMessage(env, db, { organizationId: row.organization_id, subject: conversation, seatMemberIds: [], body: send.body,
    ...(card?.key.startsWith(`job:${row.task_id}:`) ? { reminder: { day: reminder.kind === 'evening' ? 'tomorrow' as const : 'today' as const, at: send.kind === 'turnover' ? send.starts_at : null, timezone: send.timezone } } : {}),
    ...(reminder.kind === 'warning' ? { line: { said: 'not_ready' as const, home: send.home!, arrives_at: send.due_at!, timezone: send.timezone } } : {}),
    idempotencyKey: row.id, alertUserIds: reminder.kind === 'warning' ? hosts : doing,
    addressedUserIds: reminder.kind === 'warning' ? hosts : doing.filter(userId => !hosts.includes(userId)),
    senderName: organization.name, threadId: send.conversation_id })
  await finish('sent', posted.messageId)
  return 'sent'
}
