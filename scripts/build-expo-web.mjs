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
execFileSync('npx', ['expo', 'export', '--platform', 'web', '--output-dir', publicDir], {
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
const scripts = readdirSync(resolve(publicDir, '_expo/static/js/web'))
/** The one script Expo split out for a route or a module, by the name it gives it. */
function chunk(name) {
  const matches = scripts.filter(file => file.startsWith(`${name}-`) && /^-[0-9a-f]{32}\.js$/.test(file.slice(name.length)))
  if (matches.length !== 1) throw new Error(`Expected one ${name} chunk in the Expo web build, found ${matches.length}`)
  return `/_expo/static/js/web/${matches[0]}`
}
const page = {
  html,
  // Expo Router loads the root layout after its entry has run; the page names it so it downloads beside it. The dashboard screen the layout draws
  // on the web is in the common chunk the page loads.
  route: [chunk('_layout')],
}
mkdirSync(resolve(out, 'server'), { recursive: true })
writeFileSync(resolve(out, 'server/page.json'), JSON.stringify(page))
