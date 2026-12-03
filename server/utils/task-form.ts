import type { H3Event } from 'nitro'
import { staffAccessWritesEnabled, staffListingsQuery } from '~/server/domain/listing-access'
import { JOB_NOTES_MAX, TASK_NOTES_MAX, maintenanceAssignees, maintenancePlacesQuery, taskAssignees, taskAssigneesQuery, taskClaimRoleChoices, type MaintenancePlace } from '~/server/domain/tasks'
import { platformText } from '~/shared/platform-locales'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { applicationLocale } from './localization'
import { readDashboardMemberResources } from './dashboard-context'
import { assertRoleAllows, BATCH_VIEWER, roleAllows } from './member-access'
import { taskCollectionPath, taskFormReturnPath, taskFormSchema, type TaskForm, type TaskFormField } from '~/shared/task-form'

interface ClaimListing { listing_id: string; label: string }
export async function readTaskForm(event: H3Event, organizationId: string, range: 'today' | 'upcoming'): Promise<TaskForm> {
  const locale = applicationLocale(event)
  const text = (key: string, values: Record<string, string | number> = {}) => platformText(locale, `cms.${key}`, values)
  const create = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ task: ['create'] }))
  const organizationScope = { sql: `CASE WHEN ${create} THEN ${BATCH_VIEWER.organization} END` }
  const { rows: [members, places, listings], organization, userId, env } = await readDashboardMemberResources(event, organizationId, [
    taskAssigneesQuery(organizationScope),
    maintenancePlacesQuery(organizationScope),
    staffListingsQuery(organizationScope.sql, '(SELECT vertical FROM viewer)'),
  ])
  await assertRoleAllows({ ...organization, permissions: { task: ['create'] } })
  const canAssign = await roleAllows({ ...organization, permissions: { task: ['assign'] } })
  const people = canAssign ? taskAssignees(members!.results, userId, locale) : []
  const maintenancePeople = maintenanceAssignees(members!.results, userId, locale)
  const availablePlaces = places!.results as MaintenancePlace[]
  const claimListings = listings!.results as ClaimListing[]
  const claimRoles = canAssign && staffAccessWritesEnabled(env) && claimListings.length ? taskClaimRoleChoices(organization.vertical, locale) : []
  const roleValues = claimRoles.map(role => `role:${role.value}`)
  const standard = [{ field: 'repair', values: ['false'] }]
  const repair = [{ field: 'repair', values: ['true'] }]
  const placeKey = (place: MaintenancePlace) => `${place.product_id ?? ''}|${place.location_id}`
  const fields: TaskFormField[] = [
    { key: 'title', kind: 'text', label: text('what_needs_doing'), placeholder: text('describe_the_task'), value: '', optional: false, max_length: 200,
      trim: true, submit: { key: 'title', format: 'text' } },
    { key: 'repair', kind: 'toggle', label: text('this_task_is_a_repair'), value: 'false', optional: true,
      choices: [{ value: 'false', label: text('no'), body: { kind: 'custom' } }, { value: 'true', label: text('yes'), body: { kind: 'maintenance' } }] },
    { key: 'place', kind: 'select', label: text('where'), value: '', optional: false, visible_when: repair,
      placeholder: text('choose_a_listing_or_location'),
      choices: availablePlaces.map(place => ({ value: placeKey(place), label: place.label, body: { product_id: place.product_id, location_id: place.location_id } })) },
    ...[ { conditions: standard, max_length: TASK_NOTES_MAX }, { conditions: repair, max_length: JOB_NOTES_MAX } ].map(
      ({ conditions, max_length }): TaskFormField => ({
        key: 'notes', kind: 'textarea', label: text('instructions'), value: '', optional: true, trim: true, empty_as_null: true,
        visible_when: conditions, max_length, submit: { key: 'notes', format: 'text' },
      }),
    ),
    { key: 'due_at', kind: 'date', label: text('due'), value: '', optional: true, empty_as_null: true,
      submit: { key: 'due_at', format: 'local_end_of_day' } },
    {
      key: 'assignment', kind: 'select' as const, label: text('assigned'), value: people.find(person => person.you) ? `member:${people.find(person => person.you)!.id}` : 'none', optional: true,
      choices: [
        { label: text('unassigned'), value: 'none', body: { assigned_member_id: null } },
        ...claimRoles.map(role => ({ label: text('any_value_1_claimable', { value_1: role.label }), value: `role:${role.value}`,
          body: { claim_role: role.value, assigned_member_id: null, ...(claimListings.length === 1 ? { product_id: claimListings[0]!.listing_id } : {}) } })),
        ...people.map(person => ({ label: person.name, value: `member:${person.id}`, body: { assigned_member_id: person.id } })),
      ], visible_when: standard,
    },
    { key: 'assigned_member_id', kind: 'select', label: text('assigned'), value: maintenancePeople.find(person => person.you)?.id ?? '', optional: false,
      visible_when: repair, choices: maintenancePeople.map(person => ({ value: person.id, label: person.name, body: { assigned_member_id: person.id } })) },
    ...(roleValues.length && claimListings.length > 1 ? [{ key: 'product_id', kind: 'select' as const, label: text('listing'), value: claimListings[0]!.listing_id, optional: false,
      visible_when: [...standard, { field: 'assignment', values: roleValues }],
      choices: claimListings.map(listing => ({ value: listing.listing_id, label: listing.label, body: { product_id: listing.listing_id } })),
    }] : []),
  ]
  const path = taskCollectionPath(organization.id)
  return taskFormSchema.parse({
    title: text('add_a_task'), fields, presentation: dashboardPresentation,
    rows: [], save_label: text('add'), cancel_label: text('cancel'),
    form: {
      path, method: 'POST', return_to: taskFormReturnPath(organization.slug, range),
      record_key: 'task', readback_path_template: path + '/{record_id}', body: {},
      idempotency_key: 'idempotency_key', error: text('the_task_could_not_be_added'),
    },
  })
}
