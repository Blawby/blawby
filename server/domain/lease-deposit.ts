import { z } from 'zod'
import type { BatchQuery } from '~/server/db'
import { depositTaskQuery } from '~/server/domain/unpaid'
import { rentScheduleSchema } from '~/shared/stay-installments'

/**
 * A deposit belongs to the tenancy, so one live term carries it: what is asked for and every ledger entry, each still
 * naming the payment that brought it. Renewing moves both to the new term, and cancelling that renewal moves them back.
 */
const entriesMoved = (organizationId: string, from: string, to: string): BatchQuery => ({
  query: "UPDATE offline_payments SET booking_id = ? WHERE organization_id = ? AND booking_id = ? AND purpose LIKE 'deposit%'",
  params: [to, organizationId, from],
})

/** What renewing changes on the term it ends. The renewal's `stay.created` entry keeps it, so cancelling the renewal puts it back. */
const renewedTermSchema = z.object({
  check_out_date: z.string(), deposit_minor: z.number().int().nullable(), lease_end_confirmed_at: z.string().nullable(), rent_schedule: rentScheduleSchema.nullable(),
})
export type RenewedTerm = z.infer<typeof renewedTermSchema>
export const renewalEventKey = (renewalId: string) => `lease-renewal:${renewalId}`

/** The confirmed term a stay renewed, while nothing has renewed the stay itself. */
export function renewedLeaseQuery(organizationId: string, stayId: string): BatchQuery {
  return {
    query: `SELECT lease.id, lease.version, (SELECT json_extract(payload_json, '$.metadata.renewed_term') FROM activity_entries WHERE dedupe_key = ?) AS term
      FROM bookings renewal JOIN bookings lease ON lease.organization_id = renewal.organization_id AND lease.id = renewal.lease_renewal_of AND lease.status = 'confirmed'
      WHERE renewal.organization_id = ? AND renewal.id = ? AND NOT EXISTS (SELECT 1 FROM bookings later WHERE later.lease_renewal_of = renewal.id AND later.status <> 'cancelled')`,
    params: [renewalEventKey(stayId), organizationId, stayId],
  }
}

export function renewedLeaseFrom(row: unknown) {
  const lease = row as { id: string; version: number; term: string | null } | undefined
  if (!lease) return null
  if (lease.term === null) throw new Error(`The term renewed from ${lease.id} was not recorded`)
  return { id: lease.id, version: lease.version, term: renewedTermSchema.parse(JSON.parse(lease.term)) }
}

/** In the batch that saves the renewal, after its booking is written with the deposit it asks for. */
export function depositToRenewalQueries(organizationId: string, leaseId: string, renewalId: string, now: string): BatchQuery[] {
  return [
    entriesMoved(organizationId, leaseId, renewalId),
    { query: 'UPDATE bookings SET deposit_minor = NULL WHERE organization_id = ? AND id = ?', params: [organizationId, leaseId] },
    depositTaskQuery(organizationId, { sql: '?', params: [leaseId] }, now),
  ]
}

/** In the batch that cancels a renewal, after the term it renewed is put back: the deposit returns to that term. */
export function depositFromRenewalQueries(organizationId: string, renewalId: string, lease: { id: string; term: RenewedTerm }, now: string): BatchQuery[] {
  return [
    entriesMoved(organizationId, renewalId, lease.id),
    { query: 'UPDATE bookings SET deposit_minor = ? WHERE organization_id = ? AND id = ?', params: [lease.term.deposit_minor, organizationId, lease.id] },
    depositTaskQuery(organizationId, { sql: '?', params: [lease.id] }, now),
  ]
}
