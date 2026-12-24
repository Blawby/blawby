import { HTTPError, type H3Event } from 'nitro'
import { localDateAt } from '~/utils/timezone'
import { conversationMemberSql, conversationProductSql } from '~/server/domain/conversations'
import { messagePhotoRowsSql } from '~/server/domain/guest-threads/attachments'
import { staffAccessWritesEnabled, staffListingsQuery } from '~/server/domain/listing-access'
import { JOB_NOTES_MAX, TASK_NOTES_MAX, maintenanceAssignees, maintenancePlacesQuery, taskAssignees, taskAssigneesQuery, taskClaimRoleChoices, type MaintenancePlace } from '~/server/domain/tasks'
import { platformText } from '~/shared/platform-locales'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { guestConversationPath } from '~/shared/messages-contract'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { applicationLocale } from './localization'
import { readDashboardMemberResources } from './dashboard-context'
import { assertRoleAllows, BATCH_VIEWER, roleAllows } from './member-access'
import { taskCollectionPath, taskFormReference, taskFormReturnPath } from '~/shared/task-form'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'
import { finishCatalogDocument } from './dashboard-catalog'
import type { DashboardLayoutNode } from '~/shared/dashboard-layout'

interface ClaimListing { listing_id: string; label: string }
interface TaskReport {
  conversation_id: string
  guest: string | null
  product_id: string | null
  location_id: string | null
  photos: number
}

/**
 * The request released iOS 1.9.4–1.9.5 send from the Add task form their bundled dashboard draws from this document (`taskFormSchema`, read at
 * `document.endpoint` of Today's Add task dialog). The dashboard reads the rest of the document; this is only theirs.
 */
interface ReleasedTaskRequest {
  path: string; method: 'POST'; return_to: string; record_key: 'task'; readback_path_template: string
  body: Record<string, never>; idempotency_key: 'idempotency_key'; error: string
}

