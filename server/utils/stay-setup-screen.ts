import { HTTPError, type H3Event } from 'nitro'
import { stayAccessFor } from '~/server/domain/stays'
import { dashboardOrganizationRequired, dashboardOrgQueryParam, readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { firstHomeSetupPath } from '~/server/utils/dashboard-links'
import { BATCH_VIEWER, memberAccessPrincipal } from '~/server/utils/member-access'
import { prepareStayHomeSetup } from '~/server/utils/stay-home-setup-draft'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'
import { STAY_SETUP_DESCRIPTION_LIMIT } from '~/shared/stay-home-setup'
import { listPhoneCountries } from '~/utils/phone'
import { TIMEZONE_OPTIONS, timezoneLabel } from '~/utils/timezone'

/** The home setup guide as the server reads it: its steps, the saved draft and the address the workspace started with. */
export async function readStayHomeSetupFlow(event: H3Event) {
  const plan = prepareStayHomeSetup(BATCH_VIEWER)
  const { env, organization, rows } = await readDashboardMemberResources(event, { slug: dashboardOrgQueryParam(event) ?? (() => { throw dashboardOrganizationRequired() })() }, plan.queries)
  if (!(await stayAccessFor(memberAccessPrincipal(organization, { env, event }))).manage) throw new HTTPError({ statusCode: 403, message: 'Only managers can add a home' })
  return { flow: plan.read(rows), organization }
}

const MAP_STYLE = 'https://tiles.openfreemap.org/styles/bright'

/** The home setup guide as one form in steps: the answers go under `answers`, each step is checked by the server before the next opens. */
export async function readStayHomeSetupScreen(event: H3Event): Promise<CatalogScreenDocument> {
  const { flow, organization } = await readStayHomeSetupFlow(event)
  const draft = flow.draft
  const answers: Record<string, string | number> = { ...(draft?.answers ?? flow.defaults) }
  const key = (name: string) => `answers.${name}`
  const text = (name: string, label: string, extra: Partial<CatalogField> = {}): CatalogField => ({ key: key(name), label, kind: 'text', value: String(answers[name] ?? ''), trim: true, ...extra })
  const number = (name: string, label: string, min: number, max: number, extra: Partial<CatalogField> = {}): CatalogField => ({ key: key(name), label, kind: 'number', value: String(answers[name] ?? min), min, max, ...extra })
  const toggle = (name: string, label: string, extra: Partial<CatalogField> = {}): CatalogField => ({ key: key(name), label, kind: 'toggle', value: String(answers[name] === 1), ...extra })
  const when = (name: string) => ({ visible_when: [{ field: key(name), values: ['true'] }] })
  const upload = { path: `/api/editor/organizations/${encodeURIComponent(organization.id)}/media/upload`, field: 'image' as const, accept: 'image' as const, max_bytes: 20 * 1024 * 1024, choose_label: 'Add photos', replace_label: 'Add more photos', remove_label: 'Remove photo' }
  const pin = (interactive: boolean, extra: Partial<NonNullable<CatalogField['pin']>> = {}): CatalogField['pin'] => ({ target: 'answers', interactive, city_key: key('city'), region_key: key('state'), country_key: key('country'), style_url: MAP_STYLE,
    move_label: 'Map. Move it to place the pin.', loading_label: 'Loading map…', failed_label: 'The map could not load.', ...extra })
  const pinValue = typeof answers.latitude === 'number' && typeof answers.longitude === 'number' ? JSON.stringify({ latitude: answers.latitude, longitude: answers.longitude }) : ''
  const clears = [key('latitude'), key('longitude'), key('timezone')]
  const fields: CatalogField[] = []
  const steps: NonNullable<CatalogScreenDocument['steps']> = []
  for (const step of flow.steps) {
    const own: CatalogField[] = []
    switch (step.id) {
      case 'address-search':
        own.push({ key: key('address_query'), label: step.title, kind: 'place', value: String(answers.address_query ?? ''), optional: true, placeholder: step.search_placeholder,
          place: { autocomplete_path: '/api/dashboard/google-places/autocomplete', details_path: '/api/dashboard/google-places/details', purpose: 'address', min_length: 3, attribution: 'Google Maps',
            empty_label: 'No matching places on Google Maps', no_address_label: 'This result has no street address. Choose another result or enter it yourself.',
            targets: { country: key('country'), address: key('address'), city: key('city'), state: key('state'), zip_code: key('zip_code'), timezone: key('timezone') } } })
        break
      case 'address':
        own.push({ key: key('country'), label: step.fields[0]!.label, kind: 'select', value: String(answers.country ?? ''), clears, choices: listPhoneCountries().map(({ code, name }) => ({ value: code, label: name })) },
          ...step.fields.slice(1, 5).map(field => text(field.key, field.label, { ...(field.required ? {} : { optional: true }), clears })),
          { key: key('timezone'), label: step.fields[5]!.label, kind: 'select', value: String(answers.timezone ?? ''), choices: [...new Set([String(answers.timezone ?? ''), ...TIMEZONE_OPTIONS])].filter(Boolean).map(value => ({ value, label: timezoneLabel(value) })) })
        break
      case 'property':
        own.push({ key: key('property_type'), label: step.title, kind: 'radio', value: String(answers.property_type ?? ''), choices: step.choices.map(choice => ({ value: choice.value, label: choice.label, icon: choice.icon })) })
        break
      case 'access':
        own.push({ key: key('listing_type'), label: step.title, kind: 'radio', value: String(answers.listing_type ?? ''), choices: step.choices.map(choice => ({ value: choice.value, label: choice.label, description: choice.detail, icon: choice.icon })) })
        break
      case 'pin':
        own.push({ key: 'pin', label: step.title, kind: 'pin', value: pinValue, optional: true, omit_empty: true, pin: pin(true) })
        break
      case 'visibility':
        own.push({ key: key('stay_map_sharing'), label: step.title, kind: 'radio', value: String(answers.stay_map_sharing ?? 'general'), choices: [
          { value: 'general', label: 'Show the general area', description: 'Guests see an area around your home until they book.' },
          { value: 'specific', label: 'Show the specific location', description: 'Guests see the pin you placed.' }] },
        { key: 'preview.pin', label: step.title, kind: 'pin', value: '', display_only: true, optional: true, pin: pin(false, { source: 'pin', approximate_when: { field: key('stay_map_sharing'), value: 'general' } }) })
        break
      case 'rooms':
        own.push(...step.counts.map(count => number(count.key, count.label, count.min, Math.min(count.max, 9999))))
        break
      case 'amenities':
        own.push({ key: key('amenities'), label: step.title, kind: 'tags', value: '', values: draft?.amenities ?? [], optional: true, placeholder: 'Search amenities',
          choices: step.groups.flatMap(group => group.choices.map(choice => ({ value: choice.value, label: choice.label, group: group.label, icon: choice.icon }))) })
        break
      case 'photos':
        own.push({ key: key('photo_ids'), label: 'Photo', kind: 'photos', value: '', optional: true, values: draft?.photos.map(photo => photo.asset_id) ?? [], max_items: step.max_photos, upload,
          display_urls: Object.fromEntries((draft?.photos ?? []).map(photo => [photo.asset_id, photo.public_url])) })
        break
      case 'title':
        own.push(text('name', step.name_label, { max_length: step.max_length }))
        break
      case 'highlights':
        own.push(...step.choices.map(choice => toggle(choice.value, choice.label)))
        break
      case 'description':
        own.push({ key: key('description'), label: step.name_label, kind: 'textarea', value: String(answers.description ?? ''), optional: true, trim: true, max_length: STAY_SETUP_DESCRIPTION_LIMIT })
        break
      case 'booking':
        own.push(...step.counts.map(count => number(count.key, count.label, count.min, count.max)))
        break
      case 'pricing':
        own.push(text('base_price', `${step.fields[0]!.label} (${step.currency_symbol})`, { hint: step.currency }),
          number('weekend_adjustment', step.fields[1]!.label, step.counts[0]!.min, step.counts[0]!.max, { optional: true, omit_empty: true, value: String(answers.weekend_adjustment ?? ''), hint: `${step.fields[1]!.detail ?? ''} %`.trim() }))
        break
      case 'discounts':
        for (const choice of step.choices) {
          const count = step.counts.find(entry => entry.key === choice.value)!
          own.push(toggle(`${choice.value}_enabled`, choice.label, { hint: choice.detail }), number(choice.value, `${choice.label} %`, count.min, count.max, { value: String(answers[choice.value] ?? choice.suggested_percent), ...when(`${choice.value}_enabled`) }))
        }
        break
      case 'disclosures':
        for (const field of step.fields) own.push(toggle(field.key, field.label), text(field.detail_key, `${field.label}: details`, { max_length: step.max_length, ...when(field.key) }))
        break
    }
    fields.push(...own)
    steps.push({ id: step.id, title: step.title, ...('detail' in step && step.detail ? { detail: step.detail } : {}), next_label: step.action, fields: own.map(field => field.key),
      ...(step.id === 'highlights' ? { apply: { response_key: 'suggested_description', field: key('description') } } : {}) })
  }
  const base = { ...(draft ? { revision: draft.revision, idempotency_key: draft.idempotency_key } : {}) }
  return { title: steps[0]!.title, presentation: dashboardPresentation, rows: [], fields, steps, ...(draft ? { active_step: draft.step } : {}), save_label: 'Finish', back_step_label: flow.back_label,
    back_to: firstHomeSetupPath(organization.slug),
    commit: { kind: 'submit_request', path: `/api/dashboard/stay-homes/setup?org=${encodeURIComponent(organization.slug)}`, method: 'POST', step_key: 'step', next_key: 'next', return_key: 'to', ...(draft ? {} : { idempotency_key: 'idempotency_key' }),
      base, exit: { label: flow.exit_label, base: { action: 'exit' } } } }
}
