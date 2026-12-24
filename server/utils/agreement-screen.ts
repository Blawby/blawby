import { uploadLimit } from '~/server/utils/media-mime'
import type { H3Event } from 'nitro'
import { HTTPError } from 'nitro'
import { applicationLocale } from '~/server/utils/localization'
import { editorProductPane } from '~/server/utils/dashboard-editor-resources'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { prepareAgreementTemplate } from '~/server/domain/agreement-templates'
import { AGREEMENT_TEMPLATE_FIELD_GROUPS, agreementTemplateFieldLabel, agreementTemplatePresentation, MAX_AGREEMENT_TEMPLATE_LENGTH } from '~/shared/agreement-templates'
import { agreementLabel, hasAgreement } from '~/shared/agreements'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { listingScreenEndpoint } from '~/shared/catalog-routes'

/** What guests sign for a listing: an uploaded PDF, or the business's own template filled from each booking. One agreement per listing; the server swaps one for the other in a single write. */
export function agreementScreenPane(event: H3Event, slug: string, productId: string, screen: string): MemberPane<CatalogScreenDocument> | null {
  if (screen !== 'agreement' && !screen.startsWith('agreement/')) return null
  const leaf = screen.split('/')[1]
  const stored = prepareAgreementTemplate({ sql: 'editor_product.organization_id' }, productId)
  const editor = editorProductPane(slug, productId, [stored.query], { media: true })
  return { slug, statements: editor.statements, read: async resources => {
    const { organization, product, rows } = await editor.read(resources)
    if (!hasAgreement(product.kind)) throw new HTTPError({ statusCode: 404, message: 'Only a booked offering has an agreement' })
    const locale = applicationLocale(event)
    const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
    // The pages need whether a template exists, not its file: the form reads the text after it paints, from the template's own endpoint.
    const key = stored.key(rows[0]!)
    const label = agreementLabel(product.kind, false, locale)
    const presentation = agreementTemplatePresentation(product.kind, locale)
    const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
    const index = `${base}/agreement`
    const path = `/api/editor/organizations/${encodeURIComponent(organization.id)}/products/${encodeURIComponent(productId)}/agreement-template`
    const link = (to: string): CatalogRow['document'] => ({ kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, to) })
    const form = (title: string, fields: CatalogField[], lead: string): CatalogScreenDocument => ({
      title, lead, presentation: dashboardPresentation, rows: [], fields, save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true,
      commit: { kind: 'submit_request', path, method: 'PUT', base: {}, return_to: index },
    })

    if (!leaf) {
      const mode = key !== null ? 'template' : product.agreement ? 'pdf' : 'none'
      return { title: label, lead: presentation.agreement_template_intro, presentation: dashboardPresentation, fields: [], back_to: base, read_ahead: [`${index}/template`],
        rows: [
          { id: 'pdf', label: t('upload_a_pdf'), summary: product.agreement ? product.agreement.file_name ?? label : t('the_same_document_for_every_booking'), to: `${index}/pdf`, document: link('agreement/pdf') },
          { id: 'template', label: t('write_your_template'), summary: key !== null ? t('your_template') : t('your_own_wording_filled_in_from_each_booking_value_1', { value_1: product.kind === 'service' ? t('names_dates_fees') : '.' }), to: `${index}/template`, document: link('agreement/template') },
          ...(mode === 'none' ? [] : [{ id: 'remove', label: t('remove_the_agreement'), summary: platformText(locale, 'cms_semantics.no_automatic_agreement'),
            action: { kind: 'request' as const, label: t('remove_the_agreement'), requests: [{ path, method: 'PUT' as const, body: { text: null, asset_id: null } }], confirm: { title: label, detail: t('bookings_already_made_keep_the_version_they_signed'), confirm_label: t('remove_the_agreement'), cancel_label: t('cancel') } } }])] }
    }
    if (leaf === 'pdf') return form(t('upload_a_pdf'), [{ key: 'asset_id', label: t('upload_a_pdf'), kind: 'upload', value: product.agreement?.asset_id ?? '', display_url: product.agreement?.public_url ?? null, optional: true, empty_as_null: true,
      hint: t('bookings_already_made_keep_the_version_they_signed'),
      upload: { path: `/api/editor/organizations/${encodeURIComponent(organization.id)}/media/upload`, field: 'file', accept: 'pdf', ...uploadLimit(locale, 20 * 1024 * 1024), choose_label: product.agreement ? t('replace_pdf') : t('upload_a_pdf'), replace_label: t('replace_pdf'), remove_label: t('remove_the_agreement'), ...(product.agreement?.file_name ? { file_name: product.agreement.file_name } : {}) } }], presentation.agreement_template_intro)
    if (leaf === 'template') return { ...form(t('write_your_template'), [{ key: 'text', label: t('write_your_template'), kind: 'textarea', value: '', max_length: MAX_AGREEMENT_TEMPLATE_LENGTH,
      placeholder: t('write_your_wording_here_add_details_to_fill_it_in'),
      insertions: { groups: ([
        [product.kind === 'service' ? 'client_information' : product.kind === 'stay' ? 'tenant_information' : 'guest_information', AGREEMENT_TEMPLATE_FIELD_GROUPS.guest],
        [product.kind === 'service' ? 'consultation_information' : 'booking_information', AGREEMENT_TEMPLATE_FIELD_GROUPS.booking],
        [product.kind === 'stay' ? 'home_information' : 'location_information', AGREEMENT_TEMPLATE_FIELD_GROUPS.listing],
      ] as const).map(([heading, keys]) => ({ label: t(heading), choices: keys.map(key => ({ label: agreementTemplateFieldLabel(product.kind, key, locale), value: `{{${key}}}` })) })),
        add_label: t('add_details'), help: t('agreement_details_help'), done_label: t('done'), cancel_label: t('cancel'), close_label: t('close'), unavailable: t('editor_unavailable') },
      character_count: { label: t('characters_used', { value_1: '{length}', value_2: '{limit}' }), locale },
      hint: t('up_to_value_1_characters_start_a_line_with_for_a_heading_signature', { value_1: MAX_AGREEMENT_TEMPLATE_LENGTH.toLocaleString(locale) }) }], presentation.agreement_template_intro),
      values_from: { path, loading_label: t('loading'), retry_label: t('try_again'), fields: ['text'] } }
    throw new HTTPError({ statusCode: 404, message: 'Agreement screen not found' })
  } }
}
