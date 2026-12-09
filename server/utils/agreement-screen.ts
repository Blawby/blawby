import type { H3Event } from 'nitro'
import { HTTPError } from 'nitro'
import { applicationLocale } from '~/server/utils/localization'
import { editorProductPane } from '~/server/utils/dashboard-editor-resources'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { prepareAgreementTemplate } from '~/server/domain/agreement-templates'
import { agreementTemplatePresentation, MAX_AGREEMENT_TEMPLATE_LENGTH } from '~/shared/agreement-templates'
import { agreementLabel, hasAgreement } from '~/shared/agreements'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { listingScreenEndpoint, type CatalogField, type CatalogRow, type CatalogScreenDocument } from '~/shared/catalog-screen'

/** What guests sign for a listing: an uploaded PDF, or the business's own template filled from each booking. One agreement per listing; the server swaps one for the other in a single write. */
export function agreementScreenPane(event: H3Event, slug: string, productId: string, screen: string): MemberPane<CatalogScreenDocument> | null {
  if (screen !== 'agreement' && !screen.startsWith('agreement/')) return null
  const leaf = screen.split('/')[1]
  const stored = prepareAgreementTemplate({ sql: '(SELECT organization_id FROM editor_product)' }, productId)
  const editor = editorProductPane(slug, productId, [stored.query], { media: true })
  return { slug, statements: editor.statements, read: async resources => {
    const { env, organization, product, rows } = await editor.read(resources)
    if (!hasAgreement(product.kind)) throw new HTTPError({ statusCode: 404, message: 'Only a booked offering has an agreement' })
    const locale = applicationLocale(event)
    const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
    // Only the template's own form shows its text; the other pages need whether it exists, not a read of the stored file.
    const key = stored.key(rows[0]!)
    const template = leaf === 'template' ? await stored.read(env, rows[0]!) : null
    const label = agreementLabel(product.kind, false, locale)
    const presentation = agreementTemplatePresentation(product.kind)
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
      return { title: label, lead: presentation.agreement_template_intro, presentation: dashboardPresentation, fields: [], back_to: base,
        rows: [
          { id: 'pdf', label: t('upload_a_pdf'), summary: product.agreement ? product.agreement.file_name ?? label : t('the_same_document_for_every_booking'), to: `${index}/pdf`, document: link('agreement/pdf') },
          { id: 'template', label: t('write_your_template'), summary: key !== null ? t('your_template') : t('your_own_wording_filled_in_from_each_booking_value_1', { value_1: product.kind === 'service' ? t('names_dates_fees') : '.' }), to: `${index}/template`, document: link('agreement/template') },
          ...(mode === 'none' ? [] : [{ id: 'remove', label: t('remove_the_agreement'), summary: platformText(locale, 'cms_semantics.no_automatic_agreement'),
            action: { kind: 'request' as const, label: t('remove_the_agreement'), requests: [{ path, method: 'PUT' as const, body: { text: null, asset_id: null } }], confirm: { title: label, detail: t('bookings_already_made_keep_the_version_they_signed'), confirm_label: t('remove_the_agreement'), cancel_label: t('cancel') } } }])] }
    }
    if (leaf === 'pdf') return form(t('upload_a_pdf'), [{ key: 'asset_id', label: t('upload_a_pdf'), kind: 'upload', value: product.agreement?.asset_id ?? '', display_url: product.agreement?.public_url ?? null, optional: true, empty_as_null: true,
      hint: t('bookings_already_made_keep_the_version_they_signed'),
      upload: { path: `/api/editor/organizations/${encodeURIComponent(organization.id)}/media/upload`, field: 'file', accept: 'pdf', max_bytes: 20 * 1024 * 1024, choose_label: product.agreement ? t('replace_pdf') : t('upload_a_pdf'), replace_label: t('replace_pdf'), remove_label: t('remove_the_agreement'), ...(product.agreement?.file_name ? { file_name: product.agreement.file_name } : {}) } }], presentation.agreement_template_intro)
    if (leaf === 'template') return form(t('write_your_template'), [{ key: 'text', label: t('write_your_template'), kind: 'textarea', value: template ?? '', max_length: MAX_AGREEMENT_TEMPLATE_LENGTH,
      placeholder: t('write_your_wording_here_choose_a_field_above_to_fill_it_in'),
      hint: `${presentation.agreement_template_fields.map(field => `{{${field.key}}} ${field.label}`).join(' · ')}\n${t('value_1_value_2_start_a_line_with_for_a_heading_signature', { value_1: (template ?? '').length.toLocaleString(locale), value_2: MAX_AGREEMENT_TEMPLATE_LENGTH.toLocaleString(locale) })}` }], presentation.agreement_template_intro)
    throw new HTTPError({ statusCode: 404, message: 'Agreement screen not found' })
  } }
}
