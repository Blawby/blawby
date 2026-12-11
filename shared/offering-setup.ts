import { z } from 'zod/mini'
import './zod'
import { validatedInternalPath } from '~/shared/auth/return-target'

export function isOfferingSetupPath(pathname: string) {
  return /^\/dashboard\/[^/]+\/(?:products\/(?:first-menu|first-experience)|first-practice-area(?:\/[^/]+)?)\/?$/.test(pathname)
}

export function offeringReturnTo(value: unknown, orgSlug: string) {
  const target = validatedInternalPath(value)
  if (!target) return undefined
  const pathname = target.split(/[?#]/, 1)[0]!
  const base = `/dashboard/${encodeURIComponent(orgSlug)}`
  if ((pathname !== base && !pathname.startsWith(`${base}/`)) || isOfferingSetupPath(pathname)) return undefined
  return target
}

export function withOfferingReturnTo(path: string, returnTo: string) {
  const url = new URL(path, 'https://blawby.internal')
  url.searchParams.set('return_to', returnTo)
  return `${url.pathname}${url.search}${url.hash}`
}

const choice = z.object({ value: z.string(), label: z.string(), detail: z.optional(z.string()), flag: z.optional(z.string()) })
const field = z.object({
  key: z.string(),
  label: z.string(),
  kind: z.enum(['text', 'textarea', 'choice', 'country', 'select', 'money', 'number', 'photo', 'date', 'time', 'timezone']),
  value: z.string(),
  choices: z.optional(z.array(choice)),
  optional: z.optional(z.boolean()),
  max_length: z.optional(z.int().check(z.positive())),
  symbol: z.optional(z.string()),
  min: z.optional(z.number()),
  max: z.optional(z.number()),
  min_date: z.optional(z.string()),
  placeholder: z.optional(z.string()),
  display_url: z.optional(z.string()),
})
const path = z.string().check(z.startsWith('/dashboard/'))
export const offeringSetupResponse = z.union([
  z.object({
    step: z.object({
      id: z.string(),
      title: z.string(),
      detail: z.optional(z.string()),
      position: z.int().check(z.positive()),
      total: z.int().check(z.positive()),
      fields: z.array(field),
      next_label: z.string(),
    }),
    revision: z.optional(z.string()),
    back_to: path,
    exit_to: path,
    back_label: z.string(),
    exit_label: z.string(),
  }),
  z.object({ to: path, guide: z.optional(z.literal(true)), product_id: z.optional(z.string()), location_id: z.optional(z.string()) }),
])
export const offeringSetupAnswer = z.strictObject({
  action: z.enum(['next', 'exit']),
  step: z.string().check(z.maxLength(64)),
  values: z.record(z.string(), z.string().check(z.maxLength(10_000))),
  revision: z.optional(z.string()),
})

export type OfferingSetupField = z.infer<typeof field>
export type OfferingSetupResponse = z.infer<typeof offeringSetupResponse>
export type OfferingSetupAnswer = z.infer<typeof offeringSetupAnswer>
