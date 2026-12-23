import { HTTPError } from 'nitro'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { closeTask, createTask, getTask, listTaskAssignees, listTasks, parseTaskListQuery, taskViewer, updateTask, TASK_KINDS, type TaskView } from '~/server/domain/tasks'
import { copyHomeChecklist, readHomeChecklist, saveHomeChecklist } from '~/server/domain/home-checklists'
import { readHomeTeam, readHomeTeams, setHomeCleaning } from '~/server/domain/home-cleaning'
import { setListingAccess } from '~/server/domain/conversation-participants'
import { listTurnoverSubmissions, photoImage, readTurnoverSubmission } from '~/server/domain/turnover-submissions'
import { stayAccessFor } from '~/server/domain/stays'
import { renderStructuredResponse } from '~/server/utils/mcp-render'
import { CHECKLIST_LIMITS } from '~/shared/turnover-checklist'
import { listOpportunities } from '~/server/domain/opportunities'
import { organizationTool, type McpToolDefinition } from './shared'
import { NOT_HANDLED, optionalString, requiredString, requiredStringArray, type McpExecutorContext } from './execution'

const text = { type: 'string' }, nullableText = { type: ['string', 'null'] }
const instant = { type: 'string', format: 'date-time', description: 'An instant with Z or a numeric offset.' }
const person = { type: 'object', properties: { type: { type: 'string', enum: ['member'] }, id: text, name: text, initial: text, you: { type: 'boolean' } }, required: ['type', 'id', 'name', 'initial', 'you'] }
const photo = { type: 'object', properties: { id: text, url: text, thumbnail_url: text }, required: ['id', 'url', 'thumbnail_url'] }
const nullablePhoto = { anyOf: [photo, { type: 'null' }] }
const arrival = { anyOf: [{ type: 'object', properties: { guests: { type: 'integer' }, check_in_date: text }, required: ['guests', 'check_in_date'] }, { type: 'null' }], description: 'The confirmed arrival at the home on the scheduled day of this clean, as bookings stand now; null when none is booked.' }
const taskChecklist = { anyOf: [{ type: 'object', properties: {
  arrival, arrival_label: { ...text, description: '"4 guests arriving Fri, Nov 28" or "No same-day arrival".' },
  close_without: { type: 'boolean', description: 'You are an owner or admin and may close the job without the checklist; anyone else is refused CHECKLIST_REQUIRED.' },
  items: { type: 'array', items: { type: 'object', properties: { id: text, title: text, instructions: nullableText, type: { type: 'string', enum: ['confirm', 'count'] },
    required: { type: ['integer', 'null'], description: 'For a count: the number this job requires; a per-guest count uses the baseline when there is no same-day arrival. Null for a confirm.' }, photo_required: { type: 'boolean' }, reference_photo: nullablePhoto },
  required: ['id', 'title', 'instructions', 'type', 'required', 'photo_required', 'reference_photo'] } },
}, required: ['arrival', 'arrival_label', 'close_without', 'items'] }, { type: 'null' }], description: 'An open turnover at a home with a checklist: what Done asks for. Null otherwise.' }
const homeItem = { id: text, title: { ...text, minLength: 1, maxLength: CHECKLIST_LIMITS.title }, instructions: { type: ['string', 'null'], maxLength: CHECKLIST_LIMITS.instructions },
  type: { type: 'string', enum: ['confirm', 'count'], description: 'count: the cleaner enters a number.' },
  minimum: { type: ['integer', 'null'], minimum: 0, maximum: CHECKLIST_LIMITS.count, description: 'count only: the number needed.' },
  per_guest: { type: 'boolean', description: 'minimum is per guest arriving that day.' },
  baseline: { type: ['integer', 'null'], minimum: 0, maximum: CHECKLIST_LIMITS.count, description: 'per_guest: needed when nobody arrives that day.' },
  photo_required: { type: 'boolean' } }
const homeChecklist = { type: 'object', properties: { product_id: text, items: { type: 'array', items: { type: 'object', properties: { ...homeItem, reference_photo: nullablePhoto },
  required: ['id', 'title', 'instructions', 'type', 'minimum', 'per_guest', 'baseline', 'photo_required', 'reference_photo'] } }, revision: text }, required: ['product_id', 'items', 'revision'] }
