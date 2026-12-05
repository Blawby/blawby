import { z } from 'zod'

/** The business's selected provider resources. Contacts and consent stay in Resend. */
export const newsletterSettingsSchema = z.object({
  domain_id: z.string().uuid(),
  segment_id: z.string().uuid().nullable(),
  topic_id: z.string().uuid().nullable(),
  from_email: z.string().email(),
  revision: z.string().uuid(),
})
export type NewsletterSettings = z.infer<typeof newsletterSettingsSchema>

export function readNewsletterSettings(value: unknown): NewsletterSettings | null {
  if (value === null || value === undefined) return null
  return newsletterSettingsSchema.parse(typeof value === 'string' ? JSON.parse(value) : value)
}
