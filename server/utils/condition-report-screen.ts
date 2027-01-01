import type { H3Event } from 'nitro'
import { conditionPhotoLinks, conditionReportFromRows, conditionReportQueries, conditionRooms, missingReport, proposedDeductions, type ConditionRoom } from '~/server/domain/condition-reports'
import { bookingPane, bookingScreenBase, bookingScreenChild } from '~/server/utils/booking-detail-screen'
import { applicationLocale } from '~/server/utils/localization'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { photoUpload } from '~/server/utils/media-mime'
import { childAddress } from '~/shared/dashboard-route'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { CONDITION_KINDS, CONDITION_PHOTO_LIMIT, CONDITION_RATINGS, type ConditionKind } from '~/shared/condition-report'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { currencyFractionDigits, isCurrencyCode } from '~/shared/currencies'
import { formatMinorAmount, minorAmountToMajor } from '~/shared/prices'
import { platformText } from '~/shared/platform-locales'
import { stayPhotoRoomTypes } from '~/shared/stay-photos'

const STEPS = ['tenants', 'spaces', 'items', 'finish'] as const
export const conditionRoomLabel = (room: ConditionRoom, locale: string) => {
  const name = stayPhotoRoomTypes(locale)[room.type].label
  return room.count > 1 ? `${name} ${room.number}` : name
}

