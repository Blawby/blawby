// The dashboard on the web is the Expo app (apps/blawby) built for the browser. Its scripts and images are served as static files; its page, with the
// chunks the dashboard route needs, is read by the Worker's dashboard route (server/routes/dashboard), which adds what it read for the URL.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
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
if (!bootstrap.length || !exportedHtml.includes('<title>') || !exportedHtml.includes('</head>')) throw new Error('The Expo web export is missing its deferred bootstrap, title or head')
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
// The map library and its stylesheet (apps/dashboard/src/catalog/Pin.web.tsx), for a page whose first screen draws a map.
const mapStylesheets = readdirSync(resolve(publicDir, 'assets'), { recursive: true }).filter(file => /(^|\/)maplibre-gl\.[^/]*css$/.test(file))
if (mapStylesheets.length !== 1) throw new Error('The Expo web build must hold one MapLibre stylesheet')
const map = { scripts: importOf('/node_modules/maplibre-gl/dist/maplibre-gl.js'), stylesheet: `/assets/${mapStylesheets[0]}` }
// The dashboard's fonts for the browser (the apps' are apps/blawby/src/fonts.ts), as WOFF2 in the subsets the apps' TTFs cover: the browser downloads
// a subset only once a page shows a character in its range. Native font aliases are registered separately by Expo.
const latin = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD'
const latinExt = 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF'
const cyrillic = 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116'
const devanagari = 'U+0900-097F,U+1CD0-1CF9,U+200C-200D,U+20A8,U+20B9,U+20F0,U+25CC,U+A830-A839,U+A8E0-A8FF,U+11B00-11B09'
const fontDir = resolve(publicDir, '_expo/static/fonts')
mkdirSync(fontDir, { recursive: true })
/** A font file of a package, served under its content's hash. */
function font(file) {
  const bytes = readFileSync(resolve(root, 'node_modules', file))
  const name = `${file.split('/').at(-1).replace(/\.woff2$/, '')}-${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.woff2`
  writeFileSync(resolve(fontDir, name), bytes)
  return `/_expo/static/fonts/${name}`
}
const face = (family, weight, url, range) =>
  `@font-face{font-family:"${family}";font-weight:${weight};font-display:swap;src:url("${url}") format("woff2");unicode-range:${range}}`
// Jost is a variable font.
const jost = [['latin', latin], ['latin-ext', latinExt], ['cyrillic', cyrillic]].map(([subset, range]) => [font(`@fontsource-variable/jost/files/jost-${subset}-wght-normal.woff2`), range])
const poppins = [400, 500, 600, 700].map(weight => [weight, [['latin', latin], ['latin-ext', latinExt], ['devanagari', devanagari]]
  .map(([subset, range]) => [font(`@fontsource/poppins/files/poppins-${subset}-${weight}-normal.woff2`), range])])
const fonts = [
  ...jost.map(([url, range]) => face('Jost', '100 900', url, range)),
  ...poppins.flatMap(([weight, subsets]) => subsets.map(([url, range]) => face('Poppins', weight, url, range))),
].join('')
const page = {
  html,
  fonts,
  // The Latin faces the dashboard's text is drawn in, Poppins and Today's Jost titles: the page downloads them beside its scripts, so its first
  // paint is in them and nothing moves when a face arrives after it.
  font_preloads: [...poppins.filter(([weight]) => weight < 700).map(([, [[url]]]) => url), jost[0][0]],
  // Expo Router loads the root layout after its entry has run; the page names its scripts so they download beside it.
  route: importOf('/apps/blawby/app/_layout.tsx'),
  screens,
  map,
}
mkdirSync(resolve(out, 'server'), { recursive: true })
writeFileSync(resolve(out, 'server/page.json'), JSON.stringify(page))
