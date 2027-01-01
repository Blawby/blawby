import type { TurnoverProductClock } from '~/server/domain/tasks'
import { changedTaskIds, publishChangedJobs } from '~/server/events'
import { hasCompletedWebsiteSetup } from '~/shared/onboarding-flow'
import { slugifyTitle } from '~/server/utils/post-slugs'
import type { SlugRenamePair } from '~/server/utils/content/redirects'
import { parsePostalAddress, type PostalAddress } from '~/utils/postal-address'
import { coordinatesFailure, parseMapUrl } from '~/utils/location-map'
import { parseStayMapSharing, type StayMapSharing } from '~/shared/stay-listing'
import { parseOpeningHours, parseSpecialHours, type OpeningHours, type SpecialHours } from '~/shared/reservation-hours'
import { creationDedupeKey, creationRequestHash, isUniqueDedupeConflict, organizationEventQuery, readCreationRecord } from "~/server/utils/organization-events";
import { HTTPError } from 'nitro'
import { executeBatch, queryAll, queryFirst, type BatchQuery } from "~/server/db";
import { isValidTimezone, normalizeTimezone } from "~/utils/timezone";
import { toE164 } from "~/utils/phone";
import type { CloudflareEnv } from "~/server/utils/auth";

// Modules only some writes use, loaded by the write that needs one.
const loadMediaPlacement = () => import('~/server/utils/media-placement')
const loadBilling = () => import('~/server/utils/billing')
const loadSocialCard = () => import('~/server/utils/social-card')
const loadPublicResourceCache = () => import('~/server/utils/public-resource-cache')
const loadGuestInboxEvents = () => import('~/server/cloudflare/guest-inbox-events')
const loadOrganizationLocales = () => import('~/server/utils/organization-locales')
const loadRedirects = () => import('~/server/utils/content/redirects')
const loadContentDocuments = () => import('~/server/utils/content/documents')
const loadLocalization = () => import('~/server/utils/localization')

type SetupEnv = CloudflareEnv;

const MAX_SLUG_ATTEMPTS = 10;



export interface CreateLocationInput {
  title: string;
  slug?: string | null;
  phone?: string | null;
  email?: string | null;
  website_url?: string | null;
  maps_url?: string | null;
  google_review_url?: string | null;
  google_place_id?: string | null;
  description?: string | null;
  short_description?: string | null;
  /**
   * Whatever the caller sent. Every surface — dashboard, API, MCP — reaches the
   * table through here, so this is where it is read as a PostalAddress.
   */
  address?: unknown;
  opening_hours?: OpeningHours;
  special_hours?: SpecialHours;
  /** The updated_at the caller read; the write is refused if the row moved since. */
  updated_at?: string;
  price_level?: string | null;
  rating?: number | null;
  review_count?: number | null;
  /** The location's IANA timezone. Required — a missing one is refused, never defaulted: every session here is offered in it. */
  timezone: string | null;
  seo_title?: string | null;
  seo_description?: string | null;
  canonical_url?: string | null;
}

export interface UpdateLocationInput extends Partial<CreateLocationInput> {
  status?: "active" | "inactive";
  /** Public map precision for every home at this location; the street address remains private. */
  stay_map_sharing?: StayMapSharing;
  /** Where the place is on the map, as its owner placed the pin. Both or neither; null clears both. */
  latitude?: number | null;
  longitude?: number | null;
}

export interface LocationRecord {
  id: string;
  slug: string;
  title: string;
  stay_map_sharing: StayMapSharing;
  phone: string | null;
  email: string | null;
  website_url: string | null;
  maps_url: string | null;
  latitude: number | null;
  longitude: number | null;
  google_review_url: string | null;
  google_place_id: string | null;
  rating: number | null;
  review_count: number | null;
  description: string | null;
  short_description: string | null;
  status: string;
  address?: string | null;
  categories?: string | null;
  opening_hours?: string | null;
  special_hours?: string | null;
  price_level?: string | null;
  timezone: string;
  seo_title?: string | null;
  seo_description?: string | null;
  canonical_url?: string | null;
  created_at?: string;
  updated_at?: string;
}

/** `/locations/new` is the create level, so no location's address may be it. */
const RESERVED_LOCATION_SLUG = "new";

function toSlug(value: string) {
  const normalized = slugifyTitle(value);
  if (normalized === RESERVED_LOCATION_SLUG) return `${normalized}-location`;
  if (normalized) return normalized;

  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return `location-${hash.toString(36) || "0"}`;
}

// The slug is the only thing a retry can change, so only a slug conflict is
// retried. Any unique conflict used to count, and the unique dedupe_key on an
// audit row in the same batch would have sent the loop round to try again.
function isSlugConflict(error: unknown) {
  const message = error instanceof Error ? error.message : String(error || "");
  return /UNIQUE constraint failed: .*business_locations\.slug/i.test(message);
}

// A CHECK constraint is the input the caller sent failing the table's own
// rules — a malformed address, say — and is theirs to fix. Anything else the
// batch raises is a server failure and is not reported as a 400.
function isCheckConstraintError(error: unknown) {
  return error instanceof Error && /CHECK constraint failed/i.test(error.message);
}

