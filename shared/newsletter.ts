import { z } from 'zod/mini'
import './zod'

/** The business's selected provider resources. Contacts and consent stay in Resend. */
export const newsletterSettingsSchema = z.object({
  domain_id: z.uuid(),
  segment_id: z.nullable(z.uuid()),
  topic_id: z.nullable(z.uuid()),
  from_email: z.email(),
  revision: z.uuid(),
})
export type NewsletterSettings = z.infer<typeof newsletterSettingsSchema>

export function readNewsletterSettings(value: unknown): NewsletterSettings | null {
  if (value === null || value === undefined) return null
  return newsletterSettingsSchema.parse(typeof value === 'string' ? JSON.parse(value) : value)
}