const submittedItem = { type: 'object', properties: { id: text, title: text, instructions: nullableText, type: { type: 'string', enum: ['confirm', 'count'] }, photo_required: { type: 'boolean' },
  required: { type: ['integer', 'null'] }, counted: { type: ['integer', 'null'] }, confirmed: { type: ['boolean', 'null'] },
  shortage: { type: ['integer', 'null'], description: 'How many short of required, for a count.' }, flagged: { type: 'boolean', description: 'Short on a count, or a confirm answered no.' },
  photo_id: nullableText, photo: nullablePhoto, reference_photo: nullablePhoto },
required: ['id', 'title', 'type', 'required', 'counted', 'confirmed', 'shortage', 'flagged', 'photo', 'reference_photo'] }
const submission = { type: 'object', properties: { task_id: text, message_id: text, conversation_id: text, product_id: text, home: text, submitted_at: text, submitted_by: nullableText,
  without_checklist: { type: 'boolean', description: 'Done was tapped past the checklist: by an owner or admin, or from an app version that cannot show it.' },
  checklist: { anyOf: [{ type: 'object', properties: { task_id: text, arrival, arrival_label: text, summary: text, note: nullableText, items: { type: 'array', items: submittedItem } }, required: ['task_id', 'arrival', 'arrival_label', 'summary', 'note', 'items'] }, { type: 'null' }] } },
required: ['task_id', 'message_id', 'conversation_id', 'product_id', 'home', 'submitted_at', 'submitted_by', 'without_checklist', 'checklist'] }
const task = { type: 'object', properties: {
  id: text, kind: { type: 'string', enum: [...TASK_KINDS] }, status: { type: 'string', enum: ['open', 'done', 'skipped', 'cancelled'] }, version: { type: 'integer' },
  image_url: nullableText,
  status_line: { ...nullableText, description: 'The state beside the place, e.g. "Arriving today", "Waiting for your approval", "Done at 11:48 AM"; the place is in `place`.' }, title: text, place: nullableText, when: nullableText,
  overdue: { ...nullableText, description: 'Open work whose day has passed, e.g. "Overdue since Thu, Dec 17": a clean by its checkout day, other work by its due day; null otherwise.' }, detail: nullableText, error: nullableText,
  person: { anyOf: [person, { type: 'null' }] }, assignee: { anyOf: [person, { type: 'null' }] },
  sheet: { type: 'object', properties: { heading: text, title: text, date: nullableText }, required: ['heading', 'title', 'date'] },
  starts_at: nullableText, due_at: nullableText, timezone: text, notes: nullableText,
  action: { type: ['object', 'null'] }, path: nullableText,
  product_id: nullableText, location_id: nullableText, booking_id: nullableText, product_session_id: text, conversation_id: nullableText,
  can: { type: 'object', properties: { complete: { type: 'boolean' }, skip: { type: 'boolean' }, reopen: { type: 'boolean' }, assign: { type: 'boolean' }, edit: { type: 'boolean' },
    accept: { type: 'boolean', description: 'A clean you can accept, or take while it is offered to the home’s cleaners.' }, decline: { type: 'boolean', description: 'A clean you can hand on with Can’t do it.' } }, required: ['complete', 'skip', 'reopen', 'assign', 'edit'] },
  checklist: taskChecklist,
  outcome: { anyOf: [{ type: 'object', properties: { note: nullableText, photos: { type: 'array', items: photo }, closed_at: text, closed_by: nullableText }, required: ['note', 'photos', 'closed_at', 'closed_by'] }, { type: 'null' }],
    description: 'How a closed task ended: who closed it, when, and the note and photos they left. Null while it is open.' },
  confirmation: { anyOf: [{ type: 'object', properties: { state: { type: 'string', enum: ['confirmed', 'not_confirmed', 'offered'] }, label: { ...text, description: '"Confirmed by Ann", "Assigned to Ann" for the home’s own host, who has nothing to accept, "Not confirmed yet" or "Offered to the home’s cleaners".' },
    declined: { type: 'array', items: { type: 'object', properties: { name: text, reason: nullableText }, required: ['name', 'reason'] }, description: 'Who could not do this clean and why, in order.' } }, required: ['state', 'label', 'declined'] }, { type: 'null' }],
    description: 'An open clean: whether its cleaner has accepted it. Null for any other task.' },
}, required: ['id', 'kind', 'status', 'version', 'image_url', 'status_line', 'title', 'place', 'when', 'detail', 'error', 'person', 'assignee', 'sheet', 'starts_at', 'due_at', 'timezone', 'notes', 'action', 'path', 'product_id', 'location_id', 'booking_id', 'conversation_id', 'can'] }
/** A task as MCP answers it: the fields its schema declares. How the dashboard and the apps draw it is not among them. */
const taskFields = (view: TaskView) => Object.fromEntries(Object.entries(view).filter(([key]) => key in task.properties))
const taskResult = { type: 'object', properties: { task }, required: ['task'] }
const homeTeam = { type: 'object', properties: { product_id: text, host: { type: 'object', properties: { member_id: text, name: text }, required: ['member_id', 'name'] },
  members: { type: 'array', items: { type: 'object', properties: { member_id: text, name: text, role: text, access: text, cleaner: { type: 'boolean' } }, required: ['member_id', 'name', 'role', 'access', 'cleaner'] } },
  cleaner_ids: { type: 'array', items: text, description: 'The home’s cleaners, first first.' }, offer_cleans_to_all: { type: 'boolean' }, offer_cleans_on_decline: { type: 'boolean' } },
required: ['product_id', 'host', 'members', 'cleaner_ids', 'offer_cleans_to_all', 'offer_cleans_on_decline'] }
const opportunity = { type: 'object', properties: { id: text, status_line: text, title: text, detail: text, icon: text, path: text, product_id: nullableText, location_id: nullableText,
  conversation_id: { type: ['string', 'null'], description: 'The guest conversation a welcome is sent in; null for a setup item.' },
  message: { type: ['string', 'null'], description: 'The message it pre-writes from the business’s own records. Review it, then send it with send_message in conversation_id’s conversation; nothing is sent until then.' } },
  required: ['id', 'status_line', 'title', 'detail', 'icon', 'path', 'product_id', 'location_id', 'conversation_id', 'message'] }
