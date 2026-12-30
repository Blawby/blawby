import { uploadLimit, MAX_IMAGE_BYTES } from '~/server/utils/media-mime'
import type { H3Event } from 'nitro'
import { addressFields } from '~/server/utils/address-fields'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { offeringSetupPane, type OfferingSetupResult } from '~/server/utils/offering-setup-flow'
import { applicationLocale } from '~/server/utils/localization'
import { platformText } from '~/shared/platform-locales'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'
import type { OfferingSetupField } from '~/shared/offering-setup'

const kinds = { text: 'text', textarea: 'textarea', money: 'text', number: 'text', date: 'date', time: 'time', choice: 'radio', country: 'select', select: 'select', timezone: 'select', photo: 'upload' } as const

/** One step of a first-offering guide as a form: its answers post under `values`, and the server names the next step. */
export function offeringSetupScreenPane(event: H3Event, slug: string, query: Record<string, unknown>): MemberPane<CatalogScreenDocument> {
  const pane = offeringSetupPane(event, slug, query)
  return { ...pane, read: async resources => offeringSetupDocument(event, query, await pane.read(resources)) }
}

function offeringSetupDocument(event: H3Event, query: Record<string, unknown>, { response, organization }: OfferingSetupResult): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const empty = { title: '', presentation: dashboardPresentation, rows: [], fields: [] }
  if ('to' in response) return { ...empty, redirect_to: response.to }
  const { step } = response
  const address = step.fields.some(field => field.kind === 'country')
  const textOnly = step.fields.length === 1 && (step.fields[0]?.kind === 'text' || step.fields[0]?.kind === 'textarea')
  const upload = { path: `/api/editor/organizations/${encodeURIComponent(organization.id)}/media/upload`, field: 'image' as const, accept: 'image' as const, ...uploadLimit(locale, MAX_IMAGE_BYTES), choose_label: t('add_a_photo'), replace_label: t('change_photo'), remove_label: t('remove_photo') }
  const field = (source: OfferingSetupField): CatalogField => ({
    key: `values.${source.key}`, label: source.label, kind: kinds[source.kind], value: source.value, trim: true,
    ...(source.optional ? { optional: true } : {}), ...(source.max_length ? { max_length: source.max_length } : {}),
    ...(source.placeholder ? { placeholder: source.placeholder } : {}),
    ...(textOnly ? { text_editor: {} } : {}),
    ...(source.kind === 'money' ? { suffix: organization.default_currency, placeholder: t('not_set'), min: source.min, figure: { money: { locale, currency: organization.default_currency } } }
      : source.kind === 'number' ? { figure: {} } : {}),
    ...(source.choices ? { choices: source.choices.map(choice => ({ value: choice.value, label: choice.label, ...(choice.detail ? { description: choice.detail } : {}) })) } : {}),
    ...(source.kind === 'photo' ? { upload, display_url: source.display_url ?? null } : {}),
    // A first session's date opens on the place's today, the earliest date the step takes.
    ...(source.kind === 'date' ? { today: source.min_date } : {}),
  })
  const scope = Object.fromEntries(Object.entries(query).filter(([key, value]) => ['org', 'location_id', 'product_id', 'return_to'].includes(key) && typeof value === 'string'))
  const answer = (name: string) => step.fields.find(source => source.key === name)?.value
  const fields = address ? addressFields(locale, {
    keys: { country: 'values.country', line: at => at ? 'values.address_line_2' : 'values.street_address', sublocality: 'values.sublocality', city: 'values.city', region: 'values.region', postal_code: 'values.postal_code' },
    value: { country: answer('country'), lines: [answer('street_address') ?? '', answer('address_line_2') ?? ''], sublocality: answer('sublocality'), city: answer('city'), region: answer('region'), postal_code: answer('postal_code') },
    required: ['street_address', 'city'], confirm: true,
  }) : step.fields.map(field)
  return { ...empty, title: step.title, fields, setup_progress_label: t('setup_progress'),
    setup_step: { id: step.id, title: step.title, detail: step.detail, position: step.position, total: step.total,
      progress: t('step_value_1_of_value_2', { value_1: step.position, value_2: step.total }), fields: fields.map(item => item.key) },
    save_label: step.next_label, back_to: response.back_to, back_label: response.back_label,
    commit: { kind: 'submit_request', path: `/api/dashboard/onboarding/offering?${new URLSearchParams({ ...scope, step: step.id })}`, method: 'POST', return_key: 'to',
      base: { action: 'next', step: step.id, ...(response.revision ? { revision: response.revision } : {}) },
      exit: { label: response.exit_label, base: { action: 'exit', step: step.id, ...(response.revision ? { revision: response.revision } : {}) } } } }
}