export async function readTaskForm(event: H3Event, organizationId: string, range: 'today' | 'upcoming', sourceMessageId?: string): Promise<CatalogScreenDocument & { form?: ReleasedTaskRequest }> {
  const locale = applicationLocale(event)
  const text = (key: string, values: Record<string, string | number> = {}) => platformText(locale, `cms.${key}`, values)
  const create = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ task: ['create'] }))
  const organizationScope = { sql: `CASE WHEN ${create} THEN ${BATCH_VIEWER.organization} END` }
  const { rows: [members, places, listings, reports], organization, userId, env } = await readDashboardMemberResources(event, organizationId, [
    taskAssigneesQuery(organizationScope),
    maintenancePlacesQuery(organizationScope),
    staffListingsQuery(organizationScope.sql, '(SELECT vertical FROM viewer)'),
    ...(sourceMessageId ? [{
      query: `SELECT c.id AS conversation_id, json_extract(c.payload_json, '$.guest.name') AS guest,
        ${conversationProductSql('c')} AS product_id,
        COALESCE(b.location_id, (SELECT sc.location_id FROM product_stay_configs sc WHERE sc.organization_id = c.organization_id
          AND sc.product_id = ${conversationProductSql('c')}), c.location_id) AS location_id,
        (SELECT count(*) FROM (${messagePhotoRowsSql("mp.organization_id = m.organization_id AND mp.owner_type = 'message' AND mp.owner_id = m.id")})) AS photos
        FROM messages m JOIN conversations c ON c.organization_id = m.organization_id AND c.id = m.conversation_id
        LEFT JOIN bookings b ON b.organization_id = c.organization_id AND b.id = c.booking_id
        WHERE m.organization_id = ${organizationScope.sql} AND m.id = ? AND m.author_kind = 'guest'
          AND c.kind IN ('contact', 'booking') AND ${conversationMemberSql('c', BATCH_VIEWER.user)}`, params: [sourceMessageId],
    }] : []),
  ])
  await assertRoleAllows({ ...organization, permissions: { task: ['create'] } })
  const report = reports?.results[0] as TaskReport | undefined
  if (sourceMessageId && !report) throw new HTTPError({ statusCode: 404, message: 'The guest message could not be found in this workspace' })
  const canAssign = await roleAllows({ ...organization, permissions: { task: ['assign'] } })
  const people = canAssign ? taskAssignees(members!.results, userId, locale) : []
  const maintenancePeople = maintenanceAssignees(members!.results, userId, locale)
  const availablePlaces = places!.results as MaintenancePlace[]
  const claimListings = listings!.results as ClaimListing[]
  const claimRoles = canAssign && staffAccessWritesEnabled(env) && claimListings.length ? taskClaimRoleChoices(organization.vertical, locale) : []
  const roleValues = claimRoles.map(role => `role:${role.value}`)
  const standard = [{ field: 'repair', values: ['false'] }]
  const repair = report ? undefined : [{ field: 'repair', values: ['true'] }]
  const placeKey = (place: MaintenancePlace) => `${place.product_id ?? ''}|${place.location_id}`
  const matchingPlaces = report && (report.product_id || report.location_id)
    ? availablePlaces.filter(place => place.product_id === report.product_id && (!report.location_id || place.location_id === report.location_id)) : []
  const initialPlace = matchingPlaces.length === 1 ? placeKey(matchingPlaces[0]!) : ''
  const notes: CatalogField = { key: 'notes', kind: 'textarea', label: text('instructions'), value: '', optional: true,
    trim: true, empty_as_null: true, max_length: report ? JOB_NOTES_MAX : TASK_NOTES_MAX, submit: { key: 'notes', format: 'text' } }
  const fields: CatalogField[] = [
    { key: 'title', kind: 'text', label: text('what_needs_doing'), placeholder: text('describe_the_task'), value: '', optional: false, max_length: 200,
      trim: true, submit: { key: 'title', format: 'text' } },
    ...(!report ? [{ key: 'repair', kind: 'toggle', label: text('this_task_is_a_repair'), value: 'false', optional: true,
      choices: [{ value: 'false', label: text('no'), body: { kind: 'custom' } }, { value: 'true', label: text('yes'), body: { kind: 'maintenance' } }] } as CatalogField] : []),
    { key: 'place', kind: 'select', label: text('where'), value: initialPlace, optional: false, visible_when: repair,
      placeholder: text('choose_a_listing_or_location'),
      choices: availablePlaces.map(place => ({ value: placeKey(place), label: place.label, body: { product_id: place.product_id, location_id: place.location_id } })) },
    notes,
    // The business's own day, as its calendar counts it. Sent as the date itself; the released app sends only fields that name their key.
    { key: 'due_at', kind: 'date', label: text('due'), value: '', optional: true, empty_as_null: true, today: localDateAt(new Date(), organization.timezone),
      submit: { key: 'due_at', format: 'text' } },
    ...(!report ? [{
      key: 'assignment', kind: 'select' as const, label: text('assigned'), value: people.find(person => person.you) ? `member:${people.find(person => person.you)!.id}` : 'none', optional: true,
      choices: [
        { label: text('unassigned'), value: 'none', body: { assigned_member_id: null } },
        ...claimRoles.map(role => ({ label: text('any_value_1_claimable', { value_1: role.label }), value: `role:${role.value}`,
          body: { claim_role: role.value, assigned_member_id: null, ...(claimListings.length === 1 ? { product_id: claimListings[0]!.listing_id } : {}) } })),
        ...people.map(person => ({ label: person.name, value: `member:${person.id}`, body: { assigned_member_id: person.id } })),
      ], visible_when: standard,
    }] : []),
    { key: 'assigned_member_id', kind: 'select', label: text('assigned'), value: maintenancePeople.find(person => person.you)?.id ?? '', optional: false,
      visible_when: repair, choices: maintenancePeople.map(person => ({ value: person.id, label: person.name, body: { assigned_member_id: person.id } })) },
    ...(roleValues.length && claimListings.length > 1 ? [{ key: 'product_id', kind: 'select' as const, label: text('listing'), value: claimListings[0]!.listing_id, optional: false,
      visible_when: [...standard, { field: 'assignment', values: roleValues }],
      choices: claimListings.map(listing => ({ value: listing.listing_id, label: listing.label, body: { product_id: listing.listing_id } })),
    }] : []),
  ]
  const path = taskCollectionPath(organization.id)
  const returnTo = report ? guestConversationPath(organization.slug, report.conversation_id) : taskFormReturnPath(organization.slug, range)
  const reportSummary = report ? text('value_1_s_message_value_2_with_the_job', {
    value_1: report.guest?.trim() || platformText(locale, organization.vertical === 'service' ? 'cms_metadata.today.the_client' : 'cms_metadata.today.the_guest'),
    value_2: report.photos ? text('and_value_1', {
      value_1: report.photos === 1 ? text('photo_go') : text('value_1_photos_go', { value_1: report.photos }),
    }) : text('goes'),
  }) : null
  return {
    ...finishCatalogDocument(event, {
      title: report ? text('new_maintenance_job') : text('add_a_task'), fields, presentation: dashboardPresentation,
      rows: reportSummary ? [{ id: 'task-create-report', label: reportSummary }] : [],
      save_label: report ? text('create') : text('add'), cancel_label: text('cancel'),
      commit: { kind: 'submit_request', path, method: 'POST', base: report ? { kind: 'maintenance', source_message_id: sourceMessageId! } : {}, idempotency_key: 'idempotency_key', return_to: returnTo },
    }),
    ...(report ? {} : { form: { path, method: 'POST', return_to: returnTo, record_key: 'task', readback_path_template: path + '/{record_id}', body: {},
      idempotency_key: 'idempotency_key', error: text('the_task_could_not_be_added') } }),
  }
}

export function taskReportAction(organizationId: string, slug: string, conversationId: string, messageId: string, locale = 'en'): NonNullable<DashboardLayoutNode['options']>[number] {
  return {
    label: platformText(locale, 'cms.create_maintenance_job'), icon: 'i-lucide-wrench', symbol: 'wrench',
    action: {
      kind: 'route', presentation: 'dialog', to: guestConversationPath(slug, conversationId),
      document: taskFormReference(organizationId, 'today', messageId),
    },
  }
}
