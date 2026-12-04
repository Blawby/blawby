import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, request, test } from '@playwright/test'
import { E2E_ADMIN_ID, E2E_PASSWORD, findE2eAuthFixture } from '../../config/development-auth-fixtures'
import { compareAppVersions, parseAppVersion } from '../../server/utils/app-version'
import { ALL_VERTICALS, getVerticalLabel } from '../../utils/vertical-copy'
import { testBaseUrl } from '../e2e/test-env'

// Every iOS build people have installed reads this server. Each one is built
// from its own released source and signed in to the local Worker, where the
// app's own loaders read every main screen of every seeded business. A value a
// build cannot decode fails here, named, instead of on a customer's phone.

const repository = process.env.IOS_APP_REPOSITORY ?? 'https://github.com/Blawby/blawby-ios-app.git'
const dashboardRepository = 'https://github.com/Blawby/blawby.git'
const admin = findE2eAuthFixture(E2E_ADMIN_ID)
// The app repository is read with the developer's own GitHub login. The project's .env, which
// Playwright loads, carries a token for other work that has no access to it.
const { GITHUB_TOKEN: _projectToken, GH_TOKEN: _projectCliToken, ...developer } = process.env

interface Build { label: string; sha: string }

/** `contract/<version>-<build>` tags mark the builds uploaded to Apple; `main` is the one being prepared. */
function supportedBuilds(): Build[] {
  const minimum = /^IOS_MINIMUM_VERSION = "(.*)"$/m.exec(readFileSync('wrangler.toml', 'utf8'))?.[1]
  if (minimum === undefined) throw new Error('wrangler.toml has no production IOS_MINIMUM_VERSION')
  const refs = execFileSync('git', ['ls-remote', '--refs', repository, 'refs/tags/contract/*', 'refs/heads/main'], { encoding: 'utf8', env: developer })
  const builds: Build[] = []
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

const run = promisify(execFile)
const preparedDashboards = new Map<string, Promise<string>>()

async function checkout(directory: string, remote: string, sha: string) {
  mkdirSync(directory, { recursive: true })
  await run('git', ['init', '--quiet'], { cwd: directory })
  await run('git', ['fetch', '--quiet', '--depth', '1', remote, sha], { cwd: directory, env: developer })
  await run('git', ['checkout', '--quiet', 'FETCH_HEAD'], { cwd: directory })
}

async function source(sha: string) {
  const directory = `.wrangler/ios-contract/${sha}`
  if (!existsSync(`${directory}/ios/project.yml`)) {
    await checkout(directory, repository, sha)
  }
  return directory
}

async function buildDashboard(directory: string, revision: string, artifact: string) {
  const platform = mkdtempSync(resolve('.wrangler/ios-contract', `dashboard-${revision}-`))
  const options = { maxBuffer: 64 * 1024 * 1024 }
  try {
    await checkout(platform, dashboardRepository, revision)
    await run('corepack', ['yarn', 'install', '--immutable'], { ...options, cwd: platform })
    await run('ios/prepare-dashboard.sh', [resolve(platform, 'apps/dashboard')], { ...options, cwd: directory })
    return artifact
  } finally {
    rmSync(platform, { recursive: true, force: true })
  }
}

async function prepareDashboard(directory: string) {
  const pin = `${directory}/ios/dashboard-revision`
  // Released revisions before Today used Expo have no dashboard artifact to prepare.
  if (!existsSync(pin)) return
  const revision = readFileSync(pin, 'utf8').trim()
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error(`Invalid dashboard source revision in ${pin}`)
  const artifact = resolve(directory, 'ios/Generated/BlawbyDashboardArtifacts-release')
  const key = revision + '\n' + readFileSync(`${directory}/ios/prepare-dashboard.sh`, 'utf8')
  let stash = preparedDashboards.get(key)
  if (!stash) {
    stash = existsSync(`${artifact}/Package.swift`)
      ? Promise.resolve(artifact)
      : buildDashboard(directory, revision, artifact)
    preparedDashboards.set(key, stash)
  }
  const packaged = await stash
  if (packaged !== artifact && !existsSync(`${artifact}/Package.swift`)) {
    mkdirSync(dirname(artifact), { recursive: true })
    symlinkSync(packaged, artifact, 'dir')
  }
}

async function simulator() {
  const { stdout } = await run('xcrun', ['simctl', 'list', 'devices', 'available', '--json'])
  const runtimes = JSON.parse(stdout).devices as Record<string, Array<{ udid: string; name: string }>>
  const phones = Object.keys(runtimes).filter(runtime => runtime.includes('.iOS-')).sort()
    .flatMap(runtime => runtimes[runtime]!.filter(device => device.name.startsWith('iPhone')))
  const phone = phones.at(-1)
  if (!phone) throw new Error('No iPhone Simulator is installed')
  return phone.udid
}

test('the seed has a workspace of every business type the server can send', async () => {
  const api = await request.newContext({ baseURL: testBaseUrl(), extraHTTPHeaders: { origin: testBaseUrl() } })
  try {
    const signedIn = await api.post('/api/auth/sign-in/email', { data: { email: admin.email, password: E2E_PASSWORD } })
    expect(signedIn.status()).toBe(200)
    const listed = await api.get('/api/account/organizations?onboarding_status=active')
    expect(listed.status()).toBe(200)
    const { organizations } = await listed.json() as { organizations: Array<{ workspace: { label: string } }> }
    const seeded = new Set(organizations.map(organization => organization.workspace.label))
    expect(ALL_VERTICALS.filter(vertical => !seeded.has(getVerticalLabel(vertical))), 'Add a business of each missing type to tests/e2e/seed, owned by the platform administrator').toEqual([])
  } finally { await api.dispose() }
})

for (const build of supportedBuilds()) {
  test(`iOS ${build.label} reads every screen of every workspace`, async () => {
    const directory = await source(build.sha)
    await prepareDashboard(directory)
    const result = await run('xcodebuild', [
      'test', '-project', 'ios/Blawby.xcodeproj', '-scheme', 'Blawby', '-destination', `id=${await simulator()}`,
      '-derivedDataPath', '.derived', `BLAWBY_IDENTITY_URL=${testBaseUrl()}`,
    ], {
      cwd: directory, maxBuffer: 512 * 1024 * 1024,
      env: { ...process.env, TEST_RUNNER_CONTRACT_BASE_URL: testBaseUrl(), TEST_RUNNER_CONTRACT_EMAIL: admin.email, TEST_RUNNER_CONTRACT_PASSWORD: E2E_PASSWORD },
    }).catch((error: { stdout: string; stderr: string }) => error)
    const output = `${result.stdout}\n${result.stderr}`
    const failures = [...new Set(output.split('\n').filter(line => line.startsWith('CONTRACT-FAILURE\t')))]
      .map(line => line.split('\t').slice(1)).map(([workspace, screen, reason]) => `iOS ${build.label} · ${workspace} · ${screen}: ${reason}`)
    expect(failures).toEqual([])
    // No named failure and no success means the build or the Simulator itself failed.
    expect(output.split('\n').filter(line => /error:|\*\* TEST FAILED \*\*|\*\* BUILD FAILED \*\*/.test(line)).slice(0, 40), `xcodebuild for iOS ${build.label}`).toEqual([])
    expect(output).toContain('** TEST SUCCEEDED **')
  })
}
