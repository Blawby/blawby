import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { compareAppVersions, parseAppVersion } from '../../server/utils/app-version.ts'

export interface ContractBuild {
  label: string
  directory: string
  revision?: string
}

const repository = process.env.IOS_APP_REPOSITORY ?? 'https://github.com/Blawby/blawby-ios-app.git'
// The developer's login has access to the native repository. The project tokens are for other work.
const { GITHUB_TOKEN: _projectToken, GH_TOKEN: _projectCliToken, ...developer } = process.env

/** The native repo tags builds uploaded to Apple. Its main branch is the candidate. */
function supportedBuilds() {
  const minimum = /^IOS_MINIMUM_VERSION = "(.*)"$/m.exec(readFileSync('wrangler.toml', 'utf8'))?.[1]
  if (minimum === undefined) throw new Error('wrangler.toml has no production IOS_MINIMUM_VERSION')
  const refs = execFileSync('git', ['ls-remote', '--refs', repository, 'refs/tags/contract/*', 'refs/heads/main'], { encoding: 'utf8', env: developer })
  const builds: Array<{ label: string; sha: string }> = []
  for (const line of refs.trim().split('\n')) {
    const [sha, ref] = line.split('\t') as [string, string]
    if (ref === 'refs/heads/main') { builds.push({ label: 'main', sha }); continue }
    const tag = /^refs\/tags\/contract\/(\d+(?:\.\d+)*)-(\d+)$/.exec(ref)
    if (!tag) throw new Error(`${ref} is not contract/<version>-<build>`)
    const label = `${tag[1]} (${tag[2]})`
    if (!minimum || compareAppVersions(parseAppVersion(label)!, parseAppVersion(minimum)!) >= 0) builds.push({ label, sha })
  }
  if (!builds.some(build => build.label !== 'main')) throw new Error(`${repository} has no contract/<version>-<build> tag for a released build`)
  return builds
}

function prepareBuild({ label, sha }: { label: string; sha: string }): ContractBuild {
  const directory = `.wrangler/ios-contract/${sha}`
  if (!existsSync(`${directory}/ios/project.yml`)) {
    mkdirSync(directory, { recursive: true })
    execFileSync('git', ['init', '--quiet'], { cwd: directory })
    execFileSync('git', ['fetch', '--quiet', '--depth', '1', repository, sha], { cwd: directory, env: developer })
    execFileSync('git', ['checkout', '--quiet', 'FETCH_HEAD'], { cwd: directory })
  }

  // Builds before Today used Expo have no dashboard revision.
  const pin = `${directory}/ios/dashboard-revision`
  if (!existsSync(pin)) return { label, directory }
  const revision = readFileSync(pin, 'utf8').trim()
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error(`Invalid dashboard source revision in ${pin}`)
  return { label, directory, revision }
}

const builds = supportedBuilds().map(prepareBuild)
const revisions = [...new Set(builds.flatMap(build => build.revision ? [build.revision] : []))]
const objectTypes = execFileSync('git', ['cat-file', '--batch-check=%(objecttype)'], {
  input: revisions.map(revision => `${revision}\n`).join(''),
  encoding: 'utf8',
  env: { ...process.env, GIT_ALLOW_PROTOCOL: '' },
}).trimEnd().split('\n')
const missing = revisions.filter((_, index) => objectTypes[index] !== 'commit')
if (missing.length) execFileSync('git', ['fetch', '--no-tags', 'origin', ...missing], { stdio: 'inherit' })

const cli = fileURLToPath(import.meta.resolve('@playwright/test/cli'))
const result = spawnSync(process.execPath, [cli, 'test', '--config', 'playwright.ios-contract.config.ts', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, PLAYWRIGHT_PORT: '3577', PLAYWRIGHT_HELP_URL: 'https://blawby.com/help', IOS_CONTRACT_BUILDS: JSON.stringify(builds) },
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
