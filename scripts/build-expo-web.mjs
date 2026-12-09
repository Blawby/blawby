// The dashboard on the web is the Expo app (apps/blawby) built for the browser. Its scripts and images are served as static files; its page, with the
// chunks the dashboard route needs, is read by the Worker's dashboard route (server/routes/dashboard), which adds what it read for the URL.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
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
const html = readFileSync(resolve(publicDir, 'index.html'), 'utf8').replace(/<body[^>]*>/, body => body + consentScript)
rmSync(resolve(publicDir, 'index.html'))
rmSync(resolve(publicDir, 'metadata.json'))
const scriptDir = resolve(publicDir, '_expo/static/js/web')
const scriptPath = (file) => `/_expo/static/js/web/${file}`
const scripts = readdirSync(scriptDir).filter(file => file.endsWith('.js'))

// Every dynamic import names, in the code that makes it, all the scripts it needs (Expo's granular chunking, app.json): the first holds the module
// imported. The maps say which script holds which module; they are read here and not served.
const imports = scripts.flatMap(file => [...readFileSync(resolve(scriptDir, file), 'utf8').matchAll(/"paths":(\{(?:"\d+":\[[^\]]*\],?)*\})/g)]
  .flatMap(match => Object.values(JSON.parse(match[1]))))
const holder = new Map()
for (const file of scripts) {
  for (const section of JSON.parse(readFileSync(resolve(scriptDir, `${file}.map`), 'utf8')).sections) {
    for (const source of section.map.sources ?? []) holder.set(source, scriptPath(file))
  }
}
for (const file of readdirSync(scriptDir).filter(file => file.endsWith('.map'))) rmSync(resolve(scriptDir, file))
/** The scripts a dynamic import of `module` (a path from the repository root) downloads together. */
function importOf(module) {
  const first = holder.get(module)
  const lists = imports.filter(list => list[0] === first)
  if (!first || !lists.length) throw new Error(`No script of the Expo web build is imported for ${module}`)
  return [...new Set(lists.flat())]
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
