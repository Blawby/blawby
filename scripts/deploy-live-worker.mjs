// node scripts/deploy-live-worker.mjs <worker name> <origin> [wrangler environment]: before this build's code is deployed, deploy the code the
// Worker serves now with this build's assets (.output/public: the new files and the live ones carried into it).
//
// A page and its script requests can be served by different versions while a deploy reaches every location, even at 100%
// (https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/). Pages from the old version find their files in the new one
// (scripts/carry-live-assets.mjs); pages from the new version find theirs in an old one only if that version was given them first. Cloudflare's
// sequence is to "first deploy the existing HTML with both releases' asset files", then change the HTML: this script is that first deploy.
//
// It never changes what the running code is bound to. The live code is uploaded as a version that is not deployed, and the bindings and settings
// Cloudflare records for it are compared with the live version's. Only an identical version is deployed. A release that changes a binding, the
// placement, the compatibility settings or a Durable Object migration deploys its code without this step and says so with a warning.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { unstable_readConfig } from 'wrangler'

const [name, origin, env] = process.argv.slice(2)
if (!name || !origin) throw new Error('Usage: node scripts/deploy-live-worker.mjs <worker name> <origin> [wrangler environment]')
const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = process.env
if (!account || !token) throw new Error('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required')
const script = `https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/${name}`
const read = async (url) => {
  const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } })
  if (response.status !== 200) throw new Error(`${response.status} ${url}: ${await response.text()}`)
  return response
}
const version = async id => (await (await read(`${script}/versions/${id}`)).json()).result
const envFlags = env ? ['--env', env] : []
const wrangler = (args, options) => execFileSync('corepack', ['yarn', 'wrangler', ...args, '--config', 'wrangler.toml', ...envFlags], { stdio: 'inherit', ...options })
const skip = (reason) => {
  console.log(`::warning title=New files not deployed ahead of the new pages::${reason}, so the live code is not deployed with this build's files first: a page loaded while this deploy reaches every location (about 40 s) can fail to load its scripts. https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/`)
}

// The new code may be deployed only once this build's files are served: until then a location still on the earlier version answers
// 404 for every file the new pages name, the new build's metadata included. Each pass reads every file of the build once; the gate
// opens on the first pass with no failure and fails the deploy, naming the files, when none comes within five minutes.
// Cloudflare says a check from one location cannot prove every location; this one is read where the deploy job runs.
const served = async (uploaded) => {
  const files = ['_nuxt', '_expo'].flatMap(dir => readdirSync(resolve('.output/public', dir), { recursive: true })
    .map(path => `/${dir}/${path}`).filter(path => statSync(resolve(`.output/public${path}`)).isFile()))
  const deadline = Date.now() + 300_000
  for (let pass = 1; ; pass++) {
    const queue = [...files]
    const failed = []
    await Promise.all(Array.from({ length: 16 }, async () => {
      for (let path = queue.shift(); path; path = queue.shift()) {
        const url = `${origin}${path.split('/').map(encodeURIComponent).join('/')}?deployment-check=${uploaded}-${pass}`
        const { status } = await fetch(url, { method: 'HEAD', cache: 'no-store' })
        if (status !== 200) failed.push(`${status} ${path}`)
      }
    }))
    if (!failed.length) return console.log(`${origin} serves all ${files.length} files of this build (pass ${pass})`)
    console.log(`Pass ${pass}: ${failed.length} of ${files.length} files not served: ${failed.slice(0, 5).join(', ')}`)
    if (Date.now() > deadline) throw new Error(`${origin} did not serve this build's files within five minutes of deploying ${uploaded}:\n${failed.join('\n')}`)
  }
}

const [deployment] = (await (await read(`${script}/deployments`)).json()).result.deployments
const [live, ...split] = deployment.versions
if (split.length || live.percentage !== 100) throw new Error(`${name} is split across ${deployment.versions.map(({ version_id, percentage }) => `${version_id}@${percentage}%`).join(', ')}`)
const liveVersion = await version(live.version_id)

// `wrangler versions upload` cannot apply a Durable Object migration, and the live code would not export a new class.
const migration = unstable_readConfig({ config: 'wrangler.toml', env }).migrations.at(-1)?.tag
if (migration !== liveVersion.resources.script_runtime.migration_tag) {
  skip(`This deploy applies Durable Object migration ${migration} (live: ${liveVersion.resources.script_runtime.migration_tag})`)
  process.exit()
}

const directory = mkdtempSync(resolve(tmpdir(), 'live-worker-'))
const content = await read(`${script}/content/v2?version=${live.version_id}`)
const entry = content.headers.get('cf-entrypoint')
if (!entry) throw new Error(`${name} version ${live.version_id} names no entry module`)
for (const [module, file] of await content.formData()) writeFileSync(resolve(directory, module), Buffer.from(await file.arrayBuffer()))

// The live pages read the build they belong to from latest.json; until the new code is deployed it names the live build.
const latest = '.output/public/_nuxt/builds/latest.json'
const next = readFileSync(latest)
try {
  writeFileSync(latest, await (await read(`${origin}/_nuxt/builds/latest.json`)).text())
  const output = resolve(directory, 'wrangler-output.ndjson')
  wrangler(['versions', 'upload', resolve(directory, entry), '--no-bundle', '--strict', '--message', `Live version ${live.version_id} with the assets of the next deploy`],
    { env: { ...process.env, WRANGLER_OUTPUT_FILE_PATH: output } })
  const uploaded = readFileSync(output, 'utf8').trim().split('\n').map(line => JSON.parse(line)).find(each => each.type === 'version-upload')?.version_id
  if (!uploaded) throw new Error(`wrangler versions upload reported no version in ${output}`)

  // What the running code is bound to and runs with, as Cloudflare records it for each version.
  const settings = ({ resources: { bindings, script: { placement }, script_runtime: { assets, ...runtime } } }) => new Map([
    ...bindings.map(binding => [`binding ${binding.name}`, JSON.stringify(binding)]),
    ['placement', JSON.stringify(placement ?? null)],
    ...Object.entries(runtime).map(([key, value]) => [key, JSON.stringify(value)]),
  ])
  const before = settings(liveVersion)
  const after = settings(await version(uploaded))
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(key => before.get(key) !== after.get(key))
  if (changed.length) {
    skip(`This deploy changes ${changed.join(', ')}`)
  } else {
    wrangler(['versions', 'deploy', `${uploaded}@100`, '--yes', '--message', `Live version ${live.version_id} with the assets of the next deploy`])
    console.log(`${name}: live version ${live.version_id} redeployed as ${uploaded} with this build's assets`)
    await served(uploaded)
  }
} finally {
  writeFileSync(latest, next)
}
