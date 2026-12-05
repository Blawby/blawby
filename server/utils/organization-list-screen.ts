import { HTTPError, type H3Event } from 'nitro'
import type { DashboardLayout, DashboardLayoutNode as Node, DashboardLayoutAction as Action, LayoutDocument } from '~/shared/dashboard-layout'
import { dashboardPresentation as p } from '~/shared/dashboard-presentation'
import { ACCOUNT_WORKSPACE_PICKER, accountScreenReference, accountWorkspaceDeletionPath } from '~/shared/account-screen'
import { WEBSITE_ONBOARDING_RESUME_ACTION } from '~/shared/onboarding-flow'
import { executeBatch } from '~/server/db'
import { prepareAccountWorkspaces } from '~/server/utils/account-workspaces'
import { cloudflareEnv } from '~/server/utils/api-response'
import { dashboardSessionUserQuery, getAuthSession, type DashboardAuthRead } from '~/server/utils/auth'
import { applicationLocale } from '~/server/utils/localization'
import { roleAllows } from '~/server/utils/member-access'
import { personalWorkspace } from '~/server/utils/workspace-description'
import { organizationRoleLabel } from '~/utils/organization-access'
import { platformText } from '~/shared/platform-locales'

type Route = Extract<Action, { kind: 'route' }>
const route = (to: string, document?: Route['document']): Route => ({ kind: 'route', to, document, presentation: 'page' })
const label = (id: string, text: string, style = 'text'): Node => ({ id, kind: 'text', text, style })
const group = (kind: 'row' | 'column', id: string, style: string, children: Node[]): Node => ({ kind, id, style, children })

const styles: DashboardLayout['styles'] = {
  header: { fill_width: true, gap: p.gap, align: 'start', padding_x: p.card_padding, padding_y: p.gap },
  body: { fill_width: true, align: 'stretch', padding_x: p.card_padding, padding_y: p.gap, gap: p.gap },
  line: { fill_width: true, gap: p.gap, align: 'center', min_height: 68 }, grow: { grow: true, gap: 2 },
  heading: { grow: true, foreground: 'text', font_family: 'Jost', font_weight: 700, font_size: 26, line_height: 32 },
  group: { foreground: 'secondary', font_family: 'Poppins', font_weight: 600, font_size: 13, line_height: 19, padding_y: 8 },
  bold: { foreground: 'text', font_family: 'Poppins', font_weight: 600, font_size: p.body_size, line_height: 21 },
  detail: { foreground: 'secondary', font_family: 'Poppins', font_size: 13, font_weight: 400, line_height: 19 },
  issue: { foreground: 'text', font_family: 'Poppins', font_weight: 600, font_size: p.body_size, line_height: 21, min_height: 44 },
  action: { foreground: 'text', min_height: 44, padding_x: 12, justify: 'center', align: 'center', radius: 22, border_width: 1, border_color: 'border', font_family: 'Poppins', font_weight: 600, font_size: 14, line_height: 20 },
  photo: { width: 48, height: 48, radius: 24, image_fit: 'contain' },
  avatar: { width: 48, height: 48, radius: 24, align: 'center', justify: 'center', background: 'card', border_width: 1, border_color: 'border', text_align: 'center', foreground: 'text', font_family: 'Jost', font_size: 18, font_weight: 600 },
  list: { fill_width: true, align: 'stretch' },
  empty: { width: 112, height: 112, image_fit: 'contain' }, center: { fill_width: true, align: 'center', gap: p.gap },
}

interface SetupRow { id: string; onboarding_status: string; dishes: number; unpriced: number; payments_ready: number }

/**
 * Every business the signed-in account belongs to, with what each still needs set up. Setup state is derived from
 * the records the editors already write, in the same batch as the list; completing the setup changes it on reload.
 */
