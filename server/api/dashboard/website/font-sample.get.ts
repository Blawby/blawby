import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import surfaceStyles from '~/build/public-surface-css.json'
import { isOrganizationFontPreset } from '~/shared/organization-fonts'
import { platformText } from '~/shared/platform-locales'

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/** Preview an unsaved preset through the public site's stylesheet, including its script fallback fonts. */
export default defineHandler(event => {
  const { font_preset, template } = getQuery(event)
  if (!isOrganizationFontPreset(font_preset) || (template !== 'tenant' && template !== 'platform')) {
    throw new HTTPError({ statusCode: 400, message: 'Invalid website font preview' })
  }
  const samples = ['en', 'th'].map(locale => {
    const heading = platformText(locale, 'cms.welcome_123')
    const body = platformText(locale, 'cms.book_a_table_browse_the_menu_or_send_us_a_message')
    return `<section lang="${locale}"><p class="heading">${escape(heading)}</p><p>${escape(body)}</p></section>`
  }).join('')
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="stylesheet" href="/_nuxt/${surfaceStyles[template]}">
    <style>
      :root{color-scheme:light dark}
      body{margin:0;padding:20px;font:400 16px/1.4 var(--font-sans);color:CanvasText;background:Canvas}
      p{margin:0}section+section{margin-top:16px}
      .heading{font-family:var(--font-heading);font-weight:var(--font-heading-weight);font-size:28px}
    </style></head><body class="${template}-theme" data-font-preset="${font_preset}">${samples}</body></html>`, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'",
      'x-robots-tag': 'noindex',
    },
  })
})
