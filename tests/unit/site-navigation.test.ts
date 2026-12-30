import assert from 'node:assert/strict'
import test from 'node:test'
import { parseSiteNavigation, resolveSiteNavigation, siteNavigationLabelKey, siteNavigationLabels, translateSiteNavigation, type SiteNavigation } from '~/utils/site-navigation'

const automatic: SiteNavigation = {
  header: [{ label: 'Blog', href: '/blog', external: false }],
  header_action: { label: 'Book', href: '/reservations', external: false },
  footer_columns: [{ title: 'Discover', links: [{ label: 'Blog', href: '/blog', external: false }] }],
}
const pageLinks = [{ id: 'page_about', path: '/about-us', title: 'About & Reviews' }]

test('a site with no stored navigation keeps its automatic links', () => {
  assert.deepEqual(resolveSiteNavigation(null, { pageLinks, automatic }), automatic)
  assert.deepEqual(resolveSiteNavigation(parseSiteNavigation({ header: null }), { pageLinks, automatic }), automatic)
})

test('a page link follows the page, and a page that is not published drops out', () => {
  const stored = parseSiteNavigation({
    header: [
      { target: { page_id: 'page_about' } },
      { target: { page_id: 'page_draft' } },
      { label: 'Industries', children: [{ target: { page_id: 'page_draft' } }] },
      { label: 'Upwork', target: { url: 'https://www.upwork.com/agencies/pcl' } },
    ],
  })
  const resolved = resolveSiteNavigation(stored, { pageLinks, automatic })
  assert.deepEqual(resolved.header, [
    { label: 'About & Reviews', href: '/about-us', external: false },
    { label: 'Upwork', href: 'https://www.upwork.com/agencies/pcl', external: true },
  ])
  assert.deepEqual(resolved.header_action, automatic.header_action)
})

test('a path or address needs a label, and a dropdown holds links only', () => {
  assert.throws(() => parseSiteNavigation({ header: [{ target: { path: '/blog' } }] }), /label is required/)
  assert.throws(() => parseSiteNavigation({ header: [{ label: 'x', target: { url: 'javascript:alert(1)' } }] }), /Enter a valid link: HTTP or HTTPS, email, phone, SMS, a site path or an in-page anchor/)
  assert.throws(() => parseSiteNavigation({ header: [{ label: 'x', children: [{ label: 'y', children: [] }] }] }), /target/)
})

test('a path stays on this site', () => {
  assert.throws(() => parseSiteNavigation({ header: [{ label: 'x', target: { path: '/\\example.org' } }] }), /Enter a valid link: HTTP or HTTPS, email, phone, SMS, a site path or an in-page anchor/)
  assert.throws(() => parseSiteNavigation({ header: [{ label: 'x', target: { path: '//example.org' } }] }), /Enter a valid link: HTTP or HTTPS, email, phone, SMS, a site path or an in-page anchor/)
})

test('navigation requires exact translations for every typed label and preserves page-owned titles', () => {
  const stored = parseSiteNavigation({
    header: [{ label: 'Industries', children: [{ label: 'Legal Practices', target: { path: '/legal' } }, { target: { page_id: 'page_about' } }] }],
    header_action: { label: 'Contact Us', target: { path: '/contact' } },
    footer_columns: [{ title: 'Inc. work', links: [{ label: 'Blog', target: { path: '/blog' } }] }],
  })
  assert.deepEqual(siteNavigationLabels(stored), ['Industries', 'Legal Practices', 'Contact Us', 'Inc. work', 'Blog'])
  assert.throws(() => translateSiteNavigation(stored, { Industries: 'Branchen' }), /Navigation translations are missing/)
  assert.throws(() => translateSiteNavigation(stored, undefined), /Navigation translations are missing/)
  const translated = translateSiteNavigation(stored, { Industries: 'Branchen', 'Legal Practices': 'Kanzleien', 'Contact Us': 'Kontakt', [siteNavigationLabelKey('Inc. work')]: 'Arbeit', Blog: 'Blog' })
  assert.deepEqual(resolveSiteNavigation(translated, { pageLinks, automatic }).header, [
    { label: 'Branchen', children: [{ label: 'Kanzleien', href: '/legal', external: false }, { label: 'About & Reviews', href: '/about-us', external: false }] },
  ])
  assert.equal(translated.header_action?.label, 'Kontakt')
  assert.equal(translated.footer_columns?.[0]?.title, 'Arbeit')
})


test('published navigation cannot execute unsupported targets already stored in URL or path fields', () => {
  for (const value of ['javascript:alert(1)', 'data:text/html,x', 'vbscript:msgbox(1)', 'file:///secret']) {
    for (const target of [{ url: value }, { path: value }]) {
      const resolved = resolveSiteNavigation({ header: [{ label: 'Open', target }], header_action: null, footer_columns: null }, { pageLinks, automatic })
      assert.deepEqual(resolved.header, [])
    }
  }
})


test('a URL record containing a site path stays internal in published navigation', () => {
  const stored = parseSiteNavigation({ header: [{ label: 'Contact', target: { url: '/contact' } }] })
  assert.deepEqual(resolveSiteNavigation(stored, { pageLinks, automatic }).header, [{ label: 'Contact', href: '/contact', external: false }])
})
