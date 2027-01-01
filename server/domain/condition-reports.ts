import { HTTPError } from 'nitro'
import { executeBatch, type BatchQuery, type DbClient } from '~/server/db'
import { agreementFromResults, agreementQueries, finalizedLeaseTenants, type AgreementTarget } from '~/server/domain/agreements'
import { mediaLinks, type MediaLinkEnv } from '~/server/utils/private-media'
import { storePrivateHomePhoto } from '~/server/domain/home-checklists'
import { deleteMediaAsset } from '~/server/utils/media-asset-manager'
import { sanitizeFilename } from '~/server/utils/media-upload'
import { assertBookingBatchWrite, bookingBatchWriteRefused } from '~/server/utils/availability'
import { MAX_IMAGE_BYTES, RESOLVED_MEDIA_IMAGE_TYPES, sniffMediaMimeType } from '~/server/utils/media-mime'
import { conditionItemsForRoom, conditionReportCommand, type ConditionKind, type ConditionRating } from '~/shared/condition-report'
import { hasLeaseLength } from '~/server/domain/requests'
import type { StayPhotoRoomType } from '~/shared/stay-photos'
import type { CloudflareEnv } from '~/server/utils/auth'

export type ConditionRoom = { id: string; type: StayPhotoRoomType; number: number; count: number }
type Tenant = { key: string; name: string }
type ReportRow = { id: string; booking_id: string; kind: ConditionKind; status: 'draft' | 'submitted'; version: number; submitted_at: string | null; submitted_by: string | null; tenant_keys: string; acknowledgements: string; rooms: string }
type ItemRow = { id: string; report_id: string; room: string; item: string; name: string | null; rating: ConditionRating | null; note: string | null; cost_minor: number | null; photo_ids: string }
type PhotoRow = Parameters<typeof mediaLinks>[1] & { slot: string }
type ReportBooking = { organization_id: string; booking_id: string; product_id: string; currency: string; conversation_id: string; guest_name: string | null; guest_email: string | null; bedrooms: number | null; bathrooms: number | null; starts_at: string; ends_at: string; timezone: string; monthly_rate_minor: number | null; lease_end_confirmed_at: string | null; first_term_id: string }

export const missingReport = () => new HTTPError({ statusCode: 404, message: 'Condition report not found' })
const refuse = (message: string, field: string, statusCode = 422): never => {
  throw new HTTPError({ statusCode, message, data: { code: 'CONDITION_REPORT_CHANGE_REFUSED', field } })
}

export function conditionReportQueries(target: AgreementTarget, withAgreement = true): BatchQuery[] {
  const scope = `organization_id = ${target.organization.sql} AND booking_id = ${target.booking.sql}`
  const params = [...target.organization.params, ...target.booking.params]
  // A renewal continues the tenancy, so its move-in report is the one kept on the first term.
  const firstTerm = `(WITH RECURSIVE term(id, previous) AS (SELECT id, lease_renewal_of FROM bookings WHERE organization_id = ${target.organization.sql} AND id = ${target.booking.sql}
    UNION ALL SELECT earlier.id, earlier.lease_renewal_of FROM term JOIN bookings earlier ON earlier.id = term.previous) SELECT id FROM term WHERE previous IS NULL)`
  const reports = `r.organization_id = ${target.organization.sql} AND (r.booking_id, r.kind) IN (VALUES (${target.booking.sql}, 'move_out'), (${firstTerm}, 'move_in'))`
  const reportParams = [...params, ...params]
  return [{
    query: `SELECT b.organization_id, b.id AS booking_id, b.product_id, b.currency, c.id AS conversation_id,
        json_extract(c.payload_json, '$.guest.name') AS guest_name, json_extract(c.payload_json, '$.guest.email') AS guest_email,
        h.bedrooms, h.bathrooms, b.starts_at, b.ends_at, b.timezone, b.monthly_rate_minor, b.lease_end_confirmed_at, ${firstTerm} AS first_term_id
      FROM (SELECT organization_id, id AS booking_id, id, product_id, currency, status, product_session_id, owner, channel, starts_at, ends_at, timezone, monthly_rate_minor, lease_end_confirmed_at FROM bookings WHERE ${scope}) b
      JOIN conversations c ON c.organization_id = b.organization_id AND c.booking_id = b.id AND c.kind = 'booking'
      JOIN product_stay_configs h ON h.organization_id=b.organization_id AND h.product_id=b.product_id
      WHERE b.owner = 'app' AND b.channel = 'direct' AND b.status = 'confirmed' AND b.product_session_id IS NULL`, params: [...params, ...params],
  }, {
    query: `SELECT r.id, r.type, ROW_NUMBER() OVER (PARTITION BY r.type ORDER BY r.sort_order) AS number,
        COUNT(*) OVER (PARTITION BY r.type) AS count FROM product_stay_photo_rooms r
      JOIN (SELECT organization_id, id AS booking_id, product_id FROM bookings WHERE ${scope}) b
        ON b.organization_id = r.organization_id AND b.product_id = r.product_id ORDER BY r.sort_order`, params,
  }, {
    query: `SELECT r.id, r.booking_id, r.kind, r.status, r.version, r.submitted_at, r.submitted_by, r.tenant_keys, r.acknowledgements, r.rooms FROM condition_reports r WHERE ${reports}`, params: reportParams,
  }, {
    query: `SELECT i.id, i.report_id, i.room, i.item, i.name, i.rating, i.note, i.cost_minor, i.photo_ids FROM condition_report_items i JOIN condition_reports r ON r.id = i.report_id WHERE ${reports} ORDER BY i.rowid`, params: reportParams,
  }, {
    query: `SELECT a.id, a.kind, a.provider, a.r2_key, a.cloudflare_image_id, a.public_url, a.thumbnail_url, p.slot
      FROM condition_reports r JOIN condition_report_items i ON i.report_id = r.id JOIN json_each(i.photo_ids) ids
      JOIN media_assets a ON a.organization_id = r.organization_id AND a.id = ids.value AND a.status = 'active'
      JOIN media_placements p ON p.asset_id = a.id AND p.organization_id = a.organization_id AND p.owner_type = 'product'
        AND instr(p.slot, 'condition_report.' || r.id || '.') = 1 AND p.status = 'active'
      WHERE ${reports}`, params: reportParams,
  }, ...withAgreement ? agreementQueries(target, true) : []]
}

