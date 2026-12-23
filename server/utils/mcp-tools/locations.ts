import type { McpToolDefinition } from './shared'
import { calendarDateSchema, addLocalDays, assertCalendarDate, localNow, timezoneSchema } from '~/utils/timezone'
import { locationListItemObject, locationMutationSummaryObject, locationObject, openingHoursInputSchema, pageInfoObject, paginationInputSchema, postalAddressSchema, organizationTool, specialHoursInputSchema, workspaceContextObject, PHONE_FORMAT } from './shared'
import { HTTPError } from 'nitro'
import { STAY_MAP_SHARING_MODES } from '~/shared/stay-listing'
import { STAY_CHANNELS } from '~/shared/bookings'
import type { McpExecutorContext } from './execution'
import { createLocation, getLocation, updateLocation, type CreateLocationInput, type LocationRecord } from '~/server/utils/location-management'
import { AGENDA_KINDS, listAgenda, type AgendaKind } from '~/server/utils/dashboard-agenda'
import { closeDates, locationDayClosure, openDates } from '~/shared/reservation-hours'
import { renderStructuredResponse } from '~/server/utils/mcp-render'
import { paginateMcpCollection } from '~/server/utils/mcp-pagination'
import { NOT_HANDLED, assertDomainSuccess, mutationContextPayload, omit, optionalString, requiredString, workspaceLocationsPayload } from './execution'

const text = { type: 'string' }
const nullableText = { type: ['string', 'null'] }
const agendaItem = { type: 'object', properties: {
  id: text, kind: { type: 'string', enum: [...AGENDA_KINDS] }, conversation_id: nullableText,
  booking_id: { ...nullableText, description: 'The booking to read with get_product_booking. A stay may have a row for its arrival and for its departure.' },
  product_id: nullableText,
  stay_channel: { type: ['string', 'null'], enum: [...STAY_CHANNELS, null] },
  stay_moment: { type: ['string', 'null'], enum: ['arrival', 'departure', 'turnover', 'current', null] },
  assigned_member_id: nullableText, assigned_member_name: nullableText,
  starts_at: text, ends_at: nullableText, day_key: text, timezone: text, show_time_zone: { type: 'boolean' },
  title: text, subtitle: nullableText, status: text, organization_id: text,
  location_id: nullableText, location_title: nullableText, guest_image_url: nullableText,
  resource_image_url: nullableText, name: nullableText, party_size: { type: ['integer', 'null'] }, to: nullableText,
}, required: ['id', 'kind', 'conversation_id', 'booking_id', 'product_id', 'stay_channel', 'stay_moment', 'starts_at', 'ends_at', 'day_key', 'timezone', 'title', 'status', 'organization_id', 'location_id', 'party_size'] }
const locationMutation = { ...locationMutationSummaryObject, properties: { ...locationMutationSummaryObject.properties, saved_fields: { ...locationObject, required: [], description: 'Persisted values of the fields named in changed_fields.' } }, required: [...locationMutationSummaryObject.required, 'saved_fields'] }
const calendarMutation = { ...locationMutation, properties: { ...locationMutation.properties, affected_commitments: { type: 'array', items: agendaItem } }, required: [...locationMutation.required, 'affected_commitments'] }

