import { isInternalRoute, isSiteLink, siteHref } from '../shared/site-link'
import type { PublicPageLink } from '~/types/public-site'

/**
 * A site's navigation: the header's links (a link, or a dropdown group of
 * links), the header's button and the footer's link columns. The owner stores
 * any of the three; a part left unset is worked out from the site's own pages
 * and sections, so a site that never edits its navigation reads as before.
 * Legal links are not part of it: the footer always carries them.
 */
export type SiteNavigationTarget = { page_id: string } | { path: string } | { url: string }
export interface StoredNavigationLink { label?: string | null, target: SiteNavigationTarget }
export interface StoredNavigationGroup { label: string, children: StoredNavigationLink[] }
export type StoredNavigationItem = StoredNavigationLink | StoredNavigationGroup
export interface StoredFooterColumn { title: string, links: StoredNavigationLink[] }
export interface StoredSiteNavigation {
  header: StoredNavigationItem[] | null
  header_action: (StoredNavigationLink & { label: string }) | null
  footer_columns: StoredFooterColumn[] | null
}

/** A link a visitor follows: a path on this site (localized by the renderer) or an outside address. */
export interface NavigationLink { label: string, href: string, external: boolean, consultation?: boolean }
export type NavigationItem = NavigationLink | { label: string, children: NavigationLink[] }
export interface FooterColumn { title: string, links: NavigationLink[] }
export interface SiteNavigation { header: NavigationItem[], header_action: NavigationLink | null, footer_columns: FooterColumn[] }

export const isNavigationGroup = (item: NavigationItem): item is { label: string, children: NavigationLink[] } => 'children' in item

const LIMITS = { header: 8, children: 12, columns: 4, links: 12, label: 40 }

function text(value: unknown, field: string, required: boolean): string | null {
  if (value === undefined || value === null || value === '') {
    if (required) throw new Error(`${field} is required`)
    return null
  }
  if (typeof value !== 'string') throw new Error(`${field} must be text`)
  const trimmed = value.trim()
  if (required && !trimmed) throw new Error(`${field} is required`)
  if (trimmed.length > LIMITS.label) throw new Error(`${field} must be ${LIMITS.label} characters or fewer`)
  return trimmed || null
}

function target(value: unknown, field: string): SiteNavigationTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${field} must name a page_id, a path or a url`)
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length !== 1) throw new Error(`${field} must name exactly one of page_id, path or url`)
  const [key] = keys
  const raw = record[key!]
  if (typeof raw !== 'string' || !raw.trim()) throw new Error(`${field}.${key} must be text`)
  const value_ = raw.trim()
  if (key === 'page_id') return { page_id: value_ }
  if (key === 'path') {
    if (!value_.startsWith('/') || value_.startsWith('//') || /[\\\s]/.test(value_)) throw new Error('Enter a valid link: HTTP or HTTPS, email, phone, SMS, a site path or an in-page anchor.')
    return { path: value_ }
  }
  if (key === 'url') {
    if (!isSiteLink(value_)) throw new Error('Enter a valid link: HTTP or HTTPS, email, phone, SMS, a site path or an in-page anchor.')
    return { url: value_ }
  }
  throw new Error(`${field} must name a page_id, a path or a url`)
}

function link(value: unknown, field: string): StoredNavigationLink {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${field} must be a link`)
  const record = value as Record<string, unknown>
  const to = target(record.target, `${field}.target`)
  // A page link may take the page's own title; a path or an address has nothing else to call it.
  const label = text(record.label, `${field}.label`, !('page_id' in to))
  return label ? { label, target: to } : { target: to }
}

function list<T>(value: unknown, field: string, max: number, item: (entry: unknown, field: string) => T): T[] {
  if (!Array.isArray(value)) throw new Error(`${field} must be a list`)
  if (value.length > max) throw new Error(`${field} may hold at most ${max} entries`)
  return value.map((entry, index) => item(entry, `${field}[${index}]`))
}

/** The owner's navigation, checked; any part may be null to use the site's own. Throws with the field that is wrong. */
export function parseSiteNavigation(value: unknown): StoredSiteNavigation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('navigation must be an object')
  const record = value as Record<string, unknown>
  const unknown = Object.keys(record).find(key => !['header', 'header_action', 'footer_columns'].includes(key))
  if (unknown) throw new Error(`navigation.${unknown} is not a navigation field`)
  const header = record.header == null ? null : list(record.header, 'navigation.header', LIMITS.header, (entry, field) => {
    const item = entry as Record<string, unknown> | null
    if (item && typeof item === 'object' && 'children' in item) {
      return { label: text(item.label, `${field}.label`, true)!, children: list(item.children, `${field}.children`, LIMITS.children, link) }
    }
    return link(entry, field)
  })
  const action = record.header_action == null ? null : link(record.header_action, 'navigation.header_action')
  if (action && !action.label) throw new Error('navigation.header_action.label is required')
  const footer = record.footer_columns == null ? null : list(record.footer_columns, 'navigation.footer_columns', LIMITS.columns, (entry, field) => {
    const column = entry as Record<string, unknown> | null
    if (!column || typeof column !== 'object') throw new Error(`${field} must be a column`)
    return { title: text(column.title, `${field}.title`, true)!, links: list(column.links, `${field}.links`, LIMITS.links, link) }
  })
  return { header, header_action: action as StoredSiteNavigation['header_action'], footer_columns: footer }
}