export async function readOrganizationListScreen(event: H3Event): Promise<LayoutDocument & { session_id: string }> {
  const env = cloudflareEnv(event)
  const locale = applicationLocale(event)
  const text = (key: string, values: Record<string, string | number> = {}) => platformText(locale, `cms.${key}`, values)
  let plan: { queries: Parameters<typeof executeBatch>[1]; read: ReturnType<typeof prepareAccountWorkspaces>['read'] } | undefined
  const prepare = (user: Parameters<typeof prepareAccountWorkspaces>[1]) => {
    const workspaces = prepareAccountWorkspaces(event, user, { activeOnly: false, actions: true })
    const member = typeof user === 'string' ? { query: '?', params: [user] } : user
    const published = `FROM products p JOIN product_publications pp ON pp.product_id = p.id AND pp.organization_id = p.organization_id AND pp.published = 1
      WHERE p.organization_id = o.id AND p.kind = 'dish' AND p.active = 1`
    const setup = { query: `SELECT o.id, o.onboarding_status,
      (SELECT COUNT(*) ${published}) AS dishes,
      (SELECT COUNT(*) ${published} AND NOT EXISTS (SELECT 1 FROM product_variants v JOIN prices pr ON pr.product_variant_id = v.id AND pr.organization_id = v.organization_id AND pr.active = 1
        WHERE v.product_id = p.id AND v.organization_id = p.organization_id AND v.active = 1)) AS unpriced,
      EXISTS (SELECT 1 FROM stripe_connected_accounts s WHERE s.organization_id = o.id AND s.status = 'ready') AS payments_ready
      FROM member m JOIN organization o ON o.id = m.organizationId WHERE m.userId = ${member.query}`, params: [...member.params ?? []] }
    return { queries: [...workspaces.queries, setup], read: workspaces.read }
  }
  const document: DashboardAuthRead = { queries(token) { plan = prepare(dashboardSessionUserQuery(token)); return plan.queries } }
  const session = await getAuthSession(event, env, { document, forwardCookies: true, authoritative: true })
  if (!session || session.user.isAnonymous) throw new HTTPError({ statusCode: 401, statusMessage: 'Sign in to view your organizations' })
  plan ??= prepare(session.user.id)
  const results = document.results ?? await executeBatch(env.DB, plan.queries, { operation: 'Read organization list' })
  const { organizations, website_setup_action } = await plan.read(results.slice(0, -1))
  const states = new Map((results.at(-1)!.results as SetupRow[]).map(row => [row.id, row]))

  const issues: Node[] = []
  const rows: Node[] = []
  for (const organization of organizations) {
    const state = states.get(organization.id)!
    const name = organization.name
    const slug = encodeURIComponent(organization.slug)
    const found = (kind: string, text: string, to: string) => issues.push({ ...label(`setup:${organization.id}:${kind}`, text, 'issue'), role: 'listitem', action: route(to) })
    if (state.onboarding_status !== 'active') found('website', text('setup_website', { name }), WEBSITE_ONBOARDING_RESUME_ACTION.to)
    else if (organization.vertical === 'restaurant') {
      const manages = organization.catalog_access === 'products'
      if (manages && !state.dishes) found('menu', text('setup_no_menu', { name }), `/dashboard/${slug}/products?kind=dish`)
      if (manages && state.unpriced) found('prices', text('setup_unpriced_dishes', { name, count: state.unpriced }), `/dashboard/${slug}/products?kind=dish`)
      if (state.dishes && !state.payments_ready && await roleAllows({ organizationId: organization.id, role: organization.role, permissions: { payments: ['integration'] } })) {
        found('payments', text('setup_no_payments', { name }), `/dashboard/${slug}/payments`)
      }
    }
    const open = organization.workspace.sections[0]!
    const portrait: Node = organization.image_url
      ? { kind: 'image', id: `organization-logo:${organization.id}`, url: organization.image_url, accessibility_label: name, style: 'photo' }
      : label(`organization-initial:${organization.id}`, name.slice(0, 1).toLocaleUpperCase(locale), 'avatar')
    const content: Node = { ...group('row', `organization-open:${organization.id}`, 'line', [
      portrait,
      group('column', `organization-summary:${organization.id}`, 'grow', [
        label(`organization-name:${organization.id}`, name, 'bold'),
        label(`organization-role:${organization.id}`, `${organization.workspace.label} · ${organizationRoleLabel(organization.role, locale)}`, 'detail'),
      ]),
    ]), accessibility_label: name, action: route(open.to, open.document) }
    const row = group('column', `organization:${organization.id}`, 'list', [content])
    row.role = 'listitem'
    if (organization.can_delete) {
      const removeTo = accountWorkspaceDeletionPath(organization.id)
      row.children!.push({ ...label(`organization-delete:${organization.id}`, text('delete_organization'), 'detail'), action: route(removeTo, accountScreenReference(removeTo)) })
    }
    rows.push(row)
  }
  const personal = personalWorkspace(locale).sections[0]!
  rows.push({ ...group('column', 'organization-personal', 'list', [{ ...group('row', 'organization-personal-open', 'line', [
    group('column', 'organization-personal-summary', 'grow', [label('organization-personal-name', personalWorkspace(locale).label, 'bold')]),
  ]), action: route(personal.to, personal.document) }]), role: 'listitem' })

  const title = platformText(locale, 'cms_metadata.account.organizations')
  const heading: Node[] = [{ ...label('organizations-title', title, 'heading'), role: 'heading' }]
  if (website_setup_action) heading.push({ ...label('organizations-setup', website_setup_action.label, 'action'),
    action: { ...route(`${website_setup_action.to}?${new URLSearchParams({ returnTo: ACCOUNT_WORKSPACE_PICKER.to })}`), native: 'website-onboarding' } })
  const body: Node[] = []
  if (issues.length) body.push(label('setup-title', text('setup_needed'), 'group'), { ...group('column', 'setup-list', 'list', issues), role: 'list' })
  if (organizations.length) body.push({ ...group('column', 'organization-list', 'list', rows), role: 'list' })
  else body.push(group('column', 'organizations-empty', 'center', [
    { kind: 'image', id: 'organizations-empty-image', style: 'empty', url: '/images/empty-states/homes.webp' },
    label('organizations-empty-title', text('no_organizations_yet'), 'bold'),
    { ...group('column', 'organization-list', 'list', rows), role: 'list' },
  ]))
  return {
    session_id: session.session.id,
    screen: { title, presentation: p, layout: { styles, header: group('row', 'organizations-header', 'header', heading), body: group('column', 'organizations-body', 'body', body) } },
  }
}
