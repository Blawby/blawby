import * as z from 'zod/mini'
import { catalogScreenDocumentSchema } from '../catalog-screen'

export const invitationScreenSchema = z.extend(catalogScreenDocumentSchema, {
  organization_name: z.optional(z.string()),
  verification: z.optional(z.object({
    lead: z.string(),
    sent: z.string(),
    code_label: z.string(),
    continue_label: z.string(),
    resend_label: z.string(),
    send_failed: z.string(),
    confirm_failed: z.string(),
  })),
  joined: z.optional(z.object({
    title: z.string(),
    link_label: z.string(),
    link_hint: z.string(),
    later_label: z.string(),
    join_failed: z.string(),
    decline_failed: z.string(),
    open_failed: z.string(),
  })),
})

export type InvitationScreen = z.infer<typeof invitationScreenSchema>
