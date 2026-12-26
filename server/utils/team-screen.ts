import { memberProfilePlan } from '~/server/utils/account-screen'
import { HTTPError, type H3Event } from 'nitro'
import { BATCH_VIEWER, memberAccessPrincipal, roleAllows } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { editorProductPane } from '~/server/utils/dashboard-editor-resources'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { prepareMemberSchedulingList } from '~/server/domain/member-scheduling'
import { listingAccessGrantsFromRows, listingAccessGrantsQuery, staffAccessWritesEnabled } from '~/server/domain/listing-access'
import { prepareHomeTeam } from '~/server/domain/home-cleaning'
import { stayAccessFor } from '~/server/domain/stays'
import { isOrganizationRole, listingAccessDefinitions, organizationRoleDefinitions } from '~/utils/organization-access'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { listingScreenEndpoint } from '~/shared/catalog-routes'

/** Who looks after a listing: its host, which members can reach it, and who cleans it in order. */
export function teamScreenPane(event: H3Event, slug: string, productId: string, screen: string): MemberPane<CatalogScreenDocument> | null {
  if (screen !== 'team' && !screen.startsWith('team/')) return null
  const [, leaf, id] = screen.split('/')
  const members = prepareMemberSchedulingList({ sql: BATCH_VIEWER.organization }, BATCH_VIEWER)
  const grants = listingAccessGrantsQuery({ sql: BATCH_VIEWER.organization }, productId)
  // Who cleans a stay shows on the team's index and its cleaning screens.
  const team = !leaf || leaf === 'cleaning' ? prepareHomeTeam(productId) : null
  // A home's host card: the profile of the member looking after it. Other kinds have no host, so the member read finds nobody.
  const profile = !leaf ? memberProfilePlan({ sql: BATCH_VIEWER.organization }, { sql: `(SELECT c.assigned_member_id FROM product_booking_configs c JOIN products p ON p.organization_id = c.organization_id AND p.id = c.product_id
    WHERE c.product_id = ? AND c.organization_id = ${BATCH_VIEWER.organization} AND p.kind = 'stay')`, params: [productId] }, applicationLocale(event)) : null
  const editor = editorProductPane(slug, productId, [...members.queries, grants, ...team?.queries ?? [], ...profile ? [profile.query] : []])
  return { slug, statements: editor.statements, read: async resources => {
    const { env, organization, rows, product } = await editor.read(resources)
    const locale = applicationLocale(event)
    const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
    const people = members.read(rows.slice(0, 1)).members
    const granted = listingAccessGrantsFromRows(rows[1]!.results)
    const stay = product.kind === 'stay'
    const owner = organization.role.split(',').includes('owner')
    const canInvite = await roleAllows({ organizationId: organization.id, role: organization.role, permissions: { invitation: ['create'] } })
    const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
    const index = `${base}/team`
    const org = encodeURIComponent(organization.id)
    const document = (to: string): CatalogRow['document'] => ({ kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, to) })
    const form = (title: string, fields: CatalogField[], path: string, method: 'PUT' | 'PATCH', baseBody: Record<string, unknown>, returnTo: string, lead?: string): CatalogScreenDocument => ({
      title, presentation: dashboardPresentation, rows: [], fields, save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true, ...(lead ? { lead } : {}),
      commit: { kind: 'submit_request', path, method, return_to: returnTo, base: baseBody },
    })
    const nameOf = (memberId: string) => {
      const member = people.find(member => member.id === memberId)
      if (!member) throw new HTTPError({ statusCode: 404, message: t('assigned_member_not_found_in_this_business') })
      return member.name
    }

    // The access levels a member's roles allow, and the one saved, as choices that each carry the body the participants operation takes.
    const writes = staffAccessWritesEnabled(env)
    const cohosts = owner ? people.filter(member => accessChoices(member).length > 1) : []
    function accessChoices(member: { id: string; role: string }) {
      const saved = granted.find(grant => grant.member_id === member.id)?.access
      const roles = member.role.split(',').map(role => role.trim()).filter(isOrganizationRole)
      const levels = new Set(writes ? roles.flatMap(role => organizationRoleDefinitions(locale)[role].access) : [])
      const messaging = saved === 'messaging' || (!writes && roles.some(role => role === 'owner' || role === 'admin' || role === 'member'))
      return [{ value: 'none', label: t('no_additional_access'), body: { access: null } },
        ...[...levels].map(value => ({ value, label: listingAccessDefinitions(locale)[value], body: { access: value } })),
        ...(messaging ? [{ value: 'messaging', label: t('messaging'), body: { access: 'messaging' } }] : []),
        ...(!writes && saved && saved !== 'messaging' ? [{ value: saved, label: listingAccessDefinitions(locale)[saved], body: { access: saved } }] : [])]
    }
    const accessSummary = (memberId: string) => accessChoices(people.find(member => member.id === memberId)!).find(choice => choice.value === (granted.find(grant => grant.member_id === memberId)?.access ?? 'none'))?.label ?? ''

    // Who cleans a stay, for the people who manage it.
    const access = stay ? await stayAccessFor(memberAccessPrincipal(organization, { env, event })) : null
    const cleaning = access?.manage && team ? team.read(rows.slice(2, 2 + team.queries.length), access) : null
    const cleaningPath = `/api/dashboard/stay-homes/${encodeURIComponent(productId)}/cleaning?org=${encodeURIComponent(slug)}`

    if (!leaf) {
      const items: CatalogRow[] = []
      // The host's profile row exists only while they are a member, so a home whose host has left shows its assignment rows and no card.
      const cards = stay && profile && rows.at(-1)!.results.length ? [profile.read(rows.at(-1)!)] : []
      if (stay) items.push({ id: 'host', label: t('looked_after_by'), summary: cards[0]?.label ?? t('unassigned'), to: `${index}/host`, document: document('team/host') })
      for (const member of cohosts) items.push({ id: `access-${member.id}`, label: member.name, summary: accessSummary(member.id), to: `${index}/access/${encodeURIComponent(member.id)}`, document: document(`team/access/${member.id}`), avatar: true, image: member.image })
      if (cleaning) items.push({ id: 'cleaning', label: t('cleaning'), summary: cleaning.cleaner_ids.filter(member => people.some(person => person.id === member)).map(nameOf).join(', ') || t('no_cleaner_on_this_home_s_team_yet'), to: `${index}/cleaning`, document: document('team/cleaning') })
      return { title: stay ? t('looked_after_by') : t('team'), presentation: dashboardPresentation, fields: [], back_to: base, rows: items,
        cards: [...cards, ...(canInvite ? [{ id: 'invite', label: t('invite_a_team_member'), icon: 'i-lucide-user-plus', card_style: 'offer' as const, to: `/dashboard/${encodeURIComponent(slug)}/team/invite?listing_id=${encodeURIComponent(productId)}` }] : [])],
        ...(stay ? { lead: t('choose_the_host_responsible_for_this_home_s_stays_and_guest_conversations') } : {}) }
    }
    if (leaf === 'host') {
      if (!stay) throw new HTTPError({ statusCode: 404, message: 'Team screen not found' })
      return form(t('looked_after_by'), [{ key: 'stay.assigned_member_id', label: t('looked_after_by'), kind: 'radio', value: product.stay?.assigned_member_id ?? '', choices: people.map(member => ({ value: member.id, label: member.name })) }],
        `/api/editor/organizations/${org}/products/${encodeURIComponent(productId)}`, 'PATCH', { updated_at: product.updated_at }, index, t('choose_the_host_responsible_for_this_home_s_stays_and_guest_conversations'))
    }
    if (leaf === 'access') {
      const member = cohosts.find(candidate => candidate.id === id)
      if (!member) throw new HTTPError({ statusCode: 404, message: 'Team screen not found' })
      return form(member.name, [{ key: 'access', label: t(stay ? 'listing_access' : 'team'), kind: 'radio', value: granted.find(grant => grant.member_id === member.id)?.access ?? 'none', choices: accessChoices(member) }],
        `/api/messages/listings/${encodeURIComponent(productId)}/participants?organization_id=${org}`, 'PUT', { member_id: member.id }, index)
    }
    if (leaf === 'cleaning' && cleaning) {
      const order = cleaning.cleaner_ids
      if (!id) return { title: t('cleaning'), presentation: dashboardPresentation, fields: [], back_to: index,
        ...(order.length && (cleaning.offer_cleans_to_all || cleaning.offer_cleans_on_decline) ? {} : {
          lead: t(order.length ? 'each_clean_goes_to_the_first_can_t_do_it_hands_it' : 'cleans_go_to_value_1_give_a_member_with_the_cleaner_role', { value_1: cleaning.host.name }),
        }),
        ...(order.length ? {} : { empty_title: t('no_cleaner_on_this_home_s_team_yet'), empty_illustration: '/images/empty-states/team.webp' }),
        rows: [...order.map((memberId, position): CatalogRow => ({ id: memberId, label: nameOf(memberId), summary: String(position + 1), to: `${index}/cleaning/${encodeURIComponent(memberId)}`, document: document(`team/cleaning/${memberId}`) })),
          ...(order.length ? [{ id: 'offer', label: t('offer_each_clean_to_all_cleaners'), summary: t('the_first_to_accept_takes_it'), value: cleaning.offer_cleans_to_all ? t('on') : t('off_ca7981'), to: `${index}/cleaning/offer`, document: document('team/cleaning/offer') }] : []),
          ...(order.length && !cleaning.offer_cleans_to_all ? [{ id: 'decline', label: t('offer_declined_cleans_to_other_cleaners'), summary: t('the_first_to_accept_takes_it'), value: cleaning.offer_cleans_on_decline ? t('on') : t('off_ca7981'), to: `${index}/cleaning/decline`, document: document('team/cleaning/decline') }] : [])] }
      if (id === 'offer' || id === 'decline') {
        const field = id === 'offer' ? 'offer_cleans_to_all' : 'offer_cleans_on_decline'
        const label = t(id === 'offer' ? 'offer_each_clean_to_all_cleaners' : 'offer_declined_cleans_to_other_cleaners')
        return form(label, [{ key: field, label, kind: 'toggle', value: String(cleaning[field]) }],
          cleaningPath, 'PUT', {}, `${index}/cleaning`, t('the_first_to_accept_takes_it'))
      }
      const at = order.indexOf(id)
      if (at < 0) throw new HTTPError({ statusCode: 404, message: 'Team screen not found' })
      // One choice per position, each carrying the whole order that puts this cleaner there.
      const without = order.filter(memberId => memberId !== id)
      return form(nameOf(id), [{ key: 'position', label: t('cleaning'), kind: 'radio', value: String(at),
        choices: order.map((_, position) => ({ value: String(position), label: String(position + 1), body: { cleaner_ids: [...without.slice(0, position), id, ...without.slice(position)] } })) }],
      cleaningPath, 'PUT', {}, `${index}/cleaning`)
    }
    throw new HTTPError({ statusCode: 404, message: 'Team screen not found' })
  } }
}
