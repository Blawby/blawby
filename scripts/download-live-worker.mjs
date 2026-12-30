// node scripts/download-live-worker.mjs <worker name> <directory>: write the modules of the version the Worker serves into <directory> and print
// its entry module's path, for `wrangler deploy <entry> --no-bundle`.
//
// A deploy that changes the page and its files at once has pages from one version asking the other for files it never had: Cloudflare
// reaches every location over a few seconds, and a browser's page and script requests can be served by different versions even at 100%.
// Cloudflare's sequence (https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/) is to "first deploy the
// existing HTML with both releases' asset files", then change the HTML. The existing HTML is the live version's code, read here
// (https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/content/methods/get/).
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const [name, directory] = process.argv.slice(2)
if (!name || !directory) throw new Error('Usage: node scripts/download-live-worker.mjs <worker name> <directory>')
const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = process.env
if (!account || !token) throw new Error('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required')
const script = `https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/${name}`
const read = async (url) => {
  const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } })
  if (response.status !== 200) throw new Error(`${response.status} ${url}: ${await response.text()}`)
  return response
}

const [deployment] = (await (await read(`${script}/deployments`)).json()).result.deployments
const [live, ...split] = deployment.versions
if (split.length || live.percentage !== 100) throw new Error(`${name} is split across ${deployment.versions.map(({ version_id, percentage }) => `${version_id}@${percentage}%`).join(', ')}`)
const content = await read(`${script}/content/v2?version=${live.version_id}`)
const entry = content.headers.get('cf-entrypoint')
if (!entry) throw new Error(`${name} version ${live.version_id} names no entry module`)
mkdirSync(directory, { recursive: true })
for (const [module, file] of await content.formData()) writeFileSync(resolve(directory, module), Buffer.from(await file.arrayBuffer()))
console.error(`${name}: live version ${live.version_id}`)
console.log(resolve(directory, entry))