export function conditionReportFromRows(rows: D1Result[]) {
  const [bookings, rooms, reports, items, photos, ...agreement] = rows
  const booking = bookings?.results[0] as ReportBooking | undefined
  if (!booking || (!booking.lease_end_confirmed_at && !hasLeaseLength(booking))) throw missingReport()
  const readAgreement = agreementFromResults(agreement)
  const leaseTenants = finalizedLeaseTenants(readAgreement)
  const tenants = leaseTenants?.length === 0 && booking.guest_name && booking.guest_email
    ? [{ key: `email:${booking.guest_email.toLowerCase()}`, name: booking.guest_name }] : leaseTenants
  const result = (reports!.results as ReportRow[]).map(({ tenant_keys, rooms, acknowledgements, ...row }) => ({
    ...row, tenant_keys: JSON.parse(tenant_keys) as Tenant[], rooms: JSON.parse(rooms) as ConditionRoom[],
    acknowledgements: JSON.parse(acknowledgements) as Record<string, string>,
    items: (items!.results as ItemRow[]).filter(item => item.report_id === row.id).map(item => ({ ...item, photo_ids: JSON.parse(item.photo_ids) as string[] })),
  }))
  const assets = photos!.results as PhotoRow[]
  const assetIds = new Set(assets.map(photo => photo.id))
  if (result.some(report => report.items.some(item => item.photo_ids.some(id => !assetIds.has(id))))) throw new Error('A condition report photo is missing')
  const spaces = rooms!.results as ConditionRoom[]
  // Setup saves the counts before a host names spaces in the photo tour. Both
  // describe the same home, so only fill positions the tour hasn't named.
  const baths = booking.bathrooms ?? 0
  const counts = { bedroom: booking.bedrooms ?? 0, full_bathroom: Math.floor(baths), half_bathroom: baths % 1 ? 1 : 0 } as const
  for (const [type, count] of Object.entries(counts) as Array<[keyof typeof counts, number]>) {
    const authored = spaces.filter(room => room.type === type)
    if (authored.length >= count) continue
    for (const room of authored) room.count = count
    for (let number = authored.length + 1; number <= count; number++) spaces.push({ id: `count:${type}:${number}`, type, number, count })
  }
  return { booking, tenants, rooms: spaces, reports: result, photos: assets }
}

export type ConditionRead = ReturnType<typeof conditionReportFromRows>
export type ConditionReport = ConditionRead['reports'][number]
const targetFor = (organizationId: string, bookingId: string): AgreementTarget => ({ organization: { sql: '?', params: [organizationId] }, booking: { sql: '?', params: [bookingId] } })
export async function readConditionReports(db: DbClient, organizationId: string, bookingId: string) {
  return conditionReportFromRows(await executeBatch(db, conditionReportQueries(targetFor(organizationId, bookingId)), { operation: 'Read lease condition reports' }))
}

export function proposedDeductions(report: ConditionReport) {
  return report.kind === 'move_out'
    ? report.items.filter(item => (item.rating === 'cosmetic' || item.rating === 'repair') && item.cost_minor !== null && item.cost_minor > 0)
    : []
}