// The one read of a submitted address. A malformed one is the caller's to fix,
// so it answers 400 on every surface instead of being stored for readers to
// throw on.
function locationValidationFailure(error: unknown, field: string) {
  if (!(error instanceof Error) || !error.message.trim()) {
    throw new HTTPError({ statusCode: 500, statusMessage: 'Location validation did not provide an error message', data: { code: 'INVALID_LOCATION_ERROR', field } });
  }
  return { status: 400 as const, data: { error: error.message, code: 'INVALID_LOCATION_FIELD', field } };
}

/** A location's phone is stored as E.164, or null for none; a number without its calling code is refused. */
function readSubmittedPhone(value: string | null | undefined): { ok: true; phone: string | null } | { ok: false; status: 400; data: { error: string; code: string; field: string } } {
  if (!value?.trim()) return { ok: true, phone: null };
  const phone = toE164(value);
  if (!phone) return { ok: false, status: 400, data: { error: "Enter a valid phone number with its country code, such as +66812345678.", code: "INVALID_LOCATION_FIELD", field: "phone" } };
  return { ok: true, phone };
}

function readSubmittedAddress(value: unknown): { ok: true; address: PostalAddress | null } | { ok: false; status: 400; data: { error: string; code: string; field: string } } {
  try {
    return { ok: true, address: parsePostalAddress(value) };
  } catch (cause) {
    return { ok: false, ...locationValidationFailure(cause, 'address') };
  }
}

export function serializeOpeningHours(value: unknown): string | null {
  const hours = parseOpeningHours(value ?? null)
  return hours === null ? null : JSON.stringify(hours)
}

function serializeSpecialHours(value: unknown): string | null {
  const hours = parseSpecialHours(value ?? null)
  return hours === null ? null : JSON.stringify(hours)
}

/**
 * One location, read the same way by every surface that asks for one.
 *
 * MCP used to keep its own copy of this (`getLocationForMcp`) with its own
 * address parse, which returned a shape its own tool schema rejected.
 */
export async function getLocation(
  db: D1Database,
  organizationId: string,
  locationIdOrSlug: string,
) {
  const row = await loadLocation(db, organizationId, locationIdOrSlug)
  if (!row) return null
  const { getMediaPlacements } = await loadMediaPlacement()
  const placements = await getMediaPlacements(db, { organizationId, ownerType: 'business_location', ownerIds: [row.id] })
  return locationFromRecord(row, placements.get(row.id) ?? [])
}

export function locationFromRecord(row: LocationRecord, placements: import('~/server/utils/media-asset-manager').StoredMediaPlacementItem[]) {
  return {
    ...row,
    address: parsePostalAddress(row.address),
    opening_hours: parseOpeningHours(row.opening_hours ? JSON.parse(String(row.opening_hours)) : null),
    special_hours: parseSpecialHours(row.special_hours ? JSON.parse(String(row.special_hours)) : null),
    categories: row.categories ? JSON.parse(String(row.categories)) : null,
    media: placements.map(item => ({ asset_id: item.asset_id, slot: item.slot, public_url: item.public_url, thumbnail_url: item.thumbnail_url, kind: item.kind, sort_order: item.sort_order })),
  }
}

const LOCATION_COLUMNS = `id, slug, title, phone, email, website_url, maps_url, latitude, longitude, google_review_url, google_place_id,
  rating, review_count, description, short_description, status, address, stay_map_sharing, opening_hours, special_hours, categories, price_level,
  timezone, seo_title, seo_description, canonical_url, created_at, updated_at`
export { LOCATION_COLUMNS }

export async function loadLocation(
  db: D1Database,
  organizationId: string,
  locationIdOrSlug: string,
  byIdOnly = false,
) {
  const columns = LOCATION_COLUMNS;
  // Check id first so a slug that happens to collide with another row's id can
  // never shadow the row actually addressed by that id.
  const byId = await queryFirst<LocationRecord>(
    db,
    `SELECT ${columns} FROM business_locations WHERE id = ? AND organization_id = ?  LIMIT 1`,
    [locationIdOrSlug, organizationId],
  );
  if (byId || byIdOnly) return byId;
  return queryFirst<LocationRecord>(
    db,
    `SELECT ${columns} FROM business_locations WHERE slug = ? AND organization_id = ?  LIMIT 1`,
    [locationIdOrSlug, organizationId],
  );
}