/** Every outside address the navigation links to. */
export function siteNavigationUrls(value: StoredSiteNavigation | null): string[] {
  const links = [
    ...(value?.header ?? []).flatMap(item => 'children' in item ? item.children : [item]),
    ...(value?.header_action ? [value.header_action] : []),
    ...(value?.footer_columns ?? []).flatMap(column => column.links),
  ]
  return links.flatMap(entry => 'url' in entry.target ? [entry.target.url] : [])
}

/** Every label the owner typed, once each: what a translation of the navigation translates. */
export function siteNavigationLabels(value: StoredSiteNavigation | null): string[] {
  const labels = [
    ...(value?.header ?? []).flatMap(item => 'children' in item ? [item.label, ...item.children.map(child => child.label)] : [item.label]),
    value?.header_action?.label,
    ...(value?.footer_columns ?? []).flatMap(column => [column.title, ...column.links.map(link => link.label)]),
  ]
  return [...new Set(labels.filter((label): label is string => typeof label === 'string' && label.length > 0))]
}

/** A label's key in a translation: the label itself, with "." and "%" escaped so it is one path segment. */
export const siteNavigationLabelKey = (label: string) => label.replace(/%/g, '%25').replace(/\./g, '%2E')

/** The current source labels whose exact translations still need to be authored. */
export function missingSiteNavigationTranslations(value: StoredSiteNavigation | null, translations: unknown): string[] {
  const values = translations !== null && typeof translations === 'object' && !Array.isArray(translations)
    ? translations as Record<string, unknown> : null
  return siteNavigationLabels(value).map(siteNavigationLabelKey).filter(key =>
    !values || !Object.hasOwn(values, key) || typeof values[key] !== 'string' || !values[key].trim(),
  )
}

/** The navigation in another language: each typed label replaced by its translation where one exists. */
export function translateSiteNavigation(value: StoredSiteNavigation, translations: unknown): StoredSiteNavigation {
  const missing = missingSiteNavigationTranslations(value, translations)
  if (missing.length) throw new Error(`Navigation translations are missing: ${missing.join(', ')}`)
  const t = <T extends string | null | undefined>(label: T): T => {
    if (!label) return label
    return (translations as Record<string, string>)[siteNavigationLabelKey(label)] as T
  }
  const link = (entry: StoredNavigationLink): StoredNavigationLink => ({ ...entry, label: t(entry.label) })
  return {
    header: value.header?.map(item => 'children' in item ? { label: t(item.label), children: item.children.map(link) } : link(item)) ?? null,
    header_action: value.header_action ? { ...value.header_action, label: t(value.header_action.label) } : null,
    footer_columns: value.footer_columns?.map(column => ({ title: t(column.title), links: column.links.map(link) })) ?? null,
  }
}

/** A short fingerprint of the stored navigation, so a write can refuse to replace a version it did not read. */
export function siteNavigationRevision(value: StoredSiteNavigation | null): string {
  const source = JSON.stringify(value ?? null)
  let hash = 2166136261
  for (let index = 0; index < source.length; index++) hash = Math.imul(hash ^ source.charCodeAt(index), 16777619)
  return `nav_${(hash >>> 0).toString(36)}`
}

/** The site's navigation: the owner's parts where stored, the site's own otherwise. Links to pages that are not published are left out. */
export function resolveSiteNavigation(stored: StoredSiteNavigation | null, input: { pageLinks: PublicPageLink[], automatic: SiteNavigation }): SiteNavigation {
  const pages = new Map(input.pageLinks.map(page => [page.id, page]))
  const follow = (entry: StoredNavigationLink): NavigationLink | null => {
    if ('page_id' in entry.target) {
      const page = pages.get(entry.target.page_id)
      return page && siteHref(page.path) ? { label: entry.label || page.title, href: page.path, external: false } : null
    }
    if ('url' in entry.target) {
      const href = siteHref(entry.target.url)
      return href ? { label: entry.label!, href, external: !isInternalRoute(href) } : null
    }
    return siteHref(entry.target.path) ? { label: entry.label!, href: entry.target.path, external: false } : null
  }
  const links = (entries: StoredNavigationLink[]) => entries.map(follow).filter((entry): entry is NavigationLink => entry !== null)
  const header = stored?.header
    ? stored.header.flatMap((item): NavigationItem[] => {
      if ('children' in item) {
        const children = links(item.children)
        return children.length ? [{ label: item.label, children }] : []
      }
      const followed = follow(item)
      return followed ? [followed] : []
    })
    : input.automatic.header
  return {
    header,
    header_action: stored?.header_action ? follow(stored.header_action) : input.automatic.header_action,
    footer_columns: stored?.footer_columns
      ? stored.footer_columns.map(column => ({ title: column.title, links: links(column.links) })).filter(column => column.links.length)
      : input.automatic.footer_columns,
  }
}
