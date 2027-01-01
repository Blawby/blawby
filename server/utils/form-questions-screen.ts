import { HTTPError, type H3Event } from 'nitro'
import { formQuestionsFrom, formQuestionsQuery, formQuestionLocalizationField, type FormQuestionOwner } from '~/server/domain/form-questions'
import type { DashboardOrganizationRow, MemberPane } from '~/server/utils/dashboard-context'
import { applicationLocale, translationControl } from '~/server/utils/localization'
import { assertRoleAllows, BATCH_VIEWER, isOrganizationWideRole } from '~/server/utils/member-access'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { contentScreenEndpoint, type ContentLeaf } from '~/shared/catalog-routes'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { FORM_QUESTION_LIMITS, FORM_QUESTION_TYPES, formQuestionsRevision, isChoiceQuestionType, parseStoredFormQuestions, type FormQuestion } from '~/shared/form-questions'
import { platformText } from '~/shared/platform-locales'
import { FORM_QUESTION_TYPE_LABELS, formQuestionCopy, formQuestionRowSummary, formQuestionsSummary } from '~/server/utils/form-question-editing'
import { canWriteDemoOrganization } from '~/server/utils/platform-admin-users'
import { hasPlatformAdminPermission } from '~/server/utils/platform-admin-access'
import { readOnlySettingsForm } from '~/server/utils/website-screen'

type Leaf = Extract<ContentLeaf, 'questions' | 'question' | 'questions-copy'>

/**
 * A form's questions, written once for every record that holds one: the website's inquiry form and an offering's booking questions. The copy screen
 * also reads every other form's questions, all in the screen's one batch.
 */
export function formQuestionsScreenPane(event: H3Event, slug: string, leaf: Leaf, query: Record<string, unknown>): MemberPane<CatalogScreenDocument> {
  const booking = query.owner === 'booking'
  const productId = booking && typeof query.product_id === 'string' ? query.product_id : ''
  if (booking && !productId) throw new HTTPError({ statusCode: 400, message: 'Choose an offering' })
  const business = { sql: BATCH_VIEWER.organization }
  const own = formQuestionsQuery(business, booking ? { kind: 'booking', productId } : { kind: 'inquiry' })
  const copying = leaf === 'questions-copy'
  const configs = { query: `SELECT c.product_id, p.name, c.unit, c.questions FROM product_booking_configs c JOIN products p ON p.id = c.product_id WHERE c.organization_id = ${BATCH_VIEWER.organization} ORDER BY p.name` }
  const inquiry = booking ? formQuestionsQuery(business, { kind: 'inquiry' }) : null
  return { slug, statements: [own, ...copying ? [configs, ...inquiry ? [inquiry] : []] : []], read: async ({ organization, rows, session }) => {
    if (!isOrganizationWideRole(organization.role)) throw new HTTPError({ statusCode: 404, message: 'Not found or access denied' })
    await assertRoleAllows({ organizationId: organization.id, role: organization.role, permissions: booking ? { products: ['read'] } : { settings: ['read'] } })
    const questions = formQuestionsFrom({ kind: booking ? 'booking' : 'inquiry' }, rows[0]!.results[0] as { questions: string | null } | undefined)
    const others = copying ? {
      configs: (rows[1]!.results as Array<{ product_id: string; name: string; unit: string; questions: string }>).filter(row => row.product_id !== productId),
      inquiry: booking ? formQuestionsFrom({ kind: 'inquiry' }, rows[2]!.results[0] as { questions: string | null } | undefined) : questions,
    } : null
    const canWrite = booking || canWriteDemoOrganization(organization, hasPlatformAdminPermission(session.user.role))
    if (!canWrite && copying) return { title: platformText(applicationLocale(event), 'cms.copy_questions'), presentation: dashboardPresentation, fields: [], rows: [] }
    const document = formQuestionsDocument(event, slug, leaf, query, organization, productId, questions, others)
    if (canWrite) return document
    if (leaf === 'questions') return { ...document, rows: document.rows.filter(row => row.group === 'main'), groups: document.groups?.filter(group => group.id === 'main'), header_actions: undefined, localization: undefined }
    return readOnlySettingsForm(document, applicationLocale(event))
  } }
}

