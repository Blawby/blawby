import { offeringReturnTo } from '~/shared/offering-setup'
import { photoUpload } from '~/server/utils/media-mime'
import { HTTPError, type H3Event } from 'nitro'
import { requireManager, stayAccessFor } from '~/server/domain/stays'
import { dashboardOrganizationRequired, dashboardOrgQueryParam, readMemberPane, type MemberPane, type MemberResources } from '~/server/utils/dashboard-context'
import { firstHomeSetupPath } from '~/server/utils/dashboard-links'
import { BATCH_VIEWER, memberAccessPrincipal } from '~/server/utils/member-access'
import { prepareStayHomeSetup, SETUP_DISCOUNTS } from '~/server/utils/stay-home-setup-draft'
import { applicationLocale } from '~/server/utils/localization'
import { platformText } from '~/shared/platform-locales'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'
import { STAY_SETUP_DESCRIPTION_LIMIT } from '~/shared/stay-home-setup'
import { addressFields } from '~/server/utils/address-fields'
import { MAP_STYLE } from '~/utils/location-map'
import { timezoneLabel } from '~/utils/timezone'
import { TIMEZONE_OPTIONS } from '~/utils/timezone-options'

function prepareStayHomeSetupFlow(event: H3Event) {
  const plan = prepareStayHomeSetup(BATCH_VIEWER, applicationLocale(event))
  return { statements: plan.queries, async read({ env, organization, rows }: MemberResources) {
    const principal = memberAccessPrincipal(organization, { env, event })
    requireManager(await stayAccessFor(principal))
    return { ...plan.read(rows), organization }
  } }
}

/** The home setup guide as the server reads it: its steps, the saved draft and the address the workspace started with. */
export async function readStayHomeSetupFlow(event: H3Event) {
  const slug = dashboardOrgQueryParam(event)
  if (!slug) throw dashboardOrganizationRequired()
  return readMemberPane(event, { slug, ...prepareStayHomeSetupFlow(event) })
}

export function stayHomeSetupPane(event: H3Event, slug: string): MemberPane<CatalogScreenDocument> {
  const plan = prepareStayHomeSetupFlow(event)
  return { slug, statements: plan.statements, read: async resources => stayHomeSetupDocument(event, await plan.read(resources)) }
}

export async function readStayHomeSetupScreen(event: H3Event): Promise<CatalogScreenDocument> {
  return stayHomeSetupDocument(event, await readStayHomeSetupFlow(event))
}