export async function conditionPhotoLinks(env: MediaLinkEnv, photos: PhotoRow[]) {
  return Object.fromEntries(await Promise.all(photos.map(async photo => [photo.id, (await mediaLinks(env, photo, { owner_type: 'product', slot: photo.slot })).url])))
}

export async function changeConditionReport(env: CloudflareEnv, organizationId: string, actorId: string, bookingId: string, kind: ConditionKind, input: unknown) {
  const parsed = conditionReportCommand.safeParse(input)
  if (!parsed.success) return refuse('Check the report details and try again.', String(parsed.error.issues[0]?.path[0] ?? 'report'))
  const command = parsed.data
  const db = env.DB
  const read = await readConditionReports(db, organizationId, bookingId)
  const current = read.reports.find(report => report.kind === kind)
  if (!read.tenants && !current) return refuse('Finalize the lease before starting a condition report.', 'booking_id', 409)
  if (current?.status === 'submitted' && command.action === 'submit' && current.submitted_by === actorId && current.version === command.version + 1) return read
  if (current?.status === 'submitted') return refuse('This report was already submitted.', 'report', 409)
  if ((current?.version ?? 0) !== command.version) return refuse('This report changed. Reopen it and try again.', 'version', 409)
  const allRooms = conditionRooms(read, kind)
  const reportId = current?.id ?? crypto.randomUUID()
  const statements: BatchQuery[] = []
  let next: Partial<ReportRow> = {}
  switch (command.action) {
    case 'select_tenants': {
      const available = read.tenants ?? current!.tenant_keys
      const selected = available.filter(tenant => command.tenant_keys.includes(tenant.key))
      if (selected.length !== command.tenant_keys.length) return refuse('Choose tenants on this lease.', 'tenant_keys')
      next = { tenant_keys: JSON.stringify(selected) }
      if (!current) {
        const [saved] = await executeBatch(db, [{ query: `INSERT INTO condition_reports
          (id, organization_id, booking_id, kind, status, tenant_keys, rooms, acknowledgements, version)
          VALUES (?, ?, ?, ?, 'draft', ?, '[]', '{}', 1) ON CONFLICT(organization_id, booking_id, kind) DO NOTHING RETURNING id`,
        params: [reportId, organizationId, kind === 'move_in' ? read.booking.first_term_id : bookingId, kind, next.tenant_keys] }], { operation: 'Start a condition report' })
        if (!saved?.results.length) return refuse('This report changed. Reopen it and try again.', 'version', 409)
        return readConditionReports(db, organizationId, bookingId)
      }
      break
    }
    case 'confirm_spaces': {
      const selected = allRooms.filter(room => command.rooms.includes(room.id))
      if (selected.length !== command.rooms.length) return refuse('Choose spaces from this home.', 'rooms')
      next = { rooms: JSON.stringify(selected) }
      const moveIn = kind === 'move_out' ? read.reports.find(report => report.kind === 'move_in' && report.status === 'submitted') : undefined
      const items = selected.filter(room => !current?.rooms.some(saved => saved.id === room.id)).flatMap(room => moveIn?.items.some(item => item.room === room.id)
        ? moveIn.items.filter(item => item.room === room.id).map(({ item, name }) => ({ room: room.id, item, name }))
        : conditionItemsForRoom(room.type).map(item => ({ room: room.id, item, name: null })))
      statements.push({ query: `DELETE FROM condition_report_items WHERE report_id = ? AND room NOT IN (SELECT value FROM json_each(?))`, params: [reportId, JSON.stringify(command.rooms)] }, {
        query: `INSERT INTO condition_report_items (id, report_id, room, item, name, photo_ids)
          SELECT lower(hex(randomblob(16))), ?, json_extract(value,'$.room'), json_extract(value,'$.item'), json_extract(value,'$.name'), '[]' FROM json_each(?) WHERE 1
          ON CONFLICT(report_id,room,item) DO NOTHING`, params: [reportId, JSON.stringify(items)],
      })
      break
    }
    case 'save_item': {
      if (!current?.rooms.some(room => room.id === command.room)) return refuse('Confirm this space before editing its items.', 'room')
      const previous = current.items.find(item => item.room === command.room && item.item === command.item)
      if (command.item ? !previous : !command.name) return refuse('Choose an item or enter its name.', 'name')
      const photos = command.photo_ids ?? previous?.photo_ids ?? []
      if (new Set(photos).size !== photos.length) return refuse('Select each photo once.', 'photo_ids')
      statements.push({
        query: `INSERT INTO condition_report_items (id,report_id,room,item,name,rating,note,cost_minor,photo_ids)
          VALUES (?,?,?,?,?,?,?,?, CASE WHEN (SELECT COUNT(DISTINCT a.id) FROM json_each(?) j JOIN media_assets a ON a.id = j.value
              JOIN media_placements p ON p.asset_id = a.id AND p.organization_id = a.organization_id
              WHERE a.organization_id = ? AND a.kind = 'image' AND a.status = 'active' AND p.status = 'active'
              AND p.owner_type = 'product' AND p.owner_id = ? AND instr(p.slot, ?) = 1) = ? THEN ? ELSE NULL END)
          ON CONFLICT(report_id,room,item) DO UPDATE SET rating=excluded.rating,note=excluded.note,cost_minor=excluded.cost_minor,photo_ids=excluded.photo_ids`,
        params: [previous?.id ?? crypto.randomUUID(), reportId, command.room, previous?.item ?? crypto.randomUUID(), previous ? previous.name : command.name, command.rating, command.note || null, command.cost_minor ?? null,
          JSON.stringify(photos), organizationId, read.booking.product_id, `condition_report.${reportId}.`, photos.length, JSON.stringify(photos)],
      })
      break
    }
    case 'remove_item':
      if (!current?.items.some(item => item.room === command.room && item.item === command.item)) return refuse('Choose an item from this report.', 'item')
      statements.push({ query: 'DELETE FROM condition_report_items WHERE report_id=? AND room=? AND item=?', params: [reportId, command.room, command.item] })
      break
    case 'submit':
      if (!current?.items.length || current.items.some(item => item.rating === null)) return refuse('Review every item before submitting the report.', 'rating')
      next = { status: 'submitted', submitted_at: new Date().toISOString(), submitted_by: actorId }
      break
  }
  await executeBatch(db, [{ query: `UPDATE condition_reports SET version = version + 1${Object.keys(next).map(column => `, ${column} = ?`).join('')}
    WHERE organization_id = ? AND id = ? AND version = ? AND status = 'draft'`, params: [...Object.values(next), organizationId, reportId, command.version] }, assertBookingBatchWrite({ query: 'changes() = 1' }), ...statements], { operation: 'Save condition report' }).catch((error: unknown) => {
    if (bookingBatchWriteRefused(error)) return refuse('This report changed. Reopen it and try again.', 'version', 409)
    if (error instanceof Error && error.message.includes('NOT NULL constraint failed: condition_report_items.photo_ids')) return refuse('Use photos uploaded for this report.', 'photo_ids')
    throw error
  })
  const saved = await readConditionReports(db, organizationId, bookingId)
  const kept = new Set(saved.reports.flatMap(report => report.items.flatMap(item => item.photo_ids)))
  const removed = new Set(current?.items.flatMap(item => item.photo_ids).filter(id => !kept.has(id)))
  await Promise.all([...removed].map(id => deleteMediaAsset(db, env, id, organizationId, actorId)))
  return saved
}