export function conditionReportPane(event: H3Event, slug: string, bookingId: string, leaf: string) {
  const [, kind, step] = leaf.split('-') as [string, ConditionKind, string | undefined]
  if (!CONDITION_KINDS.includes(kind)) throw missingReport()
  const statements = conditionReportQueries({ organization: { sql: BATCH_VIEWER.organization, params: [] }, booking: { sql: '?', params: [bookingId] } }, false)
  return bookingPane(event, slug, bookingId, async ({ read: booking, rows: reportRows, query, member, agreementRows }): Promise<CatalogScreenDocument> => {
    if (!booking.manage || booking.booking.unit !== 'nights') throw missingReport()
    const read = conditionReportFromRows([...reportRows, ...agreementRows])
    const saved = read.reports.find(report => report.kind === kind)
    const draft = saved?.status === 'draft' ? saved : null
    const moveIn = kind === 'move_out' ? read.reports.find(report => report.kind === 'move_in' && report.status === 'submitted') : undefined
    const locale = applicationLocale(event)
    const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
    const title = t(`condition_${kind}`)
    const base = bookingScreenBase(event, slug, bookingId, query.get('back'))
    const root = bookingScreenChild(slug, bookingId, base, `condition-reports/${kind}`)
    const address = (path: string, scope: Record<string, string> = {}) => childAddress(root, path, scope)
    const api = `/api/dashboard/bookings/${encodeURIComponent(bookingId)}/condition-reports/${kind}`
    const labels: Record<typeof STEPS[number], string> = { tenants: t('condition_select_tenants'), spaces: t('condition_confirm_spaces'), items: t('condition_review_items'), finish: t('condition_finish') }
    const page = { title, presentation: dashboardPresentation, back_to: root, rows: [], fields: [] }
    const form = (title: string, fields: CatalogField[], action: string, next: string, back: string, extra: Record<string, unknown> = {}, save = t('next')): CatalogScreenDocument => ({
      ...page, title, fields, save_label: save, cancel_label: t('cancel'), back_to: back, allow_unchanged: action !== 'save_item',
      commit: { kind: 'submit_request', path: `${api}?org=${encodeURIComponent(slug)}`, method: 'POST', return_to: next, base: { action, version: saved?.version ?? 0, ...extra } },
    })
    const progress = (number: number) => t('condition_step', { value_1: number })
    const itemLabel = (item: { name: string | null; item: string }) => item.name ?? t(`condition_item_${item.item}`)
    const roomLabel = (room: ConditionRoom) => conditionRoomLabel(room, locale)
    const rating = (value: string | null) => t(value ? `condition_rating_${value}` : 'condition_to_review')
    const canReview = Boolean(saved?.rooms.length)
    const allRated = Boolean(canReview && saved?.items.length && saved.items.every(item => item.rating !== null))
    const currency = read.booking.currency
    if (!isCurrencyCode(currency)) throw new Error('The condition report booking has no supported currency')
    const money = (amount: number | null) => amount === null ? '' : formatMinorAmount(amount, currency, locale)
    const status = saved?.status === 'submitted' ? 'condition_submitted' : saved ? 'condition_draft' : 'condition_not_started'
    if (!step) {
      const current = !saved ? 'tenants' : !canReview ? 'spaces' : !allRated ? 'items' : 'finish'
      const rows: CatalogRow[] = !read.tenants && !saved ? [] : STEPS.map((part): CatalogRow => {
        const ready = part === 'tenants' || (part === 'spaces' ? Boolean(saved) : part === 'items' ? canReview : allRated)
        const done = part === 'tenants' ? Boolean(saved) : part === 'spaces' ? canReview : part === 'items' ? allRated : saved?.status === 'submitted'
        return { id: part, label: labels[part], note: { label: t(done ? 'condition_complete' : 'condition_to_review'), status: done ? 'success' : 'neutral' },
          ...(ready && (draft || !saved || part === 'items' || part === 'finish') ? { to: address(part) } : {}) }
      })
      return { ...page, back_to: base, lead: t(!read.tenants && !saved ? 'condition_finalize_lease_first' : status), rows,
        ...(!saved || draft) && (read.tenants?.length || saved) ? { pinned_action: { id: 'resume', label: t(saved ? 'continue' : 'condition_start'), button: 'primary', to: address(current) } } : {} }
    }
    if (step === 'tenants' && (!saved || draft)) {
      if (!read.tenants?.length && !draft) return { ...page, title: labels.tenants, lead: t('condition_no_tenants'), rows: [{ id: 'guest', label: t('add_guest_email'), to: bookingScreenChild(slug, bookingId, base, 'guest') }] }
      const tenants = read.tenants ?? draft?.tenant_keys ?? []
      return { ...form(labels.tenants, [{ key: 'tenant_keys', kind: 'tags', choice_style: 'chips', label: labels.tenants, hide_label: true, value: '',
        values: (draft?.tenant_keys ?? tenants).map(person => person.key), choices: tenants.map(person => ({ value: person.key, label: person.name })), min_items: 1 }], 'select_tenants', address('spaces'), root), lead: progress(1) }
    }
    if (!saved) throw missingReport()
    if (step === 'spaces' && draft) {
      const available = conditionRooms(read, kind)
      if (!available.length) return { ...page, title: labels.spaces, lead: t('condition_add_home_rooms'), rows: [{ id: 'home', label: t('condition_rooms'), to: `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(read.booking.product_id)}` }] }
      return { ...form(labels.spaces, [{ key: 'rooms', kind: 'tags', choice_style: 'chips', label: labels.spaces, hide_label: true, value: '',
        values: (draft.rooms.length ? draft.rooms : moveIn?.rooms ?? available).map(room => room.id), choices: available.map(room => ({ value: room.id, label: roomLabel(room) })), min_items: 1 }], 'confirm_spaces', address('items'), address('tenants')), lead: progress(2) }
    }
    if (!canReview) throw missingReport()
    if (step === 'item') {
      const room = saved.rooms.find(room => room.id === query.get('condition_room'))
      const itemId = query.get('condition_item')
      const item = saved.items.find(item => item.room === room?.id && item.item === itemId)
      if (!room || (itemId ? !item : !draft)) throw missingReport()
      const links = await conditionPhotoLinks(member.env, read.photos)
      const before = moveIn?.items.find(previous => previous.room === room.id && previous.item === itemId)
      const pictureRows = (ids: string[], prefix: string) => ids.map((id, index): CatalogRow => ({ id: `${prefix}-${id}`, label: t('condition_photo_number', { value_1: index + 1 }), image: links[id]!, external_url: links[id]! }))
      const initialRows: CatalogRow[] = before ? [{ id: 'before', label: t('condition_move_in'), value: rating(before.rating), lines: [before.note ?? '', money(before.cost_minor)].filter(Boolean) }, ...pictureRows(before.photo_ids, 'before')] : []
      const currentRows: CatalogRow[] = item && !draft ? [{ id: 'after', label: title, value: rating(item.rating), lines: [item.note ?? '', money(item.cost_minor)].filter(Boolean) }, ...pictureRows(item.photo_ids, 'after')] : []
      const remove = t('remove')
      const rows: CatalogRow[] = [...initialRows, ...currentRows]
      if (draft && item) rows.push({ id: 'remove-item', label: remove, icon: 'i-lucide-trash-2', action: { kind: 'request', label: remove,
        requests: [{ path: `${api}?org=${encodeURIComponent(slug)}`, method: 'POST', body: { action: 'remove_item', version: draft.version, room: room.id, item: item.item } }],
        confirm: { title: remove, detail: itemLabel(item), confirm_label: remove, cancel_label: t('cancel') }, return_to: address('items') } })
      const top = { title: item ? itemLabel(item) : t('condition_add_item'), lead: roomLabel(room), rows }
      if (!draft) return { ...page, ...top, back_to: address('items') }
      return { ...form(top.title, [
        ...item ? [] : [{ key: 'name', label: t('name'), kind: 'text' as const, value: '', max_length: 100 }],
        { key: 'rating', kind: 'radio', label: kind === 'move_out' ? t('condition_move_out') : t('condition_rating'), value: item?.rating ?? '', choices: CONDITION_RATINGS.map(value => ({ value, label: rating(value) })) },
        { key: 'note', kind: 'textarea', label: t('note'), value: item?.note ?? '', optional: true, max_length: 2000, empty_as_null: true },
        { key: 'cost_minor', kind: 'money', label: t('condition_cost'), value: item?.cost_minor == null ? '' : minorAmountToMajor(item.cost_minor, currency), suffix: currency, minor_digits: currencyFractionDigits(currency), min: 0, optional: true, empty_as_null: true },
        { key: 'photo_ids', kind: 'photos', label: t('photos_5e3147'), value: '', values: item?.photo_ids ?? [], display_urls: links, optional: true, max_items: CONDITION_PHOTO_LIMIT,
          upload: { ...photoUpload(locale, member.organization.id), path: `${api}/photos?org=${encodeURIComponent(slug)}` } },
      ], 'save_item', address('items'), address('items'), { room: room.id, ...(itemId ? { item: itemId } : {}) }, t('save')), ...top }
    }
    if (step === 'items') {
      const rows: CatalogRow[] = saved.rooms.flatMap(room => [
        ...saved.items.filter(item => item.room === room.id).map(item => {
          const before = moveIn?.items.find(previous => previous.room === room.id && previous.item === item.item)
          return { id: `${room.id}-${item.item}`, group: room.id, label: itemLabel(item), value: rating(item.rating),
            ...(before ? { value: `${t('condition_move_in')} · ${rating(before.rating)}`, lines: [`${t('condition_move_out')} · ${rating(item.rating)}`] } : {}),
            to: address('items/item', { condition_room: room.id, condition_item: item.item }) }
        }),
        ...draft ? [{ id: `new-${room.id}`, group: room.id, label: t('condition_add_item'), icon: 'i-lucide-plus', to: address('items/item', { condition_room: room.id }) }] : [],
      ])
      return { ...page, title: labels.items, lead: draft ? progress(3) : t(status), back_to: draft ? address('spaces') : root, rows, groups: saved.rooms.map(room => ({ id: room.id, label: roomLabel(room) })),
        pinned_action: { id: 'finish', label: draft ? t('next') : t('condition_summary'), button: 'primary', ...(allRated ? { to: address('finish') } : { disabled: true }) } }
    }
    if (step !== 'finish' || !allRated) throw missingReport()
    const deductions = proposedDeductions(saved)
    const rows: CatalogRow[] = [
      ...saved.tenant_keys.map((tenant): CatalogRow => ({ id: tenant.key, group: 'tenants', label: tenant.name, note: {
        label: t(saved.acknowledgements[tenant.key] ? 'condition_acknowledged' : saved.submitted_at ? 'condition_awaiting_acknowledgement' : 'condition_to_receive'),
        status: saved.acknowledgements[tenant.key] ? 'success' : 'neutral',
      } })),
      ...deductions.map(item => ({ id: `deduction-${item.room}-${item.item}`, group: 'deductions', label: itemLabel(item), value: money(item.cost_minor), lines: [item.note ?? rating(item.rating)] })),
    ]
    const groups = [{ id: 'tenants', label: t('tenant_information') }, ...deductions.length ? [{ id: 'deductions', label: t('condition_proposed_deductions') }] : []]
    if (draft) return { ...form(labels.finish, [], 'submit', address('finish'), address('items'), {}, t('condition_submit')), rows, groups, lead: progress(4) }
    return { ...page, title: t('condition_summary'), lead: t(status), rows, groups, back_to: address('items'),
      ...(kind === 'move_out' && ('deposit' in booking.booking && booking.booking.deposit?.held_minor) ? { pinned_action: { id: 'return', label: t('lease_return_deposit'), button: 'primary', to: bookingScreenChild(slug, bookingId, base, 'deposit') } } : {}) }
  }, statements)
}
