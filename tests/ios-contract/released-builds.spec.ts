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
// from its own released source. The app's loaders read the seeded workspaces
// on the local Worker or the canary's workspaces on a deployed server.

const repository = process.env.IOS_APP_REPOSITORY ?? 'https://github.com/Blawby/blawby-ios-app.git'
const dashboardRepository = 'https://github.com/Blawby/blawby.git'
const deployed = Boolean(process.env.PLAYWRIGHT_PREVIEW_URL)
// The app repository is read with the developer's own GitHub login. The project's .env, which
// Playwright loads, carries a token for other work that has no access to it.
const { GITHUB_TOKEN: _projectToken, GH_TOKEN: _projectCliToken, ...developer } = process.env

function contractLogin() {
  if (!deployed) return { email: findE2eAuthFixture(E2E_ADMIN_ID).email, password: E2E_PASSWORD }

  const email = process.env.CANARY_LOGIN_EMAIL
  const password = process.env.CANARY_LOGIN_PASSWORD
  if (!email || !password) throw new Error('Deployed checks sign in with CANARY_LOGIN_EMAIL and CANARY_LOGIN_PASSWORD.')
  return { email, password }
}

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

if (!deployed) {
  test('the seed has a workspace of every business type the server can send', async () => {
    const api = await request.newContext({ baseURL: testBaseUrl(), extraHTTPHeaders: { origin: testBaseUrl() } })
    try {
      const signedIn = await api.post('/api/auth/sign-in/email', { data: contractLogin() })
      expect(signedIn.status()).toBe(200)
      const listed = await api.get('/api/account/organizations?onboarding_status=active')
      expect(listed.status()).toBe(200)
      const { organizations } = await listed.json() as { organizations: Array<{ workspace: { label: string } }> }
      const seeded = new Set(organizations.map(organization => organization.workspace.label))
      expect(ALL_VERTICALS.filter(vertical => !seeded.has(getVerticalLabel(vertical))), 'Add a business of each missing type to tests/e2e/seed, owned by the platform administrator').toEqual([])
    } finally { await api.dispose() }
  })
}

/**
 * A released build draws Today and All Homes with the dashboard it bundles, pinned in `ios/dashboard-revision`. Each pinned revision's own
 * schemas decode what this server sends those screens: Today, every Today it opens, every form a Today dialog opens, and All Homes with its
 * night window and booking search, and its renderer has every icon Today asks it to draw: it throws on one it does not know. Each document is
 * read as the build asks for it, naming its version. A deployed server is read as the canary login, a local one as the seed's administrator.
 */
const BUNDLED_TODAY = ['/api/account/today?document=true&range=today', ...['today', 'upcoming'].map(range => `/api/dashboard/today?document=true&range=${range}`)]

async function bundledDashboards() {
  const bundled: Array<{ label: string; version: string; revision: string }> = []
  for (const build of supportedBuilds()) {
    const directory = await source(build.sha), pin = `${directory}/ios/dashboard-revision`
    if (!existsSync(pin)) continue
    const project = readFileSync(`${directory}/ios/project.yml`, 'utf8')
    // XcodeGen takes a build setting quoted or bare: build 78 writes `CURRENT_PROJECT_VERSION: 78`.
    const setting = (name: string) => {
      const value = new RegExp(`^ +${name}: "?([^"\\s]+)"?$`, 'm').exec(project)?.[1]
      if (!value) throw new Error(`iOS ${build.label} ios/project.yml has no ${name}`)
      return value
    }
    bundled.push({ label: build.label, version: `${setting('MARKETING_VERSION')} (${setting('CURRENT_PROJECT_VERSION')})`, revision: readFileSync(pin, 'utf8').trim() })
  }
  return bundled
}