export function conditionRooms(read: ConditionRead, kind: ConditionKind) {
  const moveIn = kind === 'move_out' ? read.reports.find(report => report.kind === 'move_in' && report.status === 'submitted') : undefined
  const saved = read.reports.find(report => report.kind === kind)?.rooms ?? []
  return [...new Map([...read.rooms, ...moveIn?.rooms ?? [], ...saved].map(room => [room.id, room])).values()]
}

export async function uploadConditionPhoto(env: CloudflareEnv, read: ConditionRead, kind: ConditionKind, userId: string, file: FormDataEntryValue | null) {
  const report = read.reports.find(report => report.kind === kind && report.status === 'draft')
  if (!report) throw missingReport()
  if (!(file instanceof File) || file.size > MAX_IMAGE_BYTES) return refuse('Choose a photo up to 10 MB.', 'image', 413)
  const buffer = new Uint8Array(await file.arrayBuffer())
  const contentType = sniffMediaMimeType(buffer)
  if (!RESOLVED_MEDIA_IMAGE_TYPES.has(contentType)) return refuse('Choose a supported image.', 'image', 415)
  const { organization_id: organizationId, product_id: productId } = read.booking
  return storePrivateHomePhoto(env.DB, env, { purpose: { conditionReportId: report.id }, organizationId, productId, userId,
    file: async () => ({ buffer, contentType, filename: sanitizeFilename(file.name) }) })
}

export async function conditionReportView(env: MediaLinkEnv, read: ConditionRead, kind: ConditionKind) {
  const report = read.reports.find(report => report.kind === kind) ?? null
  return { report, rooms: conditionRooms(read, kind), tenants: read.tenants,
    photo_urls: await conditionPhotoLinks(env, read.photos), proposed_deductions: report ? proposedDeductions(report) : [] }
}
