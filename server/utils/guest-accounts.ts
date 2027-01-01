import { bookingGuestSeat, leaseInviteRequestSql, linkGuestConversationSeats } from '~/server/domain/conversation-participants'
import { executeBatch, type BatchQuery, type DbClient } from '~/server/db'

/**
 * Moves everything an anonymous guest identity holds onto a named account:
 * the one move both Better Auth's anonymous link (same browser) and the
 * verified-email link below perform.
 */
export function anonymousLinkQueries(from: string, to: string, now: string): BatchQuery[] {
  return [
    // An opt-out on either identity survives the merge.
    {
      query: `INSERT INTO user_notification_preferences (user_id, category, email_enabled, whatsapp_enabled, push_enabled, updated_at)
        SELECT ?, category, email_enabled, whatsapp_enabled, push_enabled, ? FROM user_notification_preferences WHERE user_id = ?
        ON CONFLICT (user_id, category) DO UPDATE SET
          email_enabled = user_notification_preferences.email_enabled AND excluded.email_enabled,
          whatsapp_enabled = user_notification_preferences.whatsapp_enabled AND excluded.whatsapp_enabled,
          push_enabled = user_notification_preferences.push_enabled AND excluded.push_enabled,
          updated_at = excluded.updated_at`,
      params: [to, now, from],
    },
    { query: 'DELETE FROM user_notification_preferences WHERE user_id = ?', params: [from] },
    // Re-pointing who a record belongs to is not activity on it, so
    // updated_at — the version booking changes compare against — stays.
    ...['conversations', 'bookings', 'review_requests', 'reviews'].map(table => ({
      query: `UPDATE ${table} SET user_id = ? WHERE user_id = ?`,
      params: [to, from],
    })),
    ...['payments', 'payment_checkout_holds'].map(table => ({
      query: `UPDATE ${table} SET buyer_user_id = ? WHERE buyer_user_id = ?`,
      params: [to, from],
    })),
    { query: 'UPDATE payments SET claimed_user_id = ? WHERE claimed_user_id = ?', params: [to, from] },
    // What the guest wrote is the account's, and so is how far they read: where
    // both identities read one conversation, the account keeps its own position.
    { query: 'UPDATE messages SET author_user_id = ? WHERE author_user_id = ?', params: [to, from] },
    ...linkGuestConversationSeats(from, to),
    // A browser several signers used has one session, and an account is one signer of a lease: the one with its email, the one it already was,
    // or the one whose link was opened last. The others' links can be opened again.
    { query: `UPDATE conversation_guest_invites AS i SET accepted_user_id = NULL, accepted_at = NULL WHERE i.accepted_user_id IN (?, ?)
        AND i.id <> (SELECT own.id FROM messages lease, json_each(lease.payload_json, '$.signers') signer
          JOIN conversation_guest_invites own ON own.id = json_extract(signer.value, '$.invite_id') AND own.accepted_user_id IN (?, ?)
          WHERE lease.id = (${leaseInviteRequestSql})
          ORDER BY own.email = (SELECT lower(email) FROM user WHERE id = ? AND emailVerified = 1) DESC, own.accepted_user_id = ? DESC, own.accepted_at DESC LIMIT 1)`,
    params: [from, to, from, to, to, to] },
    // The invitation goes where its seat goes, so the signer keeps their place and canceling the lease still ends that seat.
    { query: 'UPDATE conversation_guest_invites SET accepted_user_id = ? WHERE accepted_user_id = ?', params: [to, from] },
    { query: 'UPDATE media_assets SET created_by_user_id = ? WHERE created_by_user_id = ?', params: [to, from] },
  ]
}

/** The account as SQL: an id, or a term a batch reads it by (the session's user). Its email is the verified one of a named account, or none. */
type AccountTerm = { user: BatchQuery; email: BatchQuery }

function accountTerm(user: string | BatchQuery, email?: string): AccountTerm {
  if (typeof user === 'string') return { user: { query: '?', params: [user] }, email: { query: '?', params: [email ?? null] } }
  return { user, email: { query: `(SELECT email FROM user WHERE id = ${user.query} AND "emailVerified" = 1 AND "isAnonymous" IS NOT 1)`, params: user.params ?? [] } }
}

