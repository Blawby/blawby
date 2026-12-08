// node scripts/carry-live-assets.mjs <origin>: before `wrangler deploy`, copy into .output/public the content-hashed
// files the live version lists in /_nuxt/builds/assets.json and this build does not have.
//
// A Worker version serves only the static files uploaded with it, and a page rendered by one version asks
// whichever version is live for its chunks. Cloudflare's answer for a deploy is to include the assets older
// pages need in the new version (https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/).
// The list is this build's own files (nuxt.config.ts), so the new version keeps the one release before it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const origin = new URL(process.argv[2] ?? '').origin
const publicDir = resolve(import.meta.dirname, '../.output/public')
if (!existsSync(resolve(publicDir, '_nuxt/builds/assets.json'))) throw new Error(`${publicDir} has no _nuxt/builds/assets.json: build before carrying`)

const response = await fetch(`${origin}/_nuxt/builds/assets.json`, { cache: 'no-store', headers: { 'cache-control': 'no-cache' } })
// The live version was built before it listed its files, so it names nothing to carry.
if (response.status === 404) {
  console.log(`${origin} lists no assets (its build predates /_nuxt/builds/assets.json); nothing carried`)
  process.exit(0)
}
if (!response.ok) throw new Error(`${response.status} ${origin}/_nuxt/builds/assets.json`)
const live = await response.json()
if (!Array.isArray(live) || !live.every(path => typeof path === 'string' && /^\/_(?:nuxt|expo)\//.test(path) && !path.includes('..')))
  throw new Error(`${origin}/_nuxt/builds/assets.json is not a list of /_nuxt/ and /_expo/ paths`)

const missing = live.filter(path => !existsSync(resolve(publicDir, `.${path}`)))
const queue = [...missing]
await Promise.all(Array.from({ length: 16 }, async () => {
  for (let path = queue.shift(); path; path = queue.shift()) {
    const file = await fetch(`${origin}${path}`)
    if (!file.ok) throw new Error(`${file.status} ${origin}${path}`)
    const target = resolve(publicDir, `.${path}`)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, Buffer.from(await file.arrayBuffer()))
  }
}))
const own = JSON.parse(readFileSync(resolve(publicDir, '_nuxt/builds/assets.json'), 'utf8')).length
console.log(`${origin}: carried ${missing.length} of the live version's ${live.length} files beside this build's ${own}`)