const assignee = {
  assigned_member_id: { type: ['string', 'null'], description: 'From list_tasks assignees. null only for a task someone added.' },
}

export const TASK_TOOLS: McpToolDefinition[] = [
  organizationTool({ name: 'list_tasks', domain: 'tasks', minimumRole: 'member', description: 'List tasks: today (due or overdue, and done today) or upcoming. assignees lists who can be given work.',
    inputSchema: { range: { type: 'string', enum: ['today', 'upcoming'] }, assignee: { type: 'string', description: 'me, all, or a member id.' }, location_id: { ...text, minLength: 1 }, status: { type: 'string', enum: ['open', 'done', 'skipped', 'cancelled'] }, kind: { type: 'string', enum: [...TASK_KINDS] } },
    outputSchema: { type: 'object', properties: { sections: { type: 'array', items: { type: 'object', properties: { id: text, title: nullableText, subtitle: nullableText, tasks: { type: 'array', items: task } }, required: ['id', 'title', 'subtitle', 'tasks'] } }, assignees: { type: 'array', items: person }, resolved_at: text }, required: ['sections', 'assignees', 'resolved_at'] },
  }),
  organizationTool({ name: 'create_task', domain: 'tasks', minimumRole: 'member', description: 'Create a task, or a maintenance job for a repair at a home (product_id) or location (location_id), which needs assigned_member_id. For a job a guest reported, source_message_id carries their message and photos. The assignee may be notified.',
    inputSchema: { kind: { type: 'string', enum: ['custom', 'maintenance'], description: 'custom (the default) or maintenance.' }, source_message_id: { ...text, minLength: 1, description: 'Maintenance: the guest message that reported it.' }, claim_role: { ...text, description: 'Offers custom work to this role on product_id. Not maintenance.' }, title: { ...text, minLength: 1, maxLength: 200 }, notes: { ...text, maxLength: 5000 }, starts_at: instant, due_at: instant, ...assignee, product_id: { ...text, minLength: 1 }, location_id: { ...text, minLength: 1 }, idempotency_key: { ...text, minLength: 1, maxLength: 200 } }, required: ['title', 'idempotency_key'],
    outputSchema: taskResult,
  }),
  organizationTool({ name: 'update_task', domain: 'tasks', minimumRole: 'member', description: 'Reassign, reschedule or edit an open task, with version from list_tasks. A new assignee is told.',
    inputSchema: { claim: { type: 'boolean', description: 'Takes it yourself; send only task_id and version.' }, task_id: { ...text, minLength: 1 }, version: { type: 'integer', minimum: 1 }, ...assignee, starts_at: { type: ['string', 'null'], format: 'date-time' }, due_at: { type: ['string', 'null'], format: 'date-time' }, notes: { type: ['string', 'null'], maxLength: 5000 }, title: { ...text, minLength: 1, maxLength: 200, description: 'Added tasks and maintenance only.' } }, required: ['task_id', 'version'],
    outputSchema: taskResult,
  }),
  organizationTool({ name: 'complete_task', domain: 'tasks', minimumRole: 'member', description: 'Mark a task done. Report what you found, with photos, in its conversation with send_message.',
    inputSchema: { task_id: { ...text, minLength: 1 } }, required: ['task_id'],
    outputSchema: taskResult,
  }),
  organizationTool({ name: 'skip_task', domain: 'tasks', minimumRole: 'member', description: 'Skip a task. Say why in its conversation with send_message.',
    inputSchema: { task_id: { ...text, minLength: 1 } }, required: ['task_id'],
    outputSchema: taskResult,
  }),
  organizationTool({ name: 'get_home_turnover_checklist', domain: 'tasks', minimumRole: 'member', description: 'Read a home’s turnover checklist, with its revision and reference photos.',
    inputSchema: { product_id: { ...text, minLength: 1 } }, required: ['product_id'],
    outputSchema: { type: 'object', properties: { checklist: homeChecklist }, required: ['checklist'] },
  }),
  organizationTool({ name: 'set_home_turnover_checklist', domain: 'tasks', minimumRole: 'admin', description: 'Replace a home’s turnover checklist, in order; empty removes it. Keep an item’s id to keep the item. Needs the revision from get_home_turnover_checklist. Finished jobs keep the old one.',
    inputSchema: { product_id: { ...text, minLength: 1 }, items: { type: 'array', maxItems: CHECKLIST_LIMITS.items, items: { type: 'object', properties: { ...homeItem, id: { ...text, description: 'Omit for a new item.' }, reference_photo_id: { type: ['string', 'null'] } },
      required: ['title', 'type', 'photo_required'], additionalProperties: false } }, expected_revision: { ...text, minLength: 1 } }, required: ['product_id', 'items', 'expected_revision'],
    outputSchema: { type: 'object', properties: { checklist: homeChecklist }, required: ['checklist'] },
  }),
  organizationTool({ name: 'copy_home_turnover_checklist', domain: 'tasks', minimumRole: 'admin', description: 'Copy one home’s turnover checklist to other homes, replacing theirs.',
    inputSchema: { product_id: { ...text, minLength: 1, description: 'The home to copy from.' }, to_product_ids: { type: 'array', minItems: 1, items: { ...text, minLength: 1 }, description: 'The homes to copy to.' } }, required: ['product_id', 'to_product_ids'],
    outputSchema: { type: 'object', properties: { product_ids: { type: 'array', items: text }, checklist: homeChecklist }, required: ['product_ids', 'checklist'] },
  }),
  organizationTool({ name: 'get_turnover_requirements', domain: 'tasks', minimumRole: 'member', description: 'Read what a cleaner must confirm, count or photograph to finish an open turnover. checklist is null when the home has none.',
    inputSchema: { task_id: { ...text, minLength: 1 } }, required: ['task_id'],
    outputSchema: { type: 'object', properties: { task_id: text, checklist: taskChecklist }, required: ['task_id', 'checklist'] },
  }),
  organizationTool({ name: 'list_turnover_submissions', domain: 'tasks', minimumRole: 'member', description: 'List finished turnover checklists over up to 93 days: what was required, counted and short. Use it to total what to restock.',
    inputSchema: { from: { ...text, pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, to: { ...text, pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, product_ids: { type: 'array', minItems: 1, items: { ...text, minLength: 1 } } }, required: ['from', 'to'],
    outputSchema: { type: 'object', properties: { submissions: { type: 'array', items: submission } }, required: ['submissions'] },
  }),
  organizationTool({ name: 'get_turnover_submission_photos', domain: 'tasks', minimumRole: 'member', description: 'See a finished turnover’s photos next to the reference photos, flagged items first. Compare them yourself.',
    inputSchema: { task_id: { ...text, minLength: 1 }, item_ids: { type: 'array', minItems: 1, items: { ...text, minLength: 1 } } }, required: ['task_id'],
    outputSchema: { type: 'object', properties: { submission, images: { type: 'array', description: 'The images that follow, in order.', items: { type: 'object', properties: { item_id: text, title: text, kind: { type: 'string', enum: ['photo', 'reference'] } }, required: ['item_id', 'title', 'kind'] } } }, required: ['submission', 'images'] },
  }),
  organizationTool({ name: 'get_home_team', domain: 'tasks', minimumRole: 'member', description: 'Read a home’s team: members, roles, access, cleaners in order, and the host. product_ids: up to 50 homes, as teams.',
    inputSchema: { product_id: { ...text, minLength: 1 }, product_ids: { type: 'array', minItems: 1, maxItems: 50, uniqueItems: true, items: { ...text, minLength: 1 }, description: 'Instead of product_id.' } },
    outputSchema: { type: 'object', properties: { team: homeTeam, teams: { type: 'array', items: homeTeam } } },
  }),
  organizationTool({ name: 'set_home_team_member', domain: 'tasks', minimumRole: 'admin', description: 'Add a member to a home’s team with an access level, or remove them (access null). Owners only. A cleaner with tasks access gets the home’s cleans, open ones included. Invite new people with invite_organization_member first.',
    inputSchema: { product_id: { ...text, minLength: 1 }, member_id: { ...text, minLength: 1, description: 'From list_organization_members.' }, access: { type: ['string', 'null'], enum: ['messaging', 'tasks', 'calendar', 'calendar_and_messaging', 'operations', null] } }, required: ['product_id', 'member_id', 'access'],
    outputSchema: { type: 'object', properties: { team: homeTeam }, required: ['team'] },
  }),
  organizationTool({ name: 'set_home_cleaning', domain: 'tasks', minimumRole: 'admin', description: 'Set the order of a home’s cleaners, and whether a declined clean is offered to the others.',
    inputSchema: { product_id: { ...text, minLength: 1 }, cleaner_ids: { type: 'array', items: { ...text, minLength: 1 }, description: 'All of them, first choice first; from get_home_team.' }, offer_cleans_to_all: { type: 'boolean' }, offer_cleans_on_decline: { type: 'boolean' } }, required: ['product_id'],
    outputSchema: { type: 'object', properties: { team: homeTeam }, required: ['team'] },
  }),
  organizationTool({ name: 'list_opportunities', domain: 'tasks', minimumRole: 'admin', description: 'List what Today suggests: unfinished setup, and booked guests nobody has welcomed yet.',
    inputSchema: { location_id: { ...text, minLength: 1 } },
    outputSchema: { type: 'object', properties: { opportunities: { type: 'array', items: opportunity } }, required: ['opportunities'] },
  }),
]

export async function handleTaskTools(ctx: McpExecutorContext): Promise<unknown> {
  const { toolName, args, organization } = ctx
  if (!TASK_TOOLS.some(tool => tool.name === toolName)) return NOT_HANDLED
  const { db, env } = organization
  const principal = memberAccessPrincipal(organization.membership, { env, event: ctx.event })
  switch (toolName) {
    case 'list_tasks': {
      const viewer = await taskViewer(principal)
      const query = parseTaskListQuery(args)
      const [list, assignees] = await Promise.all([listTasks(db, viewer, query), listTaskAssignees(db, viewer)])
      return { ...list, sections: list.sections.map(section => ({ ...section, tasks: section.tasks.map(taskFields) })), assignees }
    }
    case 'create_task': {
      const result = await createTask(db, await taskViewer(principal), args)
      return { task: taskFields(result.task) }
    }
    case 'update_task': {
      const { task_id: _taskId, organization_id: _organizationId, ...patch } = args
      return { task: taskFields(await updateTask(db, await taskViewer(principal), requiredString(args, 'task_id'), patch)) }
    }
    case 'complete_task':
    case 'skip_task':
      return { task: taskFields(await closeTask(db, await taskViewer(principal), requiredString(args, 'task_id'), { status: toolName === 'complete_task' ? 'done' : 'skipped', env })) }
    case 'get_home_turnover_checklist':
      return { checklist: await readHomeChecklist(db, env, await stayAccessFor(principal), requiredString(args, 'product_id')) }
    case 'set_home_turnover_checklist':
      return { checklist: await saveHomeChecklist(db, env, await stayAccessFor(principal), requiredString(args, 'product_id'), { items: args.items, expected_revision: args.expected_revision }) }
    case 'copy_home_turnover_checklist':
      return await copyHomeChecklist(db, env, await stayAccessFor(principal), requiredString(args, 'product_id'), { product_ids: args.to_product_ids })
    case 'get_home_team': {
      if ((args.product_id === undefined) === (args.product_ids === undefined)) throw new HTTPError({ statusCode: 400, message: 'Send product_id or product_ids, not both', data: { code: 'INVALID_REQUEST', field: 'product_ids' } })
      const access = await stayAccessFor(principal)
      return args.product_ids === undefined
        ? { team: await readHomeTeam(db, access, requiredString(args, 'product_id')) }
        : { teams: await readHomeTeams(db, access, requiredStringArray(args.product_ids, 'product_ids')) }
    }
    case 'set_home_team_member': {
      const productId = requiredString(args, 'product_id')
      await setListingAccess(db, env, principal, { listingId: productId, memberId: requiredString(args, 'member_id'), access: args.access as never })
      return { team: await readHomeTeam(db, await stayAccessFor(principal), productId) }
    }
    case 'set_home_cleaning':
      return { team: await setHomeCleaning(db, env, await stayAccessFor(principal), requiredString(args, 'product_id'), { cleaner_ids: args.cleaner_ids, offer_cleans_to_all: args.offer_cleans_to_all, offer_cleans_on_decline: args.offer_cleans_on_decline }) }
    case 'get_turnover_requirements': {
      const view = await getTask(db, await taskViewer(principal), requiredString(args, 'task_id'))
      return { task_id: view.id, checklist: view.checklist }
    }
    case 'list_turnover_submissions':
      return await listTurnoverSubmissions(db, await taskViewer(principal), { from: args.from, to: args.to, product_ids: args.product_ids })
    case 'get_turnover_submission_photos': {
      const submission = await readTurnoverSubmission(db, await taskViewer(principal), requiredString(args, 'task_id'))
      const wanted = Array.isArray(args.item_ids) ? new Set(args.item_ids as string[]) : null
      const shown = (submission.checklist?.items ?? []).filter(item => !wanted || wanted.has(item.id)).flatMap(item => [
        ...(item.photo ? [{ item_id: item.id, title: item.title, kind: 'photo' as const, photo: item.photo }] : []),
        ...(item.reference_photo ? [{ item_id: item.id, title: item.title, kind: 'reference' as const, photo: item.reference_photo }] : []),
      ])
      const images = await Promise.all(shown.map(entry => photoImage(entry.photo)))
      const structured = { submission, images: shown.map(({ photo: _photo, ...entry }) => entry) }
      const caption = shown.map((entry, index) => `Image ${index + 1}: ${entry.title}, ${entry.kind === 'photo' ? 'the cleaner’s photo' : 'the reference photo'}`).join('\n')
      return renderStructuredResponse(structured, `${JSON.stringify(structured)}\n\n${caption || 'This submission has no photos.'}`, undefined, false, images)
    }
    case 'list_opportunities': return await listOpportunities(db, principal, { locationId: optionalString(args, 'location_id') ?? undefined })
    default: return NOT_HANDLED
  }
}
