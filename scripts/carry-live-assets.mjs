// node scripts/carry-live-assets.mjs <page URL>...: before `wrangler deploy`, copy into the build's assets directory every
// build file the live version's pages reach and this build does not have.
//
// A Worker version serves only the static files uploaded with it, and a page rendered by one version asks whichever version is
// live for its chunks. Cloudflare's answer for a deploy is to include the assets older pages need in the new version
// (https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/). The live pages name their entry scripts;
// the crawl follows what those scripts and stylesheets load, so it carries the live version's files and none older.
//
// Pages on the first URL's origin are read signed in as CANARY_LOGIN_EMAIL, since the dashboard is served only to members.
// Any response that is not 200, a reference to another host or a page without an entry script fails.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const pages = process.argv.slice(2).map(url => new URL(url))
if (!pages.length) throw new Error('Name the live pages to read: node scripts/carry-live-assets.mjs <page URL>...')
const { CANARY_LOGIN_EMAIL: email, CANARY_LOGIN_PASSWORD: password } = process.env
if (!email || !password) throw new Error('CANARY_LOGIN_EMAIL and CANARY_LOGIN_PASSWORD are required to read the dashboard')
const publicDir = resolve(process.env.ASSETS_DIRECTORY ?? resolve(import.meta.dirname, '../.output/public'))
if (!existsSync(resolve(publicDir, '_nuxt'))) throw new Error(`${publicDir} has no _nuxt directory: build before carrying`)

const origin = pages[0].origin
const signIn = await fetch(`${origin}/api/auth/sign-in/email`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ email, password }) })
if (signIn.status !== 200) throw new Error(`${signIn.status} ${signIn.url}`)
const cookie = signIn.headers.getSetCookie().map(each => each.split(';')[0]).join('; ')

const read = async (url, init) => {
  const response = await fetch(url, { redirect: 'manual', cache: 'no-store', ...init })
  if (response.status !== 200) throw new Error(`${response.status} ${url}`)
  return response
}

const cssUrl = /url\(\s*["']?([^"')\s]+)["']?\s*\)/g

// path -> URL it is read from; every file is read once, from the host whose page named it first.
const files = new Map()
const add = (url, from) => {
  if (url.origin !== from.origin) throw new Error(`${from.href} names ${url.href} on another host`)
  const path = url.pathname.split('/').map(segment => {
    const name = decodeURIComponent(segment)
    if (name.includes('/') || name.includes('\\')) throw new Error(`Invalid asset path: ${url.pathname}`)
    return name
  }).join('/')
  if (files.has(path)) return
  // Cloudflare redirects raw characters such as @ to their encoded spelling.
  url.pathname = path.split('/').map(encodeURIComponent).join('/')
  files.set(path, url)
}

for (const page of pages) {
  const html = await (await read(page, page.origin === origin ? { headers: { cookie } } : {})).text()
  const named = [...html.matchAll(/<(script|link)\b[^>]*?\b(?:src|href)="(\/(?:_nuxt|_expo|assets)\/[^"]+)"/g)]
  if (!named.some(([, tag, path]) => tag === 'script' && /^\/(?:_nuxt\/[^/]+|_expo\/static\/js\/web\/entry-[^/]+)\.js$/.test(path)))
    throw new Error(`${page.href} has no entry script`)
  for (const [, , path] of named) add(new URL(path, page), page)
  // The dashboard inlines its font CSS, including subsets it does not preload.
  for (const [, style] of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g))
    for (const [, path] of style.matchAll(cssUrl)) if (path.startsWith('/_expo/')) add(new URL(path, page), page)
  // The Nuxt app reads its build's route rules from /_nuxt/builds/meta/<buildId>.json.
  if (named.some(([, , path]) => path.startsWith('/_nuxt/'))) {
    const buildId = html.match(/\bbuildId:"([^"]+)"/)?.[1]
    if (!buildId) throw new Error(`${page.href} loads the Nuxt app without a buildId`)
    add(new URL(`/_nuxt/builds/meta/${buildId}.json`, page), page)
  }
}

// What each kind of file loads. A Vite chunk names the chunks beside it as `./<hash>.js` and the stylesheets, fonts and workers it emitted
// as `assets/<name>-<hash>.<ext>`, a file imported by URL as `new URL('<file>', import.meta.url)`, and the surface stylesheets by absolute
// path; a library's own relative strings (pdf.js's Node-only `./pdf.worker.mjs`) are not requests. Metro chunks name chunks and assets by
// absolute path. A stylesheet's url() is relative to the stylesheet.
const references = (path, text) => {
  if (path.startsWith('/_nuxt/') && path.endsWith('.js')) return [
    ...text.matchAll(/["'`](\.\/[\w-]{8}\.js)["'`]/g),
    ...text.matchAll(/["'`](?:\.\/)?(assets\/[\w.@-]+-[\w-]{8}\.\w+)["'`]/g),
    ...text.matchAll(/new URL\(["'`]([^"'`$]+)["'`],import\.meta\.url\)/g),
    ...text.matchAll(/["'`](\/_nuxt\/[^"'`\s$]+)["'`]/g),
  ].map(match => match[1])
  if (path.startsWith('/_expo/') && path.endsWith('.js')) return [...text.matchAll(/"(\/(?:_expo|assets)\/[^"\s]+)"/g)].map(match => match[1])
  if (path.endsWith('.css'))
    return [...text.matchAll(cssUrl)].map(match => match[1]).filter(ref => !/^(?:data:|#|https?:)/.test(ref))
  return []
}

let carried = 0, bytes = 0, done = 0
// Each round reads the files the last round named for the first time.
for (let round = [...files.keys()]; round.length;) {
  const known = files.size
  const queue = [...round]
  await Promise.all(Array.from({ length: 16 }, async () => {
    for (let path = queue.shift(); path; path = queue.shift()) {
      const url = files.get(path)
      const body = Buffer.from(await (await read(url)).arrayBuffer())
      for (const ref of references(path, body.toString('utf8'))) {
        const next = new URL(ref, url)
        next.search = ''
        next.hash = ''
        add(next, url)
      }
      const target = resolve(publicDir, `.${path}`)
      if (existsSync(target)) continue
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, body)
      carried++
      bytes += body.length
    }
  }))
  done += round.length
  round = [...files.keys()].slice(known)
}
console.log(`${pages.map(page => page.href).join(' ')}: the live version reaches ${done} files; carried ${carried} (${(bytes / 1048576).toFixed(1)} MiB) this build does not have`)