function formQuestionsDocument(event: H3Event, slug: string, leaf: Leaf, query: Record<string, unknown>, organization: DashboardOrganizationRow, productId: string,
  questions: FormQuestion[], others: { configs: Array<{ product_id: string; name: string; unit: string; questions: string }>; inquiry: FormQuestion[] } | null): CatalogScreenDocument {
  const booking = Boolean(productId)
  const owner: FormQuestionOwner = booking ? { kind: 'booking', organizationId: organization.id, productId } : { kind: 'inquiry', organizationId: organization.id }
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const revision = formQuestionsRevision(questions)
  const base = booking ? `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}/questions` : `/dashboard/${encodeURIComponent(slug)}/website/inquiry-form`
  const ownerParams: Record<string, string> = booking ? { owner: 'booking', product_id: productId } : { owner: 'inquiry' }
  const link = (to: string, target: Leaf, extra: Record<string, string> = {}) => ({ to, document: { kind: 'catalog_screen' as const, endpoint: contentScreenEndpoint(slug, target, { ...ownerParams, ...extra }) } })
  // Every edit replaces the whole list over the revision it was read at, through the record's own writer.
  const write = (list: readonly unknown[]) => booking
    ? { path: `/api/editor/organizations/${encodeURIComponent(organization.id)}/products/${encodeURIComponent(productId)}/booking`, method: 'PUT' as const, body: { questions: list, expected_questions_revision: revision } }
    : { path: `/api/dashboard/settings?${new URLSearchParams({ org: slug })}`, method: 'PATCH' as const, body: { inquiry_questions: list, expected_inquiry_questions_revision: revision } }
  const prefix = booking ? 'questions' : 'inquiry_questions'
  const requiredHint = t(booking ? 'guests_can_t_book_without_answering' : 'visitors_can_t_send_a_message_without_answering')
  const title = booking ? t('questions') : t('inquiry_form')
  const lead = t(booking ? 'booking_questions_lead' : 'inquiry_form_lead')
  const request = (list: readonly unknown[]) => write(list)

  if (leaf === 'questions-copy') {
    const { configs, inquiry } = others!
    const sources = [
      ...(booking ? [{ key: 'inquiry', label: t('website_inquiry_form'), description: formQuestionsSummary(inquiry, locale), questions: inquiry }] : []),
      ...configs.map(row => { const list = parseStoredFormQuestions(row.questions); return { key: row.product_id, label: row.name, questions: list,
        description: t(row.unit === 'nights' ? 'home_value_1' : 'booking_value_1', { value_1: formQuestionsSummary(list, locale) }) } }),
    ]
    const rows = sources.filter(source => source.questions.length).map((source): CatalogRow => ({ id: source.key, group: 'main', label: source.label, summary: source.description,
      action: { kind: 'request', label: t('copy_value_1_value_2', { value_1: source.questions.length, value_2: t(source.questions.length === 1 ? 'question_1f5087' : 'questions_17d5ef') }), return_to: base,
        requests: [request([...questions, ...source.questions.map(formQuestionCopy)])] } }))
    return { title: t('copy_questions'), lead: t('adds_a_copy_of_another_form_s_questions_after_these_later_edits'), presentation: dashboardPresentation, back_to: base, fields: [],
      groups: [{ id: 'main', label: '' }], empty_title: t('no_other_form_has_questions_yet'), rows }
  }

  if (leaf === 'questions') {
    const field = formQuestionLocalizationField(owner)
    return { title, lead, presentation: dashboardPresentation, fields: [], groups: [{ id: 'main', label: '' }, { id: 'tools', label: '' }],
      empty_title: t('no_questions_yet'), empty_illustration: '/images/empty-states/questions.webp', empty_group: 'main',
      ...(questions.length < FORM_QUESTION_LIMITS.questions ? { header_actions: [{ id: 'add', label: t('add_a_question'), icon: 'i-lucide-plus', ...link(`${base}/new`, 'question', { question_id: 'new' }) }] } : {}),
      rows: [
        ...questions.map((question): CatalogRow => ({ id: question.id, group: 'main', label: question.label, summary: formQuestionRowSummary(question, locale), ...link(`${base}/${encodeURIComponent(question.id)}`, 'question', { question_id: question.id }) })),
        // An empty form offers its first question beside the empty state, as well as in the header.
        ...(questions.length ? [] : [{ id: 'new', group: 'tools', label: t('add_a_question'), icon: 'i-lucide-plus', ...link(`${base}/new`, 'question', { question_id: 'new' }) }]),
        ...(questions.length < FORM_QUESTION_LIMITS.questions ? [{ id: 'copy', group: 'tools', label: t('copy_questions'), icon: 'i-lucide-copy', ...link(`${base}/copy`, 'questions-copy') }] : []),
      ],
      ...(questions.length ? { localization: { ...translationControl(locale, slug), organization_id: organization.id, resource_type: field.resourceType, resource_id: field.resourceId, resource_label: title,
        settings_path: `/dashboard/${encodeURIComponent(slug)}/website/preferences/localization`,
        fields: questions.flatMap(question => [
          { key: `${field.field}.${question.id}.label`, label: question.label, source: question.label },
          ...(question.help_text ? [{ key: `${field.field}.${question.id}.help_text`, label: t('value_1_help_text', { value_1: question.label }), source: question.help_text, multiline: true }] : []),
          ...question.choices.map(choice => ({ key: `${field.field}.${question.id}.choices.${choice.id}`, label: `${question.label} · ${choice.label}`, source: choice.label })),
        ]) } } : {}) }
  }

  const id = typeof query.question_id === 'string' ? query.question_id : ''
  const creating = id === 'new'
  const at = questions.findIndex(question => question.id === id)
  const question = at < 0 ? null : questions[at]!
  if (!creating && !question) throw new HTTPError({ statusCode: 404, message: t('page_not_found') })
  const index = creating ? questions.length : at
  const typeLabels = FORM_QUESTION_TYPE_LABELS(locale)
  const choiceTypes = FORM_QUESTION_TYPES.filter(isChoiceQuestionType)
  const key = (name: string) => `${prefix}.${index}.${name}`
  const fields: CatalogField[] = [
    { key: key('label'), label: t('question'), kind: 'textarea', value: question?.label ?? '', trim: true, max_length: FORM_QUESTION_LIMITS.label },
    { key: key('help_text'), label: t('help_text'), kind: 'textarea', value: question?.help_text ?? '', trim: true, optional: true, empty_as_null: true, max_length: FORM_QUESTION_LIMITS.helpText },
    { key: key('type'), label: t('answer_type'), kind: 'select', value: question?.type ?? 'short_text', choices: FORM_QUESTION_TYPES.map(value => ({ value, label: typeLabels[value].label })) },
    { key: key('choices'), label: t('options'), kind: 'records', value: JSON.stringify((question?.choices ?? []).map(choice => ({ id: choice.id, label: choice.label }))), optional: true,
      visible_when: [{ field: key('type'), values: [...choiceTypes] }],
      records: { item_label: t('option_value_1'), remove_label: t('remove_value_1'), add_label: t('add_option'), move_up_label: t('move_up'), move_down_label: t('move_down'), columns: [{ key: 'label', label: t('option_value_1'), kind: 'text' }] } },
    { key: key('required'), label: t('required'), hint: requiredHint, kind: 'toggle', value: String(question?.required ?? false) },
  ]
  // The edited question's options come from its own field, so a type without options sends none.
  const withEntry = [...questions]
  withEntry[index] = { ...(question ?? { type: 'short_text', required: false, help_text: null }), choices: [] } as FormQuestion
  const move = (direction: -1 | 1): CatalogRow[] => {
    const neighbor = questions[at + direction]
    if (!question || !neighbor) return []
    const next = [...questions]
    ;[next[at], next[at + direction]] = [neighbor, question]
    return [{ id: direction < 0 ? 'up' : 'down', group: 'main', label: t(direction < 0 ? 'move_up' : 'move_down'),
      action: { kind: 'request', label: t(direction < 0 ? 'move_up' : 'move_down'), return_to: base, requests: [request(next)] } }]
  }
  return { title: question?.label ?? t('new_question'), presentation: dashboardPresentation, back_to: base, groups: [{ id: 'main', label: '' }], fields,
    save_label: creating ? t('add') : t('save'),
    commit: { kind: 'submit_request', path: write(withEntry).path, method: write(withEntry).method, base: write(withEntry).body, return_to: base },
    rows: question ? [...move(-1), ...move(1), { id: 'remove', group: 'main', label: t('remove_question'), summary: t('answers_already_given_are_kept'),
      action: { kind: 'request', label: t('remove_question'), return_to: base, requests: [request(questions.filter(candidate => candidate.id !== question.id))] } }] : [] }
}