function claimUnownedBookingsQueries({ user, email }: AccountTerm, now: string): BatchQuery[] {
  const scope = {
    query: `c.kind = 'booking' AND c.user_id IS NULL AND lower(c.payload_json ->> '$.guest.email') = lower(${email.query})
      AND EXISTS (SELECT 1 FROM bookings b WHERE b.organization_id = c.organization_id AND b.id = c.booking_id
        AND b.owner = 'app' AND (b.user_id IS NULL OR b.user_id = ${user.query}))`,
    params: [...email.params ?? [], ...user.params ?? []],
  }
  const claim = (table: string, column: string, key: string, from: 'id' | 'booking_id', qualifier = ''): BatchQuery => ({
    query: `UPDATE ${table} SET ${column} = ${user.query} WHERE ${column} IS NULL ${qualifier}
      AND (${key}, organization_id) IN (SELECT c.${from}, c.organization_id FROM conversations c WHERE ${scope.query})`,
    params: [...user.params ?? [], ...scope.params],
  })
  return [
    bookingGuestSeat(scope, user, now),
    claim('messages', 'author_user_id', 'conversation_id', 'id', "AND author_kind = 'guest'"),
    claim('review_requests', 'user_id', 'booking_id', 'booking_id'),
    claim('reviews', 'user_id', 'booking_id', 'booking_id', "AND source = 'direct'"),
    claim('bookings', 'user_id', 'id', 'booking_id'),
    { query: `UPDATE conversations AS c SET user_id = ${user.query} WHERE ${scope.query}`, params: [...user.params ?? [], ...scope.params] },
  ]
}

/**
 * A guest books on a business's own site, on its host, as an anonymous user;
 * the account lives on the platform. Whoever controls a verified inbox already
 * received every confirmation and manage link sent to it, so the anonymous
 * identities whose requests were all made with that email join the account
 * signed in with it. One that used other emails too (a shared device) is
 * nobody's in particular and stays where it is. The identity itself stays too:
 * its cookie still names it on that business's site, and what it books next
 * joins the account at the next sign-in.
 */
/** Links the account's guest identities and bookings, then reads `after` in the same round trip, again only when an identity moved. */
export async function linkGuestIdentitiesByVerifiedEmail(db: DbClient, user: { id: string; email: string; emailVerified: boolean; isAnonymous?: boolean | null }, after: BatchQuery[] = []): Promise<D1Result[]> {
  if (!user.emailVerified || user.isAnonymous) return after.length ? await executeBatch(db, after, { operation: 'read after guest link' }) : []
  const link = prepareGuestIdentityLink(user.id, user.email)
  const rows = await executeBatch(db, [...link.queries, ...after], { operation: 'verified-email-booking-claim' })
  return await link.finish(db, user.id, rows.slice(0, link.queries.length), after) ?? rows.slice(link.queries.length)
}

/**
 * The verified-email link as statements a batch carries ahead of its reads: the anonymous identities to join, then the claims. The account is an id
 * with its verified email, or the session's user as SQL, whose email counts only when verified. `finish` joins each identity found and reads `after`
 * again only when one moved (null: the batch's own reads stand).
 */
export function prepareGuestIdentityLink(user: string | BatchQuery, email?: string) {
  const term = accountTerm(user, email)
  const now = new Date().toISOString()
  const identities: BatchQuery = { query: `
    SELECT DISTINCT r.user_id FROM conversations r JOIN user u ON u.id = r.user_id AND u."isAnonymous" = 1
    WHERE lower(r.payload_json ->> '$.guest.email') = lower(${term.email.query})
      AND NOT EXISTS (SELECT 1 FROM conversations other WHERE other.user_id = r.user_id AND lower(other.payload_json ->> '$.guest.email') IS NOT lower(${term.email.query}))`,
  params: [...term.email.params ?? [], ...term.email.params ?? []] }
  return {
    queries: [identities, ...claimUnownedBookingsQueries(term, now)],
    async finish(db: DbClient, userId: string, [found]: D1Result[], after: BatchQuery[]): Promise<D1Result[] | null> {
      const anonymous = found!.results as { user_id: string }[]
      for (const { user_id: from } of anonymous) await executeBatch(db, anonymousLinkQueries(from, userId, now), { operation: 'verified-email-guest-link' })
      return anonymous.length && after.length ? await executeBatch(db, after, { operation: 'read after guest link' }) : null
    },
  }
}
