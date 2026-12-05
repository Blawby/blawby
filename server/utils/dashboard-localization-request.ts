import { HTTPError } from 'nitro'
import type { TranslationField, TranslationTarget } from '~/server/utils/dashboard-localization'
import { isRecord } from '~/server/utils/type-guards'

const invalid = (message: string) => new HTTPError({ statusCode: 400, message, data: { code: 'INVALID_LOCALIZATION_REQUEST' } })

/** The record, language and fields a translation request names. */
export function translationTarget(organizationId: string, input: Record<string, unknown>): TranslationTarget {
  const { resource_type: resourceType, resource_id: resourceId, locale } = input
  if (typeof resourceType !== 'string' || typeof resourceId !== 'string' || typeof locale !== 'string' || !resourceType || !resourceId || !locale) throw invalid('A resource type, resource and language are required')
  const raw = typeof input.fields === 'string' ? JSON.parse(input.fields) as unknown : input.fields
  const fields = Array.isArray(raw) ? raw.filter((field): field is TranslationField => isRecord(field) && typeof field.key === 'string') : []
  return { organizationId, resourceType, resourceId, locale, fields }
}