async function bundledSchemas(revision: string) {
  const directory = resolve(`.wrangler/ios-contract/dashboard-source-${revision}`)
  if (!existsSync(`${directory}/shared/today-screen.ts`)) await checkout(directory, dashboardRepository, revision)
  const [today, form, viewport, capabilities] = await Promise.all(['today-screen', 'task-form', 'home-calendar-viewport', 'calendar-capabilities'].map(name => import(`${directory}/shared/${name}.ts`)))
  // A renderer keeps the icons it draws keyed by the names a document sends: in its layout, or in the files later ones moved them to.
  const icons = new Set(['Layout.tsx', 'icons.ts', 'pictures.ts'].map(name => `${directory}/apps/dashboard/src/${name}`).filter(existsSync)
    .flatMap(path => [...readFileSync(path, 'utf8').matchAll(/'(i-lucide-[^']+)':/g)].map(match => match[1]!)))
  const schemas = { today: today.todayScreenResponseSchema, form: form.taskFormSchema, viewport: viewport.homeCalendarViewportSchema, window: viewport.homeCalendarWindowSchema,
    search: viewport.homeCalendarBookingSearchSchema, capabilities: capabilities.calendarCapabilitiesSchema } as Record<string, { safeParse(value: unknown): { success: boolean; error?: { issues: Array<{ path: PropertyKey[]; message: string }> } } }>
  return { schemas, icons }
}

/** The icons a Today document has its renderer draw; a menu's options name theirs for the phone's own menu. */
function iconsDrawn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(iconsDrawn)
  if (!value || typeof value !== 'object') return []
  const node = value as { kind?: unknown; icon?: unknown }
  return [...node.kind === 'icon' ? [String(node.icon)] : [], ...Object.values(value).flatMap(iconsDrawn)]
}

/** Each route action a Today document carries, as the bundled Today follows it: an agenda reads another Today, a dialog opens its form. */
function documentsOpened(value: unknown, found: Array<{ schema: 'today' | 'form'; endpoint: string }> = []) {
  if (Array.isArray(value)) value.forEach(item => documentsOpened(item, found))
  else if (value && typeof value === 'object') {
    const action = value as { kind?: unknown; presentation?: unknown; document?: { kind?: unknown; endpoint?: unknown } }
    if (action.kind === 'route' && typeof action.document?.endpoint === 'string') {
      if (action.document.kind === 'agenda') found.push({ schema: 'today', endpoint: action.document.endpoint })
      else if (action.presentation === 'dialog') found.push({ schema: 'form', endpoint: action.document.endpoint })
    }
    Object.values(value).forEach(item => documentsOpened(item, found))
  }
  return found
}

test.describe('bundled dashboards', () => {
  test('every bundled dashboard decodes and draws Today, the forms it opens and All Homes', async () => {
    const api = await request.newContext({ baseURL: testBaseUrl(), extraHTTPHeaders: { origin: testBaseUrl() } })
    try {
      expect((await api.post('/api/auth/sign-in/email', { data: contractLogin() })).status()).toBe(200)
      const { organizations } = await (await api.get('/api/account/organizations?onboarding_status=active')).json() as { organizations: Array<{ slug: string }> }
      const get = async (path: string, version: string) => {
        const response = await api.get(path, { headers: { 'x-blawby-app-version': version } })
        expect(response.status(), path).toBe(200)
        return response.json() as Promise<unknown>
      }
      const rejected: string[] = []
      const decoded = new Set<string>()
      for (const { label, version, revision } of await bundledDashboards()) {
        const { schemas, icons } = await bundledSchemas(revision)
        // Today and Upcoming link back to the same agendas. Decode every link against this build’s response.
        const responses = new Map<string, Promise<unknown>>()
        const read = (path: string) => {
          const response = responses.get(path) ?? get(path, version)
          responses.set(path, response)
          return response
        }
        const decode = async (schema: string, path: string, value?: unknown) => {
          const parsed = schemas[schema]!.safeParse(value ?? await read(path))
          decoded.add(schema)
          if (!parsed.success) rejected.push(`iOS ${label} · ${schema} ${path}: ${parsed.error!.issues.slice(0, 4).map(issue => `${issue.path.join('.')} ${issue.message}`).join('; ')}`)
          return parsed.success
        }
        const todays = [BUNDLED_TODAY[0]!, ...organizations.flatMap(({ slug }) => BUNDLED_TODAY.slice(1).map(path => `${path}&org=${encodeURIComponent(slug)}`))]
        for (const path of todays) {
          const document = await read(path)
          if (!await decode('today', path, document)) continue
          for (const icon of new Set(iconsDrawn(document)).difference(icons)) rejected.push(`iOS ${label} · today ${path}: its renderer has no ${icon}`)
          for (const opened of documentsOpened(document)) await decode(opened.schema, opened.endpoint)
        }
        for (const { slug } of organizations) {
          const path = `/api/dashboard/bookings/calendar?view=scope&org=${encodeURIComponent(slug)}`
          const scope = await read(path) as { all_homes?: { viewport?: { endpoint: string; anchor: string }; booking_search?: { endpoint: string } }; calendar?: unknown }
          if (!scope.all_homes) continue
          const shown = await decode('viewport', path, scope.all_homes)
          await decode('capabilities', path, scope.calendar)
          if (!shown) continue
          const { endpoint, anchor } = scope.all_homes.viewport!
          const to = new Date(Date.parse(`${anchor}T00:00:00Z`) + 14 * 86_400_000).toISOString().slice(0, 10)
          await decode('window', `${endpoint}&from=${anchor}&to=${to}`)
          const [searchPath, query] = scope.all_homes.booking_search!.endpoint.split('?')
          await decode('search', `${searchPath}?${new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(query)), q: 'a' })}`)
        }
      }
      expect(rejected).toEqual([])
      // Every kind of document was read: a workspace with homes and a Today with an Add task dialog are in the data read.
      expect([...decoded].sort()).toEqual(['capabilities', 'form', 'search', 'today', 'viewport', 'window'])
    } finally { await api.dispose() }
  })
})

for (const build of supportedBuilds()) {
  test(`iOS ${build.label} reads every screen of every workspace`, async () => {
    const { email, password } = contractLogin()
    const directory = await source(build.sha)
    await prepareDashboard(directory)
    const result = await run('xcodebuild', [
      'test', '-project', 'ios/Blawby.xcodeproj', '-scheme', 'Blawby', '-destination', `id=${await simulator()}`,
      '-derivedDataPath', '.derived', `BLAWBY_IDENTITY_URL=${testBaseUrl()}`,
    ], {
      cwd: directory, maxBuffer: 512 * 1024 * 1024,
      env: { ...process.env, TEST_RUNNER_CONTRACT_BASE_URL: testBaseUrl(), TEST_RUNNER_CONTRACT_EMAIL: email, TEST_RUNNER_CONTRACT_PASSWORD: password },
    }).catch((error: { stdout: string; stderr: string }) => error)
    const output = `${result.stdout}\n${result.stderr}`
    const failures = [...new Set(output.split('\n').filter(line => line.startsWith('CONTRACT-FAILURE\t')))]
      .map(line => line.split('\t').slice(1)).map(([workspace, screen, reason]) => `iOS ${build.label} · ${workspace} · ${screen}: ${reason}`)
    expect(failures).toEqual([])
    // No named failure and no success means the build or the Simulator itself failed. A diagnostic starts its line or follows its
    // file with `error:`; the running app's own log says `StoreKitServiceError(error: …)` on a passing Simulator.
    expect(output.split('\n').filter(line => /(?:^|: )(?:fatal )?error:|\*\* TEST FAILED \*\*|\*\* BUILD FAILED \*\*/.test(line)).slice(0, 40), `xcodebuild for iOS ${build.label}`).toEqual([])
    expect(output).toContain('** TEST SUCCEEDED **')
  })
}
