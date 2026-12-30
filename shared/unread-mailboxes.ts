import { z } from 'zod/mini'
import './zod'

export const unreadMailboxesSchema = z.object({
  account_has_unread: z.boolean(),
  organizations: z.array(z.object({ organization_id: z.string().check(z.minLength(1)), has_unread: z.boolean() })),
  badge_count: z.int().check(z.nonnegative()),
})
export type UnreadMailboxes = z.infer<typeof unreadMailboxesSchema>
