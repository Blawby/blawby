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

/** The fields the canonical newsletter settings screen consumes. */
export const newsletterScreenSchema = z.object({
  plan: z.string(),
  can_configure: z.boolean(),
  enabled: z.boolean(),
  platform: z.boolean(),
  contacts: z.number().int().nonnegative().nullable(),
  settings: newsletterSettingsSchema.nullable(),
  domain: z.object({
    name: z.string(), status: z.string(),
    records: z.array(z.object({ type: z.string(), name: z.string(), value: z.string(), status: z.string(), ttl: z.string(), priority: z.number().optional() })),
  }).nullable(),
})
export type NewsletterScreen = z.infer<typeof newsletterScreenSchema>
