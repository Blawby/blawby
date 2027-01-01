import type { BatchQuery } from '~/server/db'
import { depositTaskQuery } from '~/server/domain/unpaid'

/**
 * A deposit belongs to the tenancy, so one live term carries it: what is asked for and every ledger entry, each still
 * naming the payment that brought it. Renewing moves both to the new term, and cancelling that renewal moves them back.
 */
const entriesMoved = (organizationId: string, from: BatchQuery, to: BatchQuery): BatchQuery => ({
  query: `UPDATE offline_payments SET booking_id = (${to.query}) WHERE organization_id = ? AND booking_id = (${from.query}) AND purpose LIKE 'deposit%' AND (${to.query}) IS NOT NULL`,
  params: [...to.params ?? [], organizationId, ...from.params ?? [], ...to.params ?? []],
})

/** The renewal's `stay.created` entry keeps what the ended term asked for, so cancelling the renewal restores it. */
export const renewalEventKey = (renewalId: string) => `lease-renewal:${renewalId}`

/** In the batch that saves the renewal, after its booking is written with the deposit it asks for. */
export function depositToRenewalQueries(organizationId: string, leaseId: string, renewalId: string, now: string): BatchQuery[] {
  return [
    entriesMoved(organizationId, { query: '?', params: [leaseId] }, { query: '?', params: [renewalId] }),
    { query: 'UPDATE bookings SET deposit_minor = NULL WHERE organization_id = ? AND id = ?', params: [organizationId, leaseId] },
    depositTaskQuery(organizationId, { sql: '?', params: [leaseId] }, now),
  ]
}

/** In the batch that cancels a stay, after its status: a cancelled renewal gives the deposit back to the term it renewed. */
export function depositFromCancelledRenewalQueries(organizationId: string, stayId: string, now: string): BatchQuery[] {
  const lease: BatchQuery = {
    query: `SELECT lease.id FROM bookings renewal JOIN bookings lease ON lease.organization_id = renewal.organization_id AND lease.id = renewal.lease_renewal_of AND lease.status = 'confirmed'
      WHERE renewal.organization_id = ? AND renewal.id = ? AND renewal.status = 'cancelled' AND renewal.cancelled_at = ?
        AND NOT EXISTS (SELECT 1 FROM bookings later WHERE later.lease_renewal_of = renewal.id AND later.status <> 'cancelled')`,
    params: [organizationId, stayId, now],
  }
  return [
    entriesMoved(organizationId, { query: '?', params: [stayId] }, lease),
    { query: `UPDATE bookings SET deposit_minor = (SELECT json_extract(payload_json, '$.metadata.renewed_deposit_minor') FROM activity_entries WHERE dedupe_key = ?), version = version + 1, updated_at = ?
        WHERE organization_id = ? AND id = (${lease.query})`, params: [renewalEventKey(stayId), now, organizationId, ...lease.params ?? []] },
    depositTaskQuery(organizationId, { sql: `(${lease.query})`, params: lease.params }, now),
  ]
}