/** The home setup guide as one form in steps: the answers go under `answers`, each step is checked by the server before the next opens. */
function stayHomeSetupDocument(event: H3Event, { flow, address, organization }: Awaited<ReturnType<typeof readStayHomeSetupFlow>>): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const draft = flow.draft
  const currency = flow.steps.find(step => step.id === 'pricing')!.currency
  const defaults = { ...flow.defaults, ...address, timezone: flow.defaults.timezone! }
  const answers: Record<string, string | number> = { ...(draft?.answers ?? defaults) }
  const key = (name: string) => `answers.${name}`
  const text = (name: string, label: string, extra: Partial<CatalogField> = {}): CatalogField => ({ key: key(name), label, kind: 'text', value: String(answers[name] ?? ''), trim: true, ...extra })
  const number = (name: string, label: string, min: number, max: number, extra: Partial<CatalogField> = {}): CatalogField => ({ key: key(name), label, kind: 'number', value: String(answers[name] ?? min), min, max, ...extra })
  const toggle = (name: string, label: string, extra: Partial<CatalogField> = {}): CatalogField => ({ key: key(name), label, kind: 'toggle', value: String(answers[name] === 1), ...extra })
  const when = (name: string) => ({ visible_when: [{ field: key(name), values: ['true'] }] })
  const upload = photoUpload(locale, organization.id, { cover: true })
  const pin = (interactive: boolean, extra: Partial<NonNullable<CatalogField['pin']>> = {}): CatalogField['pin'] => ({ target: 'answers', interactive, city_key: key('city'), region_key: key('state'), country_key: key('country'), style_url: MAP_STYLE,
    move_label: t('map_move_it_to_place_the_pin'), loading_label: t('loading_map'), failed_label: t('the_map_could_not_load'), lookup_failed_label: t('could_not_locate_the_town'), ...extra })
  const pinValue = typeof answers.latitude === 'number' && typeof answers.longitude === 'number' ? JSON.stringify({ latitude: answers.latitude, longitude: answers.longitude }) : ''
  const fields: CatalogField[] = []
  const steps: NonNullable<CatalogScreenDocument['steps']> = []
  const stages = ['property', 'amenities', 'booking']
  // The released apps search for the address on one step and confirm it on the next; here one step holds both, as Airbnb's.
  const shown = flow.steps.flatMap(step => step.id === 'address-search' ? [] : [step.id === 'address' ? { ...step, title: t('address') } : step])
  for (const step of shown) {
    const stage = stages.indexOf(step.id)
    const own: CatalogField[] = []
    switch (step.id) {
      case 'address':
        own.push(...addressFields(locale, {
          keys: { country: key('country'), line: at => key(at ? 'address_line_2' : 'address'), sublocality: key('sublocality'), city: key('city'), region: key('state'), postal_code: key('zip_code') },
          value: { country: String(answers.country ?? ''), lines: [String(answers.address ?? ''), String(answers.address_line_2 ?? '')], sublocality: answers.sublocality === undefined ? null : String(answers.sublocality),
            city: String(answers.city ?? ''), region: String(answers.state ?? ''), postal_code: String(answers.zip_code ?? '') },
          required: ['street_address', 'city'], confirm: true, targets: { pin: 'pin', timezone: key('timezone') },
          clears: part => part === 'address_line_2' ? [] : ['pin', ...(part === 'country' || part === 'region' ? [key('timezone')] : [])],
          search: { key: key('address_query'), value: String(answers.address_query ?? ''), display_only: undefined },
          followed_by: [{ key: key('timezone'), label: t('time_zone'), kind: 'select', value: String(answers.timezone ?? ''),
            choices: [...new Set([String(answers.timezone ?? ''), ...TIMEZONE_OPTIONS])].filter(Boolean).map(value => ({ value, label: timezoneLabel(value) })) }],
        }))
        break
      case 'property':
        own.push({ key: key('property_type'), label: step.title, kind: 'radio', choice_layout: 'tiles', value: String(answers.property_type ?? ''), choices: step.choices.map(choice => ({ value: choice.value, label: choice.label, icon: choice.icon })) })
        break
      case 'access':
        own.push({ key: key('listing_type'), label: step.title, kind: 'radio', value: String(answers.listing_type ?? ''), choices: step.choices.map(choice => ({ value: choice.value, label: choice.label, description: choice.detail, icon: choice.icon })) })
        break
      case 'pin':
        own.push({ key: 'pin', label: step.title, kind: 'pin', value: pinValue, optional: true, omit_empty: true, pin: pin(true, { address_keys: [key('address'), key('city'), key('state'), key('zip_code'), key('country')], instruction: t('map_move_it_to_place_the_pin') }) })
        break
      case 'visibility':
        own.push({ key: 'preview.pin', label: step.title, kind: 'pin', value: '', display_only: true, optional: true, pin: pin(false, { source: 'pin', approximate_when: { field: key('stay_map_sharing'), value: 'general' } }) },
          { key: key('stay_map_sharing'), label: step.title, kind: 'radio', choice_layout: 'switch', value: String(answers.stay_map_sharing ?? 'general'), choices: [
            { value: 'general', label: t('show_the_general_area') },
            { value: 'specific', label: t('show_the_specific_location'), description: t('guests_see_the_pin_you_placed') }] })
        break
      case 'rooms':
        own.push(...step.counts.map(count => number(count.key, count.label, count.min, Math.min(count.max, 9999))))
        break
      case 'amenities':
        own.push({ key: key('amenities'), label: step.title, kind: 'tags', value: '', values: draft?.amenities ?? [], optional: true, placeholder: t('search_amenities'), all_label: t('all'), empty_label: t('no_amenities_found'),
          choices: step.groups.flatMap(group => group.choices.map(choice => ({ value: choice.value, label: choice.label, group: group.label, icon: choice.icon }))) })
        break
      case 'photos':
        own.push({ key: key('photo_ids'), label: t('photo'), kind: 'photos', value: '', values: draft?.photos.map(photo => photo.asset_id) ?? [], min_items: step.min_photos, max_items: step.max_photos, upload,
          display_urls: Object.fromEntries((draft?.photos ?? []).map(photo => [photo.asset_id, photo.public_url])) })
        break
      case 'title':
        own.push(text('name', step.name_label, { max_length: step.max_length, text_editor: { counted: true } }))
        break
      case 'highlights':
        own.push(...step.choices.map(choice => toggle(choice.value, choice.label, { inline_toggle: true, selection_group: { id: step.id, max: step.max_selections, icon: choice.icon! } })))
        break
      case 'description':
        own.push({ key: key('description'), label: step.name_label, kind: 'textarea', value: String(answers.description ?? ''), optional: true, trim: true, max_length: STAY_SETUP_DESCRIPTION_LIMIT, text_editor: { counted: true } })
        break
      case 'booking': {
        own.push(...step.counts.map(count => number(count.key, count.label, count.min, count.max, { figure: { step: count.step } })))
        own.push({ key: key('confirmation_mode'), label: t('pick_your_booking_settings'), kind: 'radio',
          value: String(answers.confirmation_mode ?? flow.defaults.confirmation_mode),
          choices: step.choices.map(choice => ({ value: choice.value, label: choice.label, description: choice.detail, icon: choice.icon })) })
        break
      }
      case 'pricing':
        own.push(text('base_price', step.fields[0]!.label, { suffix: step.currency, figure: { money: { currency: step.currency, locale } } }),
          number('weekend_adjustment', step.fields[1]!.label, step.counts[0]!.min, step.counts[0]!.max, { optional: true, omit_empty: true, value: String(answers.weekend_adjustment ?? ''), suffix: '%',
            hint: t('friday_and_saturday_nights'), figure: { signed_percent: true, range: { min: step.counts[0]!.min, max: step.counts[0]!.max, step: step.counts[0]!.step, initial: 0 },
              consequence: { label: t('value_1_for_value_2', { value_1: '{amount}', value_2: t('friday_and_saturday_nights') }), locale, currency: step.currency, base_field: key('base_price'), nights: 1 } } }))
        break
      case 'discounts':
        for (const choice of step.choices) {
          const count = step.counts.find(entry => entry.key === choice.value)!
          const rule = SETUP_DISCOUNTS[choice.value as keyof typeof SETUP_DISCOUNTS]
          const nights = rule.rule_type === 'STAYED_AT_LEAST_X_DAYS' ? rule.threshold_one : 1
          own.push(toggle(`${choice.value}_enabled`, choice.label, { hint: choice.detail, inline_toggle: true, percent_card: { field: key(choice.value) } }), number(choice.value, `${choice.label} %`, count.min, count.max, {
            value: String(answers[choice.value] ?? choice.suggested_percent), suffix: '%',
            figure: { range: { min: count.min, max: count.max, step: count.step }, consequence: {
              label: nights === 1 ? t('value_1_per_night', { value_1: '{amount}' }) : t('stay_setup_discount_estimate', { value_1: '{amount}', value_2: nights }),
              locale, currency, base_field: key('base_price'), nights, discount: true,
            } },
            ...when(`${choice.value}_enabled`),
          }))
        }
        break
      case 'disclosures':
        for (const field of step.fields) own.push(toggle(field.key, field.label), text(field.detail_key, t('value_1_details', { value_1: field.label }), { max_length: step.max_length, ...when(field.key) }))
        break
    }
    fields.push(...own)
    steps.push({ id: step.id, title: step.title, progress: t('step_value_1_of_value_2', { value_1: steps.length + 1, value_2: shown.length }), ...('detail' in step && step.detail ? { detail: step.detail } : {}), ...(steps.length > 0 && { back_label: t('back') }), next_label: step.action, fields: own.map(field => field.key),
      ...(stage >= 0 ? { introduction: { progress: { label: t('step_value_1_of_value_2', { value_1: stage + 1, value_2: stages.length }), position: stage, total: stages.length, segmented: true }, title: t(`setup_stage_${step.id}`), detail: t(`setup_stage_${step.id}_detail`), image: `/images/empty-states/${step.id === 'property' ? 'homes' : step.id === 'amenities' ? 'photos' : 'tasks'}.webp` } } : {}),
      ...(step.id === 'highlights' ? { apply: { response_key: 'suggested_description', field: key('description') } } : {}) })
  }
  const requestedReturn = event.url.searchParams.get('return_to')
  const destination = offeringReturnTo(requestedReturn, organization.slug)
  if (requestedReturn !== null && !destination) throw new HTTPError({ statusCode: 400, message: 'Choose a return destination in this business' })
  const returnTo = destination ?? firstHomeSetupPath(organization.slug)
  const base = { return_to: returnTo, after_setup: 'next', ...(draft ? { revision: draft.revision, idempotency_key: draft.idempotency_key } : {}) }
  return { title: steps[0]!.title, presentation: dashboardPresentation, rows: [], fields, steps, ...(draft ? { active_step: draft.step === 'address-search' ? 'address' : draft.step } : {}),
    save_label: t('finish'), back_step_label: t('back'), setup_progress_label: t('setup_progress'),
    back_to: returnTo,
    commit: { kind: 'submit_request', path: `/api/dashboard/stay-homes/setup?org=${encodeURIComponent(organization.slug)}`, method: 'POST', step_key: 'step', next_key: 'next', return_key: 'to', next_failed_label: t('the_server_did_not_return_a_setup_destination'), ...(draft ? {} : { idempotency_key: 'idempotency_key' }),
      base, exit: { label: t('save_and_exit'), base: { action: 'exit' }, empty: { field: 'answers', label: t('save_and_exit'), defaults: { ...Object.fromEntries(fields.filter(field => field.key.startsWith('answers.')).map(field => [field.key.slice(8), field.value])), ...defaults } } } } }
}
