import { catalogNavigation } from '~/utils/product-presentation'
import { getVerticalCopy } from '~/utils/vertical-copy'
import { hasPublicLocationPages, isLegalPractice } from '~/utils/site-routing'
import { resolveSiteNavigation, type FooterColumn, type NavigationLink, type SiteNavigation } from '~/utils/site-navigation'

// The pages a footer column already names, so the owner's other pages are listed once.
const NAMED_ELSEWHERE = new Set(['/', '/about', '/schedule', '/contact', '/pricing', '/donate', '/blog', '/reviews', '/posts', '/qa', '/photos', '/reservations', '/locations', '/experiences', '/third-party-notices'])
// The site's own pages, in the order a visitor reads a practice or venue by.
const HEADER_ORDER = ['/services', '/experiences', '/pricing', '/about', '/donate']

/**
 * The site's header links, header button and footer columns: the owner's
 * where stored, otherwise worked out from the site's own pages and sections.
 */
export function useSiteNavigation() {
  const shell = useOrganizationShellState()
  const { organization } = useTenantOrganization()
  const { locale, t } = useI18n()

  return computed<SiteNavigation>(() => {
    const vertical = organization.vertical as string | undefined
    const sections = shell.sections.value
    const pageLinks = shell.page_links.value
    const consultation = shell.consultation.value
    const byPath = new Map(pageLinks.map(item => [item.path, item]))
    const link = (path: string, label: string): NavigationLink => ({ label, href: path, external: false })
    const pages = (paths: string[]) => paths.flatMap(path => byPath.get(path) ? [link(path, byPath.get(path)!.title)] : [])
    const inSection = (entries: Array<[keyof NonNullable<typeof sections>, string, string]>) =>
      entries.filter(([section]) => sections?.[section] === true).map(([, path, labelKey]) => link(path, t(labelKey)))
    const catalog = vertical ? catalogNavigation(vertical, sections, byPath.keys()) : []
    const legal = isLegalPractice(vertical)
    // A legal practice's offices are listed on its contact page; it has no locations route.
    const manyLocations = hasPublicLocationPages(vertical) && !legal && shell.locations.value.length > 1

    // A published page names its own link; a catalog surface with no page of its own uses the catalog's word.
    const header = catalog.map(item => link(item.path, byPath.get(item.path)?.title ?? t(item.labelKey)))
    for (const path of HEADER_ORDER) {
      const page = byPath.get(path)
      if (page && !header.some(item => item.href === path)) header.push(link(path, page.title))
    }
    if (sections?.blog) header.push(link('/blog', t('site.footer.blog')))
    if (sections?.careers) header.push(link('/careers', byPath.get('/careers')?.title || 'Careers'))
    if (sections?.reservations) header.push(link('/reservations', t('site.header.reservations')))
    if (manyLocations) header.push(link('/locations', t('site.header.locations')))
    header.push(link('/contact', byPath.get('/contact')?.title || t('site.header.contact')))

    // One action: a legal practice's consultation, or the venue's own next step.
    let header_action: NavigationLink | null = null
    if (consultation) {
      if (shell.can_schedule.value && consultation.schedule_path && consultation.cta_label) header_action = { ...link(consultation.schedule_path, consultation.cta_label), consultation: true }
    } else if (vertical) {
      const copy = getVerticalCopy(vertical, locale.value)
      const path = copy.ctaRoute
      const available = path === '/reservations' ? sections?.reservations : path === '/experiences' ? sections?.experiences : Boolean(path)
      if (available && copy.reserveCta) header_action = link(path, copy.reserveCta)
    }

    const ownPages = pageLinks
      .filter(item => !(item.path === '/careers' && sections?.careers === true) && !NAMED_ELSEWHERE.has(item.path) && !item.path.startsWith('/policies/') && !item.path.startsWith('/services/') && !catalog.some(entry => entry.path === item.path))
      .map(item => link(item.path, item.title))
    const footer_columns: FooterColumn[] = [
      {
        title: legal ? t('site.footer.services') : t('site.footer.heading_experience'),
        links: [
          ...catalog.map(item => link(item.path, t(item.labelKey))),
          ...pageLinks.filter(item => item.path.startsWith('/services/')).map(item => link(item.path, item.title)),
          ...inSection([['reservations', '/reservations', 'site.header.reservations'], ['photos', '/photos', 'site.footer.gallery']]),
        ],
      },
      {
        title: t('site.footer.heading_discover'),
        links: [
          ...pages(['/pricing', '/donate']),
          // The pages the owner wrote themselves, which no other column names.
          ...ownPages,
          ...inSection([['blog', '/blog', 'site.footer.blog'], ['reviews', '/reviews', 'site.footer.reviews'], ['posts', '/posts', 'site.footer.latest_updates'], ['qa', '/qa', 'site.footer.qa']]),
          ...(sections?.careers ? [link('/careers', byPath.get('/careers')?.title || 'Careers')] : []),
        ].filter((item, index, all) => all.findIndex(other => other.href === item.href) === index),
      },
      {
        title: t('site.footer.heading_connect'),
        links: [...pages(['/about', '/schedule', '/contact']), ...(manyLocations ? [link('/locations', t('site.footer.all_locations'))] : [])],
      },
    ].filter(column => column.links.length)

    return resolveSiteNavigation(shell.navigation.value, { pageLinks, automatic: { header, header_action, footer_columns } })
  })
}
