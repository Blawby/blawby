import { uploadLimit, MAX_IMAGE_BYTES } from '~/server/utils/media-mime'
import { HTTPError, type H3Event } from 'nitro'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { prepareHomeChecklist } from '~/server/domain/home-checklists'
import { prepareStayHomesDocument, stayAccessFor } from '~/server/domain/stays'
import { CHECKLIST_LIMITS, type HomeTurnoverChecklist } from '~/shared/turnover-checklist'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { listingScreenEndpoint } from '~/shared/catalog-routes'

/** What a clean must leave done: the checklist's items in order, one leaf per item, saved whole through the checklist operation at the revision read. */
export function turnoverScreenPane(event: H3Event, slug: string, productId: string, screen: string): MemberPane<CatalogScreenDocument> | null {
  if (screen !== 'turnover-checklist' && !screen.startsWith('turnover-checklist/')) return null
  const [, leaf, child] = screen.split('/')
  const stored = prepareHomeChecklist(productId)
  // Copying offers the other homes the viewer can see.
  const homes = leaf === 'copy' ? prepareStayHomesDocument(null) : null
  return { slug, statements: [stored.query, ...homes?.queries ?? []], read: async ({ env, organization, rows }) => {
    const locale = applicationLocale(event)
    const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
    const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
    const checklist: HomeTurnoverChecklist = await stored.read(rows[0]!, env, access)
    const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
    const index = `${base}/turnover-checklist`
    const path = `/api/dashboard/stay-homes/${encodeURIComponent(productId)}/turnover-checklist?org=${encodeURIComponent(slug)}`
    const written = (items: HomeTurnoverChecklist['items']) => items.map(({ id, reference_photo, ...item }) => ({
      ...item, ...(id ? { id } : {}), reference_photo_id: reference_photo?.id ?? null,
    }))
    const link = (to: string): CatalogRow['document'] => ({ kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, to) })
    const form = (title: string, fields: CatalogField[], write: Record<string, unknown>, extra: Partial<CatalogScreenDocument> = {}): CatalogScreenDocument => ({
      title, presentation: dashboardPresentation, rows: [], fields: fields.map(field => ({ ...field, disabled: !access.manage || field.disabled })), save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true, ...extra,
      ...(access.manage ? { commit: { kind: 'submit_request' as const, path, method: 'PUT' as const, base: { expected_revision: checklist.revision, ...write }, return_to: index } } : {}),
    })
    const summary = (item: HomeTurnoverChecklist['items'][number]) => [
      item.type === 'confirm' ? t('done_or_not') : item.per_guest ? `${item.minimum} ${t('per_guest')} · ${item.baseline} ${t('when_no_arrival_is_booked')}` : `${t('at_least')} ${item.minimum}`,
      item.photo_required ? t('photo_required') : null].filter(Boolean).join(' · ')

    if (!leaf) return { title: t('turnover_checklist'), lead: t('what_a_clean_must_leave_done_asks_the_cleaner_for_each_item'), presentation: dashboardPresentation, fields: [], back_to: base,
      ...(checklist.items.length ? {} : { empty_title: t('no_checklist_yet_done_stays_one_tap_until_you_add_an_item'), empty_illustration: '/images/empty-states/tasks.webp' }),
      ...(access.manage && checklist.items.length < CHECKLIST_LIMITS.items ? { primary_action: { id: 'add', label: t('add_item'), icon: 'i-lucide-plus', to: `${index}/add`, document: link('turnover-checklist/add') } } : {}),
      rows: [...checklist.items.map((item): CatalogRow => ({ id: item.id, label: item.title, summary: summary(item), to: `${index}/${encodeURIComponent(item.id)}`, document: link(`turnover-checklist/${item.id}`),
        ...(item.reference_photo ? { image: item.reference_photo.thumbnail_url } : {}) })),
      ...(access.manage && checklist.items.length ? [{ id: 'copy', label: t('copy_to_other_homes'), icon: 'i-lucide-copy', to: `${index}/copy`, document: link('turnover-checklist/copy') }] : [])] }

    if (leaf === 'copy') {
      const others = homes!.read(rows.slice(1)).filter(home => home.product_id !== productId)
      return { ...form(t('copy_checklist'), [{ key: 'product_ids', label: t('homes'), kind: 'tags', value: '', values: [], placeholder: t('search_homes'),
        choices: others.map(home => ({ value: home.product_id, label: home.internal_name })) }], {}, { lead: t('each_home_you_choose_gets_this_checklist_in_place_of_its_own'), save_label: t('copy') }),
      ...(access.manage ? { commit: { kind: 'submit_request' as const, path: path.replace('turnover-checklist?', 'turnover-checklist/copy?'), method: 'POST' as const, base: {}, return_to: index } } : {}) }
    }

    // An item as the screen edits it, at its place in the list; a new one starts as a done-or-not item.
    const adding = leaf === 'add'
    const at = adding ? checklist.items.length : checklist.items.findIndex(item => item.id === leaf)
    if (at < 0) throw new HTTPError({ statusCode: 404, message: 'Checklist item not found' })
    const item = checklist.items[at] ?? { id: '', title: '', instructions: null, type: 'confirm' as const, minimum: null, per_guest: false, baseline: null, photo_required: false, reference_photo: null }
    if (child === 'order') {
      // One choice per position, each carrying the whole list that puts this item there.
      const others = checklist.items.filter((_, index) => index !== at)
      return form(item.title, [{ key: 'position', label: t('position_in_the_checklist'), kind: 'radio', value: String(at),
        choices: checklist.items.map((_, position) => ({ value: String(position), label: String(position + 1), body: { items: written([...others.slice(0, position), item, ...others.slice(position)]) } })) }], {})
    }
    const key = (field: string) => `items.${at}.${field}`
    const count = { field: key('type'), values: ['count'] }
    const others = checklist.items.filter((_, index) => index !== at)
    return form(adding ? t('add_item') : t('edit_item'), [
      { key: key('title'), label: t('item'), kind: 'text', value: item.title, trim: true, max_length: CHECKLIST_LIMITS.title, placeholder: t('bath_towels') },
      { key: key('instructions'), label: t('instructions'), kind: 'textarea', value: item.instructions ?? '', optional: true, empty_as_null: true, trim: true, max_length: CHECKLIST_LIMITS.instructions, placeholder: t('folded_on_the_bed_one_set_per_guest') },
      { key: key('type'), label: t('how_it_is_checked'), kind: 'radio', value: item.type, choices: [
        { value: 'confirm', label: t('done_or_not'), body: { type: 'confirm', minimum: null, per_guest: false, baseline: null } }, { value: 'count', label: t('a_number_to_count'), body: { type: 'count' } }] },
      { key: key('per_guest'), label: t('per_arriving_guest'), kind: 'toggle', value: String(item.per_guest), hint: t('counted_against_the_guests_arriving_next'), visible_when: [count] },
      { key: key('minimum'), label: t('at_least'), kind: 'number', value: item.minimum === null ? '' : String(item.minimum), min: 0, max: CHECKLIST_LIMITS.count, visible_when: [count] },
      { key: key('baseline'), label: t('when_no_arrival_is_booked'), kind: 'number', value: item.baseline === null ? '' : String(item.baseline), min: 0, max: CHECKLIST_LIMITS.count, visible_when: [count, { field: key('per_guest'), values: ['true'] }] },
      { key: key('photo_required'), label: t('photo_required'), kind: 'toggle', value: String(item.photo_required), hint: t('done_waits_for_a_photo_of_this_item') },
      { key: key('reference_photo_id'), label: t('reference_photo'), kind: 'upload', value: item.reference_photo?.id ?? '', display_url: item.reference_photo?.thumbnail_url ?? null, optional: true, empty_as_null: true, hint: t('how_it_should_look_only_your_team_sees_it'),
        upload: { path: `/api/editor/organizations/${encodeURIComponent(organization.id)}/media/upload?checklist_product_id=${encodeURIComponent(productId)}`, field: 'image', accept: 'image', ...uploadLimit(locale, MAX_IMAGE_BYTES),
          choose_label: t('add_photo'), replace_label: t('replace'), remove_label: t('remove') } },
    ], { items: [...written(checklist.items), ...(adding ? [written([item])[0]] : [])] }, adding || !access.manage ? {} : { rows: [
      { id: 'position', label: t('position_in_the_checklist'), summary: t('value_1_of_value_2', { value_1: at + 1, value_2: checklist.items.length }), to: `${index}/${encodeURIComponent(item.id)}/order`, document: link(`turnover-checklist/${item.id}/order`) },
      { id: 'remove', label: t('remove'), value: t('remove'), action: { kind: 'request', label: t('remove'), requests: [{ path, method: 'PUT', body: { expected_revision: checklist.revision, items: written(others) } }],
        confirm: { title: item.title, detail: t('remove'), confirm_label: t('remove'), cancel_label: t('cancel') }, return_to: index } }] })
  } }
}