export async function createLocation(
  env: SetupEnv,
  db: D1Database,
  organizationId: string,
  input: CreateLocationInput,
  userId: string,
  options: { refreshSocialCardAfterCreate?: boolean; idempotencyKey?: string } = {},
) {
  try { parseMapUrl(input.maps_url); }
  catch (cause) { return locationValidationFailure(cause, 'maps_url'); }
  const key = options.idempotencyKey?.trim();
  if (options.idempotencyKey !== undefined && (!key || key.length > 200)) {
    return { status: 400, data: { error: 'idempotency_key must be 1 to 200 characters.', code: 'INVALID_LOCATION_FIELD', field: 'idempotency_key' } };
  }
  const dedupeKey = key ? creationDedupeKey('location', organizationId, key) : null;
  const requestHash = dedupeKey ? await creationRequestHash(input) : null;
  const replay = async () => {
    if (!dedupeKey) return null;
    const record = await readCreationRecord(db, dedupeKey);
    if (!record) return null;
    if (record.requestHash !== requestHash) throw new HTTPError({ statusCode: 409, statusMessage: 'This idempotency_key was already used for a different location', data: { code: 'IDEMPOTENCY_CONFLICT', field: 'idempotency_key' } });
    const location = await loadLocation(db, organizationId, record.entityId, true);
    if (!location) throw new HTTPError({ statusCode: 410, statusMessage: 'The location this idempotency_key created has been deleted; it is not created again', data: { code: 'LOCATION_DELETED', field: 'idempotency_key' } });
    await (await loadBilling()).reportBillingUsage(env, db, organizationId, { committed: true });
    return location;
  };
  const complete = async (location: LocationRecord) => {
    if (options.refreshSocialCardAfterCreate !== false) {
      await (await loadSocialCard()).refreshSocialCard({ db, env, owner: { owner_type: 'business_location', owner_id: location.id }, actorId: userId });
    }
    return { status: 201, data: { success: true, location } };
  };
  const earlier = await replay();
  if (earlier) return complete(earlier);

  const organization = await queryFirst<{ onboarding_status: string }>(db, 'SELECT onboarding_status FROM organization WHERE id = ?', [organizationId]);
  if (!organization) return { status: 404, data: { error: 'Organization not found.', code: 'ORGANIZATION_NOT_FOUND', field: 'organization_id' } };
  if (!hasCompletedWebsiteSetup(organization)) {
    return { status: 409, data: { error: 'Finish website setup before adding another location.', code: 'ONBOARDING_INCOMPLETE' } };
  }
  const title = input.title.trim();
  if (!title) {
    return { status: 400, data: { error: "Location title is required.", code: 'INVALID_LOCATION_FIELD', field: 'title' } };
  }
  const submittedAddress = readSubmittedAddress(input.address);
  if (!submittedAddress.ok) return submittedAddress;
  const submittedPhone = readSubmittedPhone(input.phone);
  if (!submittedPhone.ok) return submittedPhone;

  if (
    input.rating !== undefined &&
    input.rating !== null &&
    (input.rating < 0 || input.rating > 5)
  ) {
    return { status: 400, data: { error: "rating must be between 0 and 5.", code: 'INVALID_LOCATION_FIELD', field: 'rating' } };
  }
  if (
    input.review_count !== undefined &&
    input.review_count !== null &&
    (!Number.isInteger(input.review_count) || input.review_count < 0)
  ) {
    return {
      status: 400,
      data: {
        error:
          "review_count must be a whole number greater than or equal to 0.",
        code: 'INVALID_LOCATION_FIELD', field: 'review_count',
      },
    };
  }

  const normalizedTimezone = normalizeTimezone(input.timezone);
  if (!isValidTimezone(normalizedTimezone)) {
    return {
      status: 400,
      data: { error: "timezone is required and must be a valid IANA time zone identifier.", code: 'INVALID_LOCATION_FIELD', field: 'timezone' },
    };
  }

  let openingHours: string | null;
  let specialHours: string | null;
  try {
    openingHours = serializeOpeningHours(input.opening_hours);
  } catch (error) {
    return locationValidationFailure(error, 'opening_hours');
  }
  try {
    specialHours = serializeSpecialHours(input.special_hours);
  } catch (error) {
    return locationValidationFailure(error, 'special_hours');
  }

  const baseSlug = toSlug((input.slug ?? title).trim());
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  // Loaded before the write so a failed load cannot replace the write's own error.
  const billing = await loadBilling();
  let created: LocationRecord | null = null;
  for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt += 1) {
    const slug = attempt === 0 ? baseSlug : `${baseSlug}-${attempt + 1}`;

    try {
      const statements: BatchQuery[] = [];
      statements.push({
        query: `
          INSERT INTO business_locations (
            id, organization_id, title, slug, phone, email, website_url, maps_url,
            google_review_url, google_place_id, description, short_description, address, opening_hours, special_hours, rating, review_count,
            price_level,
            timezone, status,
            seo_title, seo_description, canonical_url,
            created_at, updated_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        params: [
          id,
          organizationId,
          title,
          slug,
          submittedPhone.phone,
          input.email ?? null,
          input.website_url ?? null,
          input.maps_url ?? null,
          input.google_review_url ?? null,
          input.google_place_id ?? null,
          input.description ?? null,
          input.short_description ?? null,
          submittedAddress.address ? JSON.stringify(submittedAddress.address) : null,
          openingHours,
          specialHours,
          input.rating ?? null,
          input.review_count ?? null,
          input.price_level ?? null,
          normalizedTimezone,
          'active',
          input.seo_title ?? null,
          input.seo_description ?? null,
          input.canonical_url ?? null,
          now,
          now,
        ],
      });
      statements.push(organizationEventQuery({
        organizationId,
        locationId: id,
        actorId: userId,
        eventType: "location.created",
        entityType: "business_location",
        entityId: id,
        metadata: {
          title,
          ...(dedupeKey ? { request_hash: requestHash } : {}),
        },
        ...(dedupeKey ? { dedupeKey } : {}),
      }));
      statements.push((await loadPublicResourceCache()).publicResourceCacheInvalidationQuery(organizationId, 'location_created'));

      await billing.executeWithinCapacity(env, db, organizationId, statements, { action: 'create it' });
      created = await loadLocation(db, organizationId, id, true);
      if (!created) throw new HTTPError({ statusCode: 500, statusMessage: 'Created location could not be read back', data: { code: 'LOCATION_NOT_READABLE', field: 'location.id' } });
      break;
    } catch (error) {
      const refusal = billing.capacityRefusalOf(error);
      if (refusal) return refusal;
      // The location insert can collide on its slug before the audit key is
      // reached. Either collision may mean this same request just committed.
      if (isSlugConflict(error) || isUniqueDedupeConflict(error)) {
        const concurrent = await replay();
        if (concurrent) return complete(concurrent);
      }
      if (isSlugConflict(error)) continue;
      if (isCheckConstraintError(error)) {
        return { status: 400, data: { error: (error as Error).message, code: 'LOCATION_CONSTRAINT_VIOLATION' } };
      }
      throw error;
    }
  }

  if (created) return complete(created);

  return {
    status: 409,
    data: {
      error: `Unable to allocate a unique location slug after ${MAX_SLUG_ATTEMPTS} attempts.`,
      code: 'LOCATION_SLUG_CONFLICT', field: 'slug',
    },
  };
}

const LOCATION_STALE = {
  status: 409,
  data: { error: "The location changed since it was read. Reload it and try again.", code: 'LOCATION_VERSION_CONFLICT', field: 'updated_at' },
};

/** A location's homes read its hours, so each is told the location changed. */
export async function publishLocationHomes(db: D1Database, env: CloudflareEnv, organizationId: string, locationId: string, updatedAt: unknown) {
  const homes = await queryAll<{ product_id: string }>(db, 'SELECT product_id FROM product_stay_configs WHERE organization_id = ? AND location_id = ?', [organizationId, locationId]);
  if (!homes.length) return;
  if (typeof updatedAt !== 'string' || !updatedAt) throw new HTTPError({ statusCode: 500, message: 'The saved home location has no update timestamp', data: { code: 'LOCATION_NOT_READABLE', field: 'location.updated_at', committed: true, location_id: locationId } });
  for (const home of homes) {
    const input = { organization_id: organizationId, product_id: home.product_id, location_id: locationId, booking_id: null };
    await (await loadGuestInboxEvents()).publishStayInvalidation(env, { ...input, type: 'stay.changed' }, { updated_at: updatedAt });
    await (await loadGuestInboxEvents()).publishStayInvalidation(env, { ...input, type: 'nights.changed' }, { updated_at: updatedAt });
  }
}

/** Validates an update of one location and prepares its statements: a version guard, the cache invalidation, the update (the third result) and the event. */
type LocationUpdateRefusal = { status: number; data: Record<string, unknown> };
type LocationVersion = { query: string; params: Array<string | undefined> };
export type LocationUpdatePlan = LocationUpdateRefusal
  | { unchanged: true; existing: LocationRecord; version: LocationVersion; cardInputChanged: boolean }
  | { prepared: true; existing: LocationRecord; version: LocationVersion; cardInputChanged: boolean; statements: BatchQuery[]; activation: string | undefined; updatedAt: string };

export async function prepareLocationUpdate(db: D1Database, organizationId: string, existing: LocationRecord, input: UpdateLocationInput, userId: string | null, productClock?: TurnoverProductClock): Promise<LocationUpdatePlan> {
  const locationId = existing.id;
  let nextSlug = existing.slug;
  if (input.slug !== undefined) {
    if (typeof input.slug !== 'string' || !slugifyTitle(input.slug.trim())) {
      return { status: 400, data: { error: 'slug must contain at least one letter or digit', code: 'INVALID_LOCATION_FIELD', field: 'slug' } };
    }
    nextSlug = toSlug(input.slug.trim());
    if (nextSlug !== existing.slug) {
      const collision = await queryFirst<{ id: string }>(db, 'SELECT id FROM business_locations WHERE organization_id = ? AND slug = ? AND id <> ? LIMIT 1', [organizationId, nextSlug, locationId]);
      if (collision) {
        return { status: 409, data: { error: `Location slug "${nextSlug}" is already in use`, code: 'LOCATION_SLUG_CONFLICT', field: 'slug' } };
      }
    }
  }
  // What the location's card draws, and whether location privacy permits one.
  const cardInputChanged = input.title !== undefined || input.seo_title !== undefined
    || input.seo_description !== undefined || input.short_description !== undefined
    || input.description !== undefined || input.address !== undefined || input.stay_map_sharing !== undefined

  if (Object.keys(input).length === 0) {
    return { status: 400, data: { error: "No update fields provided.", code: 'EMPTY_LOCATION_UPDATE' } };
  }

  if (input.title !== undefined && !input.title.trim()) {
    return { status: 400, data: { error: "title cannot be empty.", code: 'INVALID_LOCATION_FIELD', field: 'title' } };
  }
  const submittedAddress = input.address === undefined ? undefined : readSubmittedAddress(input.address);
  if (submittedAddress && !submittedAddress.ok) return submittedAddress;
  try { parseMapUrl(input.maps_url); }
  catch (cause) { return locationValidationFailure(cause, 'maps_url'); }
  if (input.stay_map_sharing !== undefined) {
    try { parseStayMapSharing(input.stay_map_sharing); }
    catch (cause) { return locationValidationFailure(cause, 'stay_map_sharing'); }
  }
  const submittedPhone = input.phone === undefined ? undefined : readSubmittedPhone(input.phone);
  if (submittedPhone && !submittedPhone.ok) return submittedPhone;

  if (
    input.rating !== undefined &&
    input.rating !== null &&
    (input.rating < 0 || input.rating > 5)
  ) {
    return { status: 400, data: { error: "rating must be between 0 and 5.", code: 'INVALID_LOCATION_FIELD', field: 'rating' } };
  }
  if (
    input.review_count !== undefined &&
    input.review_count !== null &&
    (!Number.isInteger(input.review_count) || input.review_count < 0)
  ) {
    return {
      status: 400,
      data: {
        error:
          "review_count must be a whole number greater than or equal to 0.",
        code: 'INVALID_LOCATION_FIELD', field: 'review_count',
      },
    };
  }
  const coordinates = coordinatesFailure(input, 'write');
  if (coordinates) return { status: 400, data: { ...coordinates, code: 'INVALID_LOCATION_FIELD' } };
  const normalizedTimezone = input.timezone === undefined
    ? undefined
    : normalizeTimezone(input.timezone);

  if (normalizedTimezone !== undefined && !isValidTimezone(normalizedTimezone)) {
    return {
      status: 400,
      data: { error: "timezone must be a valid IANA time zone identifier; a location cannot be without one.", code: 'INVALID_LOCATION_FIELD', field: 'timezone' },
    };
  }

  if (normalizedTimezone !== undefined && normalizedTimezone !== existing.timezone) {
    const sibling = await db.prepare(`SELECT 1 FROM product_stay_configs home
      JOIN product_stay_configs peer ON peer.organization_id = home.organization_id AND peer.unit_id = home.unit_id AND peer.location_id <> home.location_id
      JOIN business_locations place ON place.organization_id = peer.organization_id AND place.id = peer.location_id
      WHERE home.organization_id = ? AND home.location_id = ? AND place.timezone <> ? LIMIT 1`).bind(organizationId, existing.id, normalizedTimezone).first()
    if (sibling) return { status: 422, data: { error: 'Homes sharing a unit must use the same time zone.', code: 'INVALID_LOCATION_FIELD', field: 'timezone' } }
  }
  const now = new Date(Math.max(Date.now(), Date.parse(existing.updated_at!) + 1)).toISOString();
  const sets: string[] = ["updated_at = ?"];
  const params: Array<string | number | null> = [now];
  if (input.title !== undefined) {
    sets.push("title = ?");
    params.push(input.title.trim());
  }
  if (nextSlug !== existing.slug) {
    sets.push("slug = ?");
    params.push(nextSlug);
  }

  const simpleFields = [
    "stay_map_sharing",
    "phone",
    "email",
    "description",
    "short_description",
    "price_level",
    "website_url",
    "maps_url",
    "google_review_url",
    "google_place_id",
    "timezone",
    "latitude",
    "longitude",
    "status",
    "seo_title",
    "seo_description",
    "canonical_url",
  ] as const;

  if (input.status !== undefined && input.status !== 'active' && input.status !== 'inactive') {
    return { status: 400, data: { error: 'status must be active or inactive.', code: 'INVALID_LOCATION_FIELD', field: 'status' } };
  }

  for (const field of simpleFields) {
    if (input[field] !== undefined) {
      sets.push(`${field} = ?`);
      params.push(
        field === "timezone"
          ? normalizedTimezone ?? null
          : field === "phone" && submittedPhone?.ok
            ? submittedPhone.phone
            : input[field] ?? null,
      );
    }
  }

  if (submittedAddress) {
    sets.push("address = ?");
    params.push(submittedAddress.address ? JSON.stringify(submittedAddress.address) : null);
  }
  if (input.opening_hours !== undefined) {
    try {
      sets.push("opening_hours = ?");
      params.push(serializeOpeningHours(input.opening_hours));
    } catch (error) {
      return locationValidationFailure(error, 'opening_hours');
    }
  }
  if (input.special_hours !== undefined) {
    try {
      sets.push("special_hours = ?");
      params.push(serializeSpecialHours(input.special_hours));
    } catch (error) {
      return locationValidationFailure(error, 'special_hours');
    }
  }
  if (input.rating !== undefined) {
    sets.push("rating = ?");
    params.push(input.rating ?? null);
  }
  if (input.review_count !== undefined) {
    sets.push("review_count = ?");
    params.push(input.review_count ?? null);
  }

  if (input.updated_at !== undefined && input.updated_at !== existing.updated_at) return LOCATION_STALE;
  const changedFields: string[] = [];
  for (let index = 1; index < sets.length; index++) {
    const field = sets[index]!.split(' = ')[0] as keyof LocationRecord;
    const previous = existing[field] ?? null;
    const next = params[index] ?? null;
    const structured = ['address', 'opening_hours', 'special_hours'].includes(field);
    const equal = structured
      ? await creationRequestHash(typeof previous === 'string' ? JSON.parse(previous) : previous) === await creationRequestHash(typeof next === 'string' ? JSON.parse(next) : next)
      : previous === next;
    if (!equal) changedFields.push(field);
  }
  const expectedUpdatedAt = input.updated_at ?? existing.updated_at;
  const version = { query: 'EXISTS (SELECT 1 FROM business_locations WHERE id = ? AND organization_id = ? AND updated_at = ?)', params: [locationId, organizationId, expectedUpdatedAt] };
  if (!changedFields.length) return { unchanged: true, existing, version, cardInputChanged };
  params.push(locationId, organizationId);
  const statements: BatchQuery[] = [
    { query: `SELECT CASE WHEN (${version.query}) THEN NULL ELSE json_extract('{}', 'LOCATION_VERSION_CONFLICT') END`, params: version.params },
    (await loadPublicResourceCache()).publicResourceCacheInvalidationQuery(organizationId, 'location_updated', version),
  ];
  statements.push({
    query: `
      UPDATE business_locations
      SET ${sets.join(", ")}
      WHERE id = ? AND organization_id = ? AND (${version.query}) RETURNING *
    `,
    params: [...params, ...version.params!],
  });
  statements.push(organizationEventQuery({
    organizationId,
    locationId,
    actorId: userId,
    eventType: "location.updated",
    entityType: "business_location",
    entityId: locationId,
    beforeState: { updated_at: existing.updated_at },
    afterState: { updated_at: now },
    metadata: {
      title: input.title?.trim() ?? existing.title ?? null,
      changed_fields: changedFields,
      evidence_basis: 'persisted_change',
    },
    onlyIfPreviousChangedOneRow: true,
  }));
  if (nextSlug !== existing.slug) {
    const locales = await queryAll<{ locale: string; is_source: number }>(db,
      "SELECT locale, is_source FROM organization_locales WHERE organization_id = ? AND status = 'published'",
      [organizationId]);
    if (!locales.some(row => row.is_source === 1)) await (await loadOrganizationLocales()).getSourceLocale(db, organizationId);
    const oldOverviewPath = `/locations/${existing.slug}`;
    const newOverviewPath = `/locations/${nextSlug}`;
    // Move any authored location overview page so /locations/<new> keeps its content; its translations follow it.
    statements.push({
      query: `UPDATE content_documents SET path = ?, updated_at = ?, updated_by = ?
        WHERE organization_id = ? AND kind = 'page' AND row_role = 'root' AND path = ?`,
      params: [newOverviewPath, now, userId, organizationId, oldOverviewPath],
    });
    const suffixes = ['', '/contact', '/reviews', '/photos', '/qa', '/menu', '/products', '/experiences'];
    const pairs: SlugRenamePair[] = locales.flatMap(row => suffixes.map(suffix => ({
      locale: row.locale,
      oldPath: row.is_source ? `${oldOverviewPath}${suffix}` : `/${row.locale}${oldOverviewPath}${suffix}`,
      newPath: row.is_source ? `${newOverviewPath}${suffix}` : `/${row.locale}${newOverviewPath}${suffix}`,
    })));
    statements.push(...(await loadRedirects()).prepareSlugRenameRedirects({ organizationId, pairs, now }));
  }
  if (normalizedTimezone !== undefined && (normalizedTimezone !== existing.timezone || productClock !== undefined)) {
    const { turnoverClockQueries } = await import('~/server/domain/cleaner-jobs')
    const { queries } = await turnoverClockQueries(db, organizationId, { locationId, timezone: normalizedTimezone, productClock }, now)
    statements.push(...queries)
  }
  return { prepared: true, existing, version, cardInputChanged, statements, activation: input.status, updatedAt: now };
}

export async function finishLocationUpdate(db: D1Database, env: CloudflareEnv, organizationId: string, locationId: string, updatedAt: string, cardInputChanged: boolean, userId: string | null) {
  await (await loadGuestInboxEvents()).publishBusinessInvalidation(env, organizationId);
  if (cardInputChanged) await (await loadSocialCard()).refreshSocialCard({ db, env, owner: { owner_type: 'business_location', owner_id: locationId }, actorId: userId });
  await publishLocationHomes(db, env, organizationId, locationId, updatedAt);
}

export async function updateLocation(
  db: D1Database,
  organizationId: string,
  locationIdOrSlug: string,
  input: UpdateLocationInput,
  /** The member making the change, or null for Blawby's own (recorded as a system event). */
  userId: string | null,
  env: CloudflareEnv,
  /** Statements that run first in the same batch: a caller's guard, or the rest of an import this write is part of. */
  writeGuard?: BatchQuery | BatchQuery[],
  options: { allowHomeActivation?: boolean; current?: LocationRecord & { organization_id: string } } = {},
) {
  if (options.current && (options.current.organization_id !== organizationId || options.current.id !== locationIdOrSlug && options.current.slug !== locationIdOrSlug)) throw new HTTPError({ statusCode: 400, message: 'Location update snapshot does not match its target' })
  const existing = options.current ?? await loadLocation(db, organizationId, locationIdOrSlug);
  if (!existing) {
    return { status: 404, data: { error: "Location not found.", code: 'LOCATION_NOT_FOUND', field: 'location_id' } };
  }
  const preceding = writeGuard === undefined ? [] : Array.isArray(writeGuard) ? writeGuard : [writeGuard];
  const locationId = existing.id;
  const plan = await prepareLocationUpdate(db, organizationId, existing, input, userId);
  if ('status' in plan) return plan;
  const { version, cardInputChanged } = plan;
  if ('unchanged' in plan) {
    if (!preceding.length) return { status: 200, data: { success: true, location: existing } };
    // The caller can still change public data, such as imported Google reviews.
    const landed = await executeBatch(db, [
      { query: `SELECT CASE WHEN (${version.query}) THEN NULL ELSE json_extract('{}', 'LOCATION_VERSION_CONFLICT') END`, params: version.params },
      ...preceding,
      (await loadPublicResourceCache()).publicResourceCacheInvalidationQuery(organizationId, 'write-through-purge'),
    ]).then(() => true, (error: unknown) => { if (error instanceof Error && /LOCATION_VERSION_CONFLICT/.test(error.message)) return false; throw error });
    if (!landed) return LOCATION_STALE;
    await (await loadBilling()).reportBillingUsage(env, db, organizationId, { committed: true });
    await (await loadGuestInboxEvents()).publishBusinessInvalidation(env, organizationId);
    if (cardInputChanged) await (await loadSocialCard()).refreshSocialCard({ db, env, owner: { owner_type: 'business_location', owner_id: locationId }, actorId: userId });
    await publishLocationHomes(db, env, organizationId, locationId, existing.updated_at);
    return { status: 200, data: { success: true, location: existing } };
  }

  // Only an activation checks capacity. Billing loads before that write so a failed load cannot replace the write's own error.
  const billing = plan.activation === undefined ? null : await loadBilling();
  let location: LocationRecord | null;
  try {
    const results = await (billing
      ? billing.executeWithinCapacity(env, db, organizationId, [...preceding, ...plan.statements], { action: 'make it active', allowHomeActivation: options.allowHomeActivation })
      : executeBatch(db, [...preceding, ...plan.statements], { operation: 'Update location fields' }))
      .catch((error: unknown) => {
        if (error instanceof Error && /LOCATION_VERSION_CONFLICT/.test(error.message)) return null;
        throw error;
      });
    const changed = results?.[preceding.length + 2]?.results.length === 1;
    if (!changed) return LOCATION_STALE;
    location = results![preceding.length + 2]!.results[0] as LocationRecord | undefined ?? null;
    if (!location) throw new Error('Updated location was not returned');
    await publishChangedJobs(env, organizationId, changedTaskIds(results!));
  } catch (error) {
    const refusal = billing?.capacityRefusalOf(error);
    if (refusal) return refusal;
    const { turnoverClockWriteError } = await import('~/server/domain/tasks');
    throw turnoverClockWriteError(error);
  }
  await finishLocationUpdate(db, env, organizationId, locationId, plan.updatedAt, cardInputChanged, userId);
  return { status: 200, data: { success: true, location } };
}

/**
 * A location nothing uses any more, so it goes with the last home at it: not the business's first location, linked to Google or a pickup point, and used by
 * no offering, collection, delivery zone, page, question or review but those of removed homes. `leaving` is a home about to be removed.
 */
export function unusedLocationSql(l: string, leaving = 'NULL') {
  const usedBy = (table: string) => `EXISTS (SELECT 1 FROM ${table} used WHERE used.location_id = ${l}.id AND (used.product_id IS NULL
    OR EXISTS (SELECT 1 FROM products live WHERE live.id = used.product_id AND live.removed_at IS NULL AND live.id IS NOT ${leaving})))`
  return `(${l}.slug <> 'main' AND ${l}.google_place_id IS NULL AND ${l}.pickup_enabled = 0
    AND NOT ${['product_locations', 'product_sessions', 'content_documents', 'reviews'].map(usedBy).join(' AND NOT ')}
    AND NOT EXISTS (SELECT 1 FROM collections used WHERE used.organization_id = ${l}.organization_id AND used.location_id = ${l}.id)
    AND NOT EXISTS (SELECT 1 FROM shipping_zones used WHERE used.organization_id = ${l}.organization_id AND used.location_id = ${l}.id))`
}

/** What happened at the location itself: guests' conversations and orders, and its own jobs, which would all go with it. */
const locationHistorySql = (l: string) => `(EXISTS (SELECT 1 FROM conversations past WHERE past.organization_id = ${l}.organization_id AND past.location_id = ${l}.id)
  OR EXISTS (SELECT 1 FROM tasks past WHERE past.organization_id = ${l}.organization_id AND past.location_id = ${l}.id AND past.product_id IS NULL)
  OR EXISTS (SELECT 1 FROM orders past WHERE past.organization_id = ${l}.organization_id AND past.location_id = ${l}.id))`

/** Counts the location that goes with this home and has a history of its own: the home is then kept with it. */
export const homeLocationHistoryQuery = (organizationId: string, productId: string): BatchQuery => ({
  query: `SELECT count(*) AS n FROM product_stay_configs c JOIN business_locations l ON l.organization_id = c.organization_id AND l.id = c.location_id
    WHERE c.organization_id = ? AND c.product_id = ? AND ${unusedLocationSql('l', 'c.product_id')} AND ${locationHistorySql('l')}`,
  params: [organizationId, productId],
})

/** After a home's removal in the same batch: its location, where nothing uses it now, is deleted, or turned off when a removed home or its history is still read there. */
export async function unusedLocationRemovalQueries(organizationId: string, locationId: string): Promise<BatchQuery[]> {
  const params = [organizationId, locationId]
  const unused = `SELECT l.id FROM business_locations l WHERE l.organization_id = ? AND l.id = ? AND ${unusedLocationSql('l')}`
  const deleted = `${unused} AND NOT ${locationHistorySql('l')} AND NOT EXISTS (SELECT 1 FROM product_locations kept WHERE kept.location_id = l.id)`
  return [
    ...(await loadLocalization()).resourceLocalizationDeletionQueries('business_location', { query: deleted, params }),
    { query: `DELETE FROM media_placements WHERE owner_type = 'review' AND owner_id IN (SELECT id FROM reviews WHERE location_id IN (${deleted}))`, params },
    { query: `DELETE FROM media_placements WHERE owner_type = 'business_location' AND owner_id IN (${deleted})`, params },
    { query: `DELETE FROM business_locations WHERE id IN (${deleted})`, params },
    { query: `UPDATE business_locations SET status = 'inactive', updated_at = ? WHERE id IN (${unused})`, params: [new Date().toISOString(), ...params] },
  ]
}

export async function deleteLocation(
  env: SetupEnv,
  db: D1Database,
  organizationId: string,
  locationIdOrSlug: string,
) {
  const existing = await loadLocation(db, organizationId, locationIdOrSlug);
  if (!existing) {
    return { status: 404, data: { error: "Location not found." } };
  }
  const locationId = existing.id;
  const checkoutConflict = { status: 409, data: { error: "This location has an active checkout. Leave it in place until checkout finishes." } };
  if (await queryFirst(db, "SELECT 1 FROM payment_checkout_holds WHERE organization_id=? AND location_id=? AND status='active' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') LIMIT 1", [organizationId, locationId])) return checkoutConflict;
  const now = new Date().toISOString();
  const statements = [
    { query: `UPDATE business_locations SET updated_at=NULL WHERE id=? AND organization_id=?
      AND EXISTS (SELECT 1 FROM payment_checkout_holds WHERE organization_id=? AND location_id=? AND status='active' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))`, params: [locationId, organizationId, organizationId, locationId] },
    ...(await loadContentDocuments()).prepareContentDocumentDeletion({ locationId, organizationId}),
    ...(await loadLocalization()).resourceLocalizationDeletionQueries('business_location', { query: 'SELECT id FROM business_locations WHERE id = ? AND organization_id = ?', params: [locationId, organizationId] }),
    // Deleting a location does NOT delete the products it offered: the
    // catalog belongs to the organization and other locations may still sell
    // them. The membership row goes (cascaded by the foreign key) and the
    // product stays. Only the location's own media is removed.
    { query: `DELETE FROM media_placements WHERE organization_id = ? AND
        owner_type = 'review' AND owner_id IN (SELECT id FROM reviews WHERE location_id = ?)
      `, params: [organizationId, locationId] },
    { query: 'DELETE FROM reviews WHERE location_id = ? AND organization_id = ?', params: [locationId, organizationId] },
    {
      query: `
      DELETE FROM media_placements
      WHERE organization_id = ? AND owner_type = 'business_location' AND owner_id = ?
    `,
      params: [organizationId, locationId],
    },
    {
      query: `
      UPDATE user_workspace_state
      SET location_id = NULL,
          updated_at = ?
      WHERE organization_id = ? AND location_id = ?
    `,
      params: [now, organizationId, locationId],
    },
    {
      query: `
      DELETE FROM conversations WHERE organization_id = ? AND location_id = ? AND kind = 'booking'
    `,
      params: [organizationId, locationId],
    },
    {
      query: `
      DELETE FROM business_locations
      WHERE id = ? AND organization_id = ?
    `,
      params: [locationId, organizationId],
    },
  ];

  let batchResults;
  try { batchResults = await executeBatch(db, statements); }
  catch (error) {
    if (/NOT NULL constraint failed: business_locations\.updated_at/.test(error instanceof Error ? error.message : String(error))) return checkoutConflict;
    throw error;
  }
  const deleteResult = batchResults.at(-1);

  if (!deleteResult?.meta.changes) {
    return { status: 404, data: { error: "Location not found." } };
  }
  await (await loadBilling()).reportBillingUsage(env, db, organizationId);

  return {
    status: 200,
    data: { success: true, location_id: locationId, deleted: true },
  };
}