export const LOCATIONS_TOOLS: McpToolDefinition[] = [
  organizationTool({
      name: 'create_location',
      description: 'Add a business branch or office. Homes are created with create_product instead. Set its hours with update_location.',
      domain: 'locations',
      minimumRole: 'admin',
      inputSchema: {
        title: { type: 'string', minLength: 1, maxLength: 200, pattern: '^[\\s\\S]*\\S[\\s\\S]*$' },
        idempotency_key: { type: 'string', minLength: 1, maxLength: 200, pattern: '^[\\s\\S]*\\S[\\s\\S]*$', description: 'One per new location; reuse only to retry.' },
        address: postalAddressSchema,
        phone: { type: 'string', description: PHONE_FORMAT },
        email: { type: 'string', format: 'email' },
        website_url: { type: 'string', format: 'uri' },
        description: { type: 'string' },
        timezone: timezoneSchema,
      },
      required: ['title', 'idempotency_key', 'timezone'],
      outputSchema: {
        type: 'object',
        properties: {
          organization_id: text,
          location: {
            type: 'object',
            properties: {
              id: locationObject.properties.id,
              title: locationObject.properties.title,
              status: { ...locationObject.properties.status, description: 'Current operational status. New locations are active; a retry returns the saved location’s current status.' },
            },
            required: ['id', 'title', 'status'],
            additionalProperties: false,
          },
        },
        required: ['organization_id', 'location'],
        additionalProperties: false,
      },
    }),
  organizationTool({
      name: 'list_locations',
      description: 'List the site’s locations and their IDs.',
      domain: 'locations',
      minimumRole: 'admin',
      inputSchema: { ...paginationInputSchema },
      outputSchema: {
        type: 'object',
        properties: {
          locations: { type: 'array', items: locationListItemObject },
          page_info: pageInfoObject,
        },
        required: ['locations', 'page_info'],
      },
    }),
  organizationTool({
      name: 'get_location',
      description: 'Read a location: contact details, opening hours, timezone and media.',
      domain: 'locations',
      minimumRole: 'admin',
      inputSchema: { location_id: { type: 'string', description: 'From list_locations.' } },
      required: ['location_id'],
      outputSchema: {
        type: 'object',
        properties: { location: locationObject, current_local_date: { type: 'string', format: 'date', description: 'Current date in the location timezone.' } },
        required: ['location', 'current_local_date'],
      },
    }),
  organizationTool({
      name: 'update_location',
      description: 'Change a location’s name, descriptions, opening hours, special hours, contact details or map. Table seatings follow the hours: unbooked ones in closed time are cancelled. For its hero photo use set_media.',
      domain: 'locations',
      minimumRole: 'admin',
      inputSchema: {
        location_id: { type: 'string', description: 'From list_locations.' },
        title: { type: 'string', minLength: 1, maxLength: 200, pattern: '^[\\s\\S]*\\S[\\s\\S]*$', description: 'Its address stays the same.' },
        slug: { type: 'string', minLength: 1, maxLength: 100, description: 'Old addresses redirect.' },
        description: { type: ['string', 'null'], description: 'null clears it.' },
        short_description: { type: ['string', 'null'], description: 'One line; null clears it.' },
        status: { type: 'string', enum: ['active', 'inactive'], description: 'inactive hides it. Raising the number of live homes needs the dashboard.' },
        stay_map_sharing: { type: 'string', enum: [...STAY_MAP_SHARING_MODES], description: 'Map for its homes: general area or specific pin. The street address stays private until a confirmed booking.' },
        address: postalAddressSchema,
        latitude: { ...locationObject.properties.latitude, description: 'Set with longitude; both null clear.' },
        longitude: { ...locationObject.properties.longitude, description: 'Set with latitude; both null clear.' },
        phone: { type: 'string', description: `Public. ${PHONE_FORMAT}` },
        email: { type: ['string', 'null'], description: 'Public; null clears it.' },
        timezone: { type: 'string', description: 'IANA, e.g. Asia/Bangkok; sets hours and booking times.' },
        opening_hours: openingHoursInputSchema,
        special_hours: specialHoursInputSchema,
      },
      required: ['location_id'],
      outputSchema: locationMutation,
    }),
  organizationTool({
      name: 'get_calendar',
      description: 'Read bookings, stays arriving and leaving, published posts and closed dates between two local dates, both included.',
      domain: 'locations',
      minimumRole: 'admin',
      inputSchema: {
        location_id: { type: ['string', 'null'], description: 'null: the whole business.' },
        assigned_member_id: { type: 'string' },
        from: { ...calendarDateSchema, description: 'First day, YYYY-MM-DD.' },
        to: { ...calendarDateSchema, description: 'Last day, YYYY-MM-DD, inclusive.' },
        kinds: { type: 'array', items: { type: 'string', enum: [...AGENDA_KINDS] }, description: 'Defaults to all. A stay shows on arrival and departure days.' },
      },
      required: ['from', 'to'],
      outputSchema: {
        type: 'object',
        properties: {
          items: { type: 'array', items: agendaItem },
          available_kinds: { type: 'array', items: { type: 'string' } },
          unavailable_dates: { type: 'array', items: { type: 'object', properties: { date: text, location_id: text, reason: { type: 'string', enum: ['inactive', 'closure', 'dated_hours', 'regular_hours'] }, note: nullableText }, required: ['date', 'location_id', 'reason'] } },
          context: workspaceContextObject,
        },
        required: ['items', 'available_kinds', 'unavailable_dates'],
      },
    }),
  organizationTool({
      name: 'block_dates',
      description: 'Close a location on a range of whole days, both ends included, and cancel its unbooked table seatings then. Existing bookings are not cancelled or messaged.',
      domain: 'locations',
      minimumRole: 'admin',
      inputSchema: {
        location_id: { type: 'string', description: 'From list_locations.' },
        from: { ...calendarDateSchema, description: 'First closed day, YYYY-MM-DD.' },
        to: { ...calendarDateSchema, description: 'Last closed day, inclusive.' },
        note: { type: ['string', 'null'], description: 'Why, for the team; guests never see it.' },
      },
      required: ['location_id', 'from', 'to'],
      outputSchema: calendarMutation,
    }),
  organizationTool({
      name: 'open_dates',
      description: 'Reopen a location’s closed dates in a range, both ends included. Weekly closing days stay closed; change those with update_location.',
      domain: 'locations',
      minimumRole: 'admin',
      inputSchema: {
        location_id: { type: 'string', description: 'From list_locations.' },
        from: { ...calendarDateSchema, description: 'First reopened day, YYYY-MM-DD.' },
        to: { ...calendarDateSchema, description: 'Last reopened day, inclusive.' },
      },
      required: ['location_id', 'from', 'to'],
      outputSchema: calendarMutation,
    }),
]

