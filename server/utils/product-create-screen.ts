import { uploadLimit } from '~/server/utils/media-mime'
import type { H3Event } from 'nitro'
import { prepareOrganizationLocations, type MemberPane, type MemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { prepareMemberSchedulingList } from '~/server/domain/member-scheduling'
import { PRODUCT_KINDS } from '~/shared/product-kinds'
import { PRODUCT_KIND_ICONS, productKindLabels } from '~/shared/product-details'
import { NEW_HOME_CANCELLATION_POLICIES } from '~/shared/stay-listing'
import { MAX_STAY_NIGHTS } from '~/shared/bookings'
import { PRODUCT_LIMITS } from '~/shared/product-limits'
import { currencyFractionDigits, isCurrencyCode } from '~/shared/currencies'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { productCreatePath, type CatalogField, type CatalogScreenDocument } from '~/shared/catalog-screen'
import { formatPostalAddress } from '~/utils/postal-address'

/** The form that creates a product: its kind (unless the caller named one), the facts that kind cannot be created without, and an optional first photo. */
/** The new-product form as a pane: the dashboard page's batch carries its team and places. */
export function productCreatePane(event: H3Event, slug: string, query: Record<string, unknown>): MemberPane<CatalogScreenDocument> {
  const members = prepareMemberSchedulingList({ sql: BATCH_VIEWER.organization }, BATCH_VIEWER)
  const locationPlan = prepareOrganizationLocations(BATCH_VIEWER)
  return { slug, statements: [...members.queries, ...locationPlan.queries], read: async ({ organization, rows }) => productCreateDocument(event, slug, query, organization, rows, members, locationPlan) }
}

function productCreateDocument(event: H3Event, slug: string, query: Record<string, unknown>, organization: MemberResources['organization'], rows: MemberResources['rows'],
  members: ReturnType<typeof prepareMemberSchedulingList>, locationPlan: ReturnType<typeof prepareOrganizationLocations>): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string) => platformText(locale, `cms.${key}`)
  const fixed = PRODUCT_KINDS.find(kind => kind === query.kind) ?? null
  const people = members.read(rows.slice(0, members.queries.length)).members
  const placeId = typeof query.location_id === 'string' && query.location_id !== 'online' ? query.location_id : null
  const collectionId = typeof query.collection_id === 'string' ? query.collection_id : null
  const org = encodeURIComponent(organization.id)
  const currency = organization.default_currency
  if (!isCurrencyCode(currency)) throw new Error('Unsupported organization currency')
  const minorDigits = currencyFractionDigits(currency)
  const when = (kinds: readonly string[]) => fixed ? {} : { visible_when: [{ field: 'kind', values: [...kinds] }] }
  const descriptionLabel = (kind: string) => kind === 'experience' ? t('what_you_ll_do') : kind === 'service' ? t('short_description') : t('description')
  const names = {
    dish: ['new_catalog_dish', 'create_catalog_dish'],
    experience: ['new_catalog_experience', 'create_catalog_experience'],
    service: ['new_practice_area', 'create_practice_area'],
    stay: ['new_catalog_listing', 'create_catalog_listing'],
    table: ['new_catalog_table', 'create_catalog_table'],
    item: ['new_catalog_product', 'create_catalog_product'],
  } as const
  const kindNames = (kind: keyof typeof names) => ({
    title: t(names[kind][0]), save_label: t(names[kind][1]),
    labels: { description: descriptionLabel(kind), name: t(kind === 'stay' ? 'listing_title' : 'name'), unit_amount: t(kind === 'service' ? 'consultation_price' : 'price') },
  })
  const shown = (kind: string) => fixed === null || fixed === kind
  const { title, save_label } = kindNames(fixed ?? 'item')
  const upload = { path: `/api/editor/organizations/${org}/media/upload`, field: 'image' as const, accept: 'image' as const, ...uploadLimit(locale, 20 * 1024 * 1024), choose_label: t('add_a_photo'), replace_label: t('add_a_photo'), remove_label: t('remove_photo') }
  const places = shown('stay') ? locationPlan.read(rows.slice(members.queries.length), organization.id).locations.filter(place => place.status === 'active') : []
  // A home created at one place edits that place's address from here, as the Locations screen does.
  const home = places.length === 1 ? places[0]! : places.find(place => place.id === placeId)
  const text = (key: string, label: string, extra: Partial<CatalogField> = {}): CatalogField => ({ key, label, kind: 'text', value: '', trim: true, ...extra })
  const price = (key: string, label: string, location: string): CatalogField => ({
    key, label, kind: 'money', value: '', optional: true, omit_empty: true, min: 0, suffix: currency, minor_digits: minorDigits, invalid_label: t('enter_a_valid_amount'),
    submit: { key: 'variants.0.prices.0.unit_amount', format: 'text', copy: { 'variants.0.name': 'name', 'variants.0.prices.0.location_id': location } },
  })
  const fields: CatalogField[] = [
    ...(fixed ? [] : [{ key: 'kind', label: t('type'), kind: 'radio', value: '', choices: PRODUCT_KINDS.map(value => ({ value, label: productKindLabels(locale)[value], icon: PRODUCT_KIND_ICONS[value],
      body: { kind: value, ...(value === 'service' ? { active: false } : {}) }, ...kindNames(value) })) } satisfies CatalogField]),
    ...(shown('stay') ? [
      // The chosen place's address is the home's: it shows under the choice.
      { key: 'stay.location_id', label: t('location'), kind: 'select', value: home?.id ?? placeId ?? '', placeholder: t('choose_a_location'), choices: places.map(place => ({ value: place.id, label: place.title })),
        per_choice: { field: 'stay.location_id', values: Object.fromEntries(places.map(place => {
          const address = formatPostalAddress(place.address)
          return [place.id, { note: address || t('address_not_set'),
            link: { label: t(address ? 'edit_address' : 'add_address'), to: productCreatePath(slug, query, place.slug) } }]
        })) }, ...when(['stay']) } satisfies CatalogField,
      text('stay.internal_name', t('internal_name'), { hint: t('a_short_name_for_your_team'), max_length: PRODUCT_LIMITS.name, ...when(['stay']) }),
    ] : []),
    { key: 'placement.image_asset_id', label: t('add_a_photo'), kind: 'upload', value: '', optional: true, empty_as_null: true, upload },
    text('name', fixed === 'stay' ? t('listing_title') : t('name'), { max_length: PRODUCT_LIMITS.name }),
    { key: 'description', label: descriptionLabel(fixed ?? ''), kind: 'textarea', value: '', optional: true, trim: true, max_length: PRODUCT_LIMITS.description, hint: t('optional') },
    ...(fixed === 'stay' ? [] : [{ ...price('unit_amount', t(fixed === 'service' ? 'consultation_price' : 'price'), 'placement.location_id'), ...when(PRODUCT_KINDS.filter(kind => kind !== 'stay')) }]),
    ...(shown('stay') ? [
      { ...price('nightly_unit_amount', t('nightly_price'), 'stay.location_id'), ...when(['stay']) },
      { key: 'stay.assigned_member_id', label: t('looked_after_by'), kind: 'select', value: '', placeholder: t('choose_a_team_member'), choices: people.map(member => ({ value: member.id, label: member.name })), ...when(['stay']) } satisfies CatalogField,
      { key: 'stay.check_in_time', label: t('check_in_from'), kind: 'time', value: '15:00', optional: true, empty_as_null: true, ...when(['stay']) } satisfies CatalogField,
      { key: 'stay.check_in_end_time', label: t('check_in_until'), kind: 'time', value: '', optional: true, empty_as_null: true, ...when(['stay']) } satisfies CatalogField,
      { key: 'stay.check_out_time', label: t('checkout_by'), kind: 'time', value: '11:00', optional: true, empty_as_null: true, ...when(['stay']) } satisfies CatalogField,
      { key: 'stay.max_guests', label: t('sleeps'), kind: 'number', value: '', min: 1, max: 99, ...when(['stay']) } satisfies CatalogField,
      { key: 'stay.min_nights', label: t('default_minimum_nights'), kind: 'number', value: '', min: 1, max: MAX_STAY_NIGHTS, ...when(['stay']) } satisfies CatalogField,
    ] : []),
  ]
  const base = `/dashboard/${encodeURIComponent(slug)}/products`
  return { title, presentation: dashboardPresentation, rows: [], fields, save_label, cancel_label: t('cancel'), desktop_cancel: true, back_to: base,
    commit: { kind: 'submit_request', path: `/api/editor/organizations/${org}/products`, method: 'POST', idempotency_key: 'idempotency_key', return_to: `${base}/{id}${placeId ? `?location_id=${encodeURIComponent(placeId)}` : ''}`,
      base: { ...(fixed ? { kind: fixed, ...(fixed === 'service' ? { active: false } : {}) } : {}),
        placement: { location_id: placeId, ...(collectionId ? { collection_id: collectionId } : {}) },
        ...(fixed === 'stay' ? { stay: { amenities: [], ...NEW_HOME_CANCELLATION_POLICIES } } : {}) } } }
}
