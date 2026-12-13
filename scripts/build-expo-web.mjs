// The dashboard on the web is the Expo app (apps/blawby) built for the browser. Its scripts and images are served as static files; its page, with the
// chunks the dashboard route needs, is read by the Worker's dashboard route (server/routes/dashboard), which adds what it read for the URL.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ZARAZ_ANALYTICS_PURPOSE_ID, ZARAZ_CONSENT_COOKIE_NAME, initZarazGoogleConsentMode } from '../shared/zaraz-consent-mode.ts'

const root = resolve(import.meta.dirname, '..')
const out = resolve(root, '.expo-web')
const publicDir = resolve(out, 'public')
rmSync(out, { recursive: true, force: true })
execFileSync('npx', ['expo', 'export', '--platform', 'web', '--source-maps', '--output-dir', publicDir], {
  cwd: resolve(root, 'apps/blawby'),
  stdio: 'inherit',
  // Expo's tree shaking: without it every icon of lucide-react and every export of a barrel is in the bundle.
  env: { ...process.env, EXPO_UNSTABLE_TREE_SHAKING: '1', EXPO_UNSTABLE_METRO_OPTIMIZE_GRAPH: '1' },
})

// Google's consent defaults are set before Zaraz loads, from the reader's choice, as on every other Blawby page (nuxt.config.ts). The function is
// written into the page from its source here: the Worker's bundle renames what it refers to.
const consentScript = `<script>(${initZarazGoogleConsentMode.toString()})(window.zaraz,document.cookie,'${ZARAZ_CONSENT_COOKIE_NAME}','${ZARAZ_ANALYTICS_PURPOSE_ID}')</script>`
const exportedHtml = readFileSync(resolve(publicDir, 'index.html'), 'utf8')
const bootstrap = [...exportedHtml.matchAll(/<script src="\/_expo\/static\/js\/web\/[^"<>]+" defer><\/script>/g)].map(match => match[0])
if (!bootstrap.length || !exportedHtml.includes('<title>')) throw new Error('The Expo web export is missing its deferred bootstrap or title')
// Keep Expo's bootstrap order and let the browser discover the active chunks alongside it.
const html = bootstrap.reduce((page, script) => page.replace(script, ''), exportedHtml)
  .replace('<title>', () => bootstrap.join('') + '<title>')
  .replace(/<body[^>]*>/, body => body + consentScript)
rmSync(resolve(publicDir, 'index.html'))
rmSync(resolve(publicDir, 'metadata.json'))
const scriptDir = resolve(publicDir, '_expo/static/js/web')
const scripts = readdirSync(scriptDir).filter(file => file.endsWith('.js'))

// Every dynamic import names, in the code that makes it, all the scripts it needs by the imported module's id (Expo's granular chunking, app.json):
// `"paths":{"<id>":[scripts]}`. A module can share a script with others, so its id, not the script holding it, names its import. Each module of a
// script is one section of the script's map and ends `},<id>,<dependencies>)`; the maps are read here and not served.
const imports = new Map(scripts.flatMap(file => [...readFileSync(resolve(scriptDir, file), 'utf8').matchAll(/"paths":(\{(?:"\d+":\[[^\]]*\],?)*\})/g)]
  .flatMap(match => Object.entries(JSON.parse(match[1])))))
const moduleIds = new Map()
for (const file of scripts) {
  const text = readFileSync(resolve(scriptDir, file), 'utf8')
  const lineStarts = [0]
  for (const line of text.split('\n')) lineStarts.push(lineStarts.at(-1) + line.length + 1)
  const { sections } = JSON.parse(readFileSync(resolve(scriptDir, `${file}.map`), 'utf8'))
  const starts = [...sections.map(section => lineStarts[section.offset.line] + section.offset.column), text.length]
  sections.forEach((section, index) => {
    const code = text.slice(starts[index], starts[index + 1])
    const id = code.startsWith('__d(') ? [...code.matchAll(/\},(\d+),(?:\[[\d,]*\]|\{)/g)].at(-1)?.[1] : undefined
    if (id) for (const source of section.map.sources ?? []) moduleIds.set(source, id)
  })
}
const profileMaps = process.env.DASHBOARD_PROFILE_MAPS
if (profileMaps) mkdirSync(profileMaps, { recursive: true })
for (const file of readdirSync(scriptDir).filter(file => file.endsWith('.map'))) {
  const map = resolve(scriptDir, file)
  if (profileMaps) copyFileSync(map, resolve(profileMaps, file))
  rmSync(map)
}
/** The scripts a dynamic import of `module` (a path from the repository root) downloads together. */
function importOf(module) {
  const list = imports.get(moduleIds.get(module))
  if (!list) throw new Error(`No script of the Expo web build is imported for ${module}`)
  return list
}
// The browser loads each dashboard screen's code on demand (apps/dashboard/src/screens.web.ts); the page names the scripts of the screens it opens on.
const screensSource = readFileSync(resolve(root, 'apps/dashboard/src/screens.web.ts'), 'utf8')
const screens = Object.fromEntries([...screensSource.matchAll(/^ {2}(\w+): \(\) => import\('\.\/([^']+)'\)/gm)]
  .map(([, kind, path]) => [kind, importOf(`/apps/dashboard/src/${path}.tsx`)]))
if (!screens.today || !screens.catalog) throw new Error('The dashboard\'s screens were not found in apps/dashboard/src/screens.web.ts')
const page = {
  html,
  // Expo Router loads the root layout after its entry has run; the page names its scripts so they download beside it.
  route: importOf('/apps/blawby/app/_layout.tsx'),
  screens,
}
mkdirSync(resolve(out, 'server'), { recursive: true })
writeFileSync(resolve(out, 'server/page.json'), JSON.stringify(page))