type LoadedLocation = NonNullable<Awaited<ReturnType<typeof getLocation>>>

async function requireLocation(organization: McpExecutorContext['organization'], locationIdOrSlug: string): Promise<LoadedLocation> {
  const location = await getLocation(organization.db, organization.organizationId, locationIdOrSlug);
  if (!location) throw new HTTPError({ statusCode: 404, statusMessage: `Location "${locationIdOrSlug}" was not found.` });
  return location;
}

export async function handleLocationsTools(ctx: McpExecutorContext): Promise<unknown> {
  const { toolName, args, organization } = ctx
  switch (toolName) {
    case "create_location": {
      const result = await createLocation(
        organization.env,
        organization.db,
        organization.organizationId,
        omit(args, ['idempotency_key']) as unknown as CreateLocationInput,
        organization.userId,
        { idempotencyKey: requiredString(args, 'idempotency_key') },
      );
      assertDomainSuccess(result);
      const location = (result.data as { location: LocationRecord }).location;
      return {
        organization_id: organization.organizationId,
        location: {
          id: location.id,
          title: location.title,
          status: location.status,
        },
      };
    }
    case "list_locations": {
      const workspace = await resolveMcpWorkspace(
        organization.db,
        organization.env,
        organization.userId,
        { organizationId: organization.organizationId },
      );
      const page = paginateMcpCollection(workspaceLocationsPayload(workspace), args, { resource: `locations:${organization.organizationId}` });
      return {
        context: workspaceContextPayload(workspace.organization, workspace.location),
        locations: page.items,
        page_info: page.page_info,
      };
    }
    case "get_location":
      {
        const locationId = requiredString(args, "location_id");
        const location = await requireLocation(organization, locationId);
        return {
          location,
          current_local_date: localNow(location.timezone).date,
          context: await mutationContextPayload(organization, { locationId }),
        };
      }
    case "update_location": {
      const locationId = requiredString(args, "location_id");
      const updateFields = omit(args, ["location_id"]) as Record<string, unknown>;
      const result = await updateLocation(
        organization.db,
        organization.organizationId,
        locationId,
        updateFields as never,
        organization.userId,
        organization.env,
        undefined,
        { allowHomeActivation: false },
      );
      assertDomainSuccess(result);
      const updatedLocation = await requireLocation(organization, locationId);
      const updateContext = await mutationContextPayload(organization, { locationId });
      return renderStructuredResponse(
        {
          ok: true,
          entity: "location",
          id: updatedLocation.id,
          slug: updatedLocation.slug,
          changed_fields: Object.keys(omit(args, ["location_id"])),
          saved_fields: Object.fromEntries(Object.keys(updateFields).map(key => [key, updatedLocation[key as keyof LoadedLocation]])),
          updated_at: updatedLocation.updated_at,
          context: updateContext,
        },
        `Updated "${updatedLocation.title}".`,
      );
    }
    // The calendar's read, as the dashboard draws it: the agenda for the days,
    // and which days the location cannot take, from the same hours helpers.
    case "get_calendar": {
      const locationId = optionalString(args, "location_id");
      const location = locationId ? await requireLocation(organization, locationId) : null;
      const from = requiredString(args, "from");
      const to = requiredString(args, "to");
      assertCalendarDate(from);
      assertCalendarDate(to);
      if (to < from) throw new Error("to must not be before from");
      const days: string[] = [];
      for (let day = from; day <= to; day = addLocalDays(day, 1)) {
        days.push(day);
      }
      const requested = Array.isArray(args.kinds)
        ? args.kinds.filter((kind): kind is AgendaKind => AGENDA_KINDS.includes(kind as AgendaKind))
        : undefined;
      const agenda = await listAgenda(organization.db, { organizationId: organization.organizationId }, {
        from, to, locationId: location?.id, assignedMemberId: optionalString(args, "assigned_member_id") ?? undefined, kinds: requested, organizationSlug: organization.organizationSlug,
        principal: { env: organization.env, membership: organization.membership },
      });
      const locations = location ? [location] : await Promise.all(agenda.locations.map(row => requireLocation(organization, row.id)))
      const unavailable = locations.flatMap(location => days.flatMap((date) => {
        const closure = locationDayClosure(location, location.opening_hours, location.special_hours, date)
        if (!closure) return []
        const identity = { date, location_id: location.id, reason: closure.reason }
        return [closure.reason === 'closure' || closure.reason === 'dated_hours' ? { ...identity, note: closure.note } : identity]
      }))
      return {
        items: agenda.items,
        available_kinds: agenda.available_kinds,
        unavailable_dates: unavailable,
        context: await mutationContextPayload(organization, location ? { locationId: location.id } : undefined),
      };
    }
    // Block and Open are the calendar's two writes, through the one helpers
    // the calendar uses, onto the one field the hours leaf edits.
    case "block_dates":
    case "open_dates": {
      const locationIdOrSlug = requiredString(args, "location_id");
      const from = requiredString(args, "from");
      const to = requiredString(args, "to");
      const note = toolName === "block_dates" ? optionalString(args, "note") ?? null : null;
      // The write names the row it read. If the location moved in between,
      // the row is read again and the range applied to what is there now —
      // once; a second refusal is reported.
      let result: Awaited<ReturnType<typeof updateLocation>> | null = null;
      let location = await requireLocation(organization, locationIdOrSlug);
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const special = toolName === "block_dates"
          ? closeDates(location.special_hours, from, to)
          : openDates(location.special_hours, from, to);
        const withNote = note && special ? special.map((entry, index) => index === special.length - 1 && entry.kind === "closure" ? { ...entry, note } : entry) : special;
        result = await updateLocation(
          organization.db,
          organization.organizationId,
          location.id,
          { special_hours: withNote, updated_at: location.updated_at } as never,
          organization.userId,
          organization.env,
        );
        if (result.status !== 409) break;
        location = await requireLocation(organization, location.id);
      }
      assertDomainSuccess(result!);
      const updated = await requireLocation(organization, location.id);
      const context = await mutationContextPayload(organization, { locationId: location.id });
      const span = from === to ? from : `${from} to ${to}`;
      return renderStructuredResponse(
        {
          ok: true,
          entity: "location",
          id: updated.id,
          slug: updated.slug,
          changed_fields: ["special_hours"],
          saved_fields: { special_hours: updated.special_hours },
          updated_at: updated.updated_at,
          affected_commitments: toolName === 'block_dates' ? (await listAgenda(organization.db, { organizationId: organization.organizationId }, { from, to, locationId: location.id, kinds: ['booking'], organizationSlug: organization.organizationSlug, principal: { env: organization.env, membership: organization.membership } })).items.filter(item => item.status === 'pending' || item.status === 'confirmed') : [],
          context,
        },
        toolName === "block_dates" ? `Blocked ${span} at "${updated.title}".` : `Opened ${span} at "${updated.title}".`,
      );
    }
    default:
      return NOT_HANDLED
  }
}
