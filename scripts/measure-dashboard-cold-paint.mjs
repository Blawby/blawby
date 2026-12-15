import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { lookup } from 'node:dns/promises'
import { createConnection } from 'node:net'
import { once } from 'node:events'
import { SourceMap } from 'node:module'
import { cpus } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'
import { credentialCookie } from './utils/e2e-auth.mjs'

const profiles = [['phone', 390, 844, 4], ['desktop', 1440, 900, 1]]
// All Homes is the Homes tab's listing grid; Calendar opens on the workspace's default view.
const screens = ['today', 'calendar', 'homes']
const paths = { today: '', calendar: '/calendar', homes: '/products' }
// --trace phone:today --samples 10 --cpu 1,4 <origin> <workspace> <results.jsonl> [exported build]
// --compare-script-delivery interleaves real delivery and browser fulfillment of the same deployed startup bytes.
const { positionals: [host, workspace, resultFile, build], values: options } = parseArgs({
  allowPositionals: true,
  options: {
    report: { type: 'boolean' },
    trace: { type: 'string' },
    samples: { type: 'string', default: '10' },
    cpu: { type: 'string', default: '1,4' },
    'compare-script-delivery': { type: 'boolean' },
  },
})
const measurements = []
const quantile = (values, p) => values.toSorted((a, b) => a - b)[Math.ceil(values.length * p) - 1]
if (options.report) {
  reportComparison(host, workspace)
  process.exit(0)
}
const url = new URL(host)
if (url.protocol !== 'https:' || url.href !== url.origin + '/' || !/^[a-z0-9][a-z0-9-]*$/.test(workspace) || !resultFile || (!build && !options.trace)) {
  throw new Error('Supply an HTTPS origin, workspace slug, results file, and the exported web build that was deployed')
}
// The entry script's name is the build's content hash: the page of the version just deployed names it, and the page of the version it replaced does not.
const scriptDir = build && join(build, '_expo/static/js/web')
const isEntry = path => /^entry-[0-9a-f]+\.js$/.test(basename(path))
const entries = scriptDir ? readdirSync(scriptDir).filter(isEntry) : []
if (build && entries.length !== 1) throw new Error(`The deployed build has ${entries.length} entry scripts`)
let entry = build ? `/_expo/static/js/web/${entries[0]}` : undefined
const [traceProfile, traceScreen] = options.trace?.split(':') ?? []
const selectedProfile = profiles.find(([name]) => name === traceProfile)
const traceSamples = Number(options.samples)
const rates = options.cpu.split(',').map(Number)
if (options.trace && (options.trace !== `${traceProfile}:${traceScreen}` || !selectedProfile || !screens.includes(traceScreen)
  || !Number.isSafeInteger(traceSamples) || traceSamples < 1 || rates.some(rate => !Number.isFinite(rate) || rate < 1)
  || new Set(rates).size !== rates.length)) throw new Error('Supply a cell such as --trace phone:today, a positive --samples count, and distinct --cpu rates >= 1')
const origin = url.origin
const hadSamples = existsSync(resultFile)
const profileMaps = hadSamples ? undefined : process.env.DASHBOARD_PROFILE_MAPS
const sourceMaps = new Map()
const localScripts = new Map()
const compareDelivery = options['compare-script-delivery']
if (compareDelivery && !options.trace) throw new Error('--compare-script-delivery requires --trace')
const artifactDir = `${resultFile}.artifacts`
if (options.trace) {
  if (hadSamples) throw new Error('Trace mode requires a new results file')
  mkdirSync(dirname(resultFile), { recursive: true })
  mkdirSync(artifactDir, { mode: 0o700 })
}
const profilesAtPaint = []
const { address } = await lookup(new URL(origin).hostname, { family: 4 })
const rtt = []
for (let sample = 0; sample < 8; sample++) {
  rtt.push(await new Promise((resolve, reject) => {
    const start = performance.now()
    const socket = createConnection({ host: address, port: 443 })
    socket.setTimeout(5000, () => socket.destroy(new Error('Staging2 edge TCP handshake timed out')))
    socket.once('error', reject)
    socket.once('connect', () => { socket.destroy(); resolve(performance.now() - start) })
  }))
}
delete process.env.CANARY_ORG_ID
const cookie = await credentialCookie(origin)
const auth = await fetch(origin + '/api/auth/get-session', {headers:{cookie}})
if (!auth.ok) throw new Error(`Session check failed with ${auth.status}`)
const userId = (await auth.json())?.user?.id
if (!userId) throw new Error('The canary session has no user')
// A deploy reaches the edge over several seconds, and until it has, a page from the version it replaced names scripts the new version does not
// serve, so that page never draws. Sampling starts once the deployed version's page and every script it names have answered every check for 15
// seconds running, one a second: five checks in the first second after a deploy all reached the new version while a browser's page then reached
// the old one. The version it replaced answers whole too, so a check that accepted any version passed before the new one had arrived.
const stableChecks = build ? 15 : 1
for (let check = 0, served = 0; served < stableChecks; check++) {
  if (check === 180) throw new Error('The deployed dashboard did not consistently serve the requested page and its scripts')
  const page = await fetch(`${origin}/dashboard/${workspace}${paths[traceScreen] ?? ''}`, { headers: { cookie } })
  if (page.status !== 200) throw new Error(`The dashboard page answered ${page.status}`)
  // Every script the page names: the entry it runs (`<script src>`) as well as the chunks it preloads. Two builds share most chunks, so the entry
  // is the script that tells a page of one version from the other.
  const named = [...new Set([...(await page.text()).matchAll(/<(?:script src|link rel="preload" as="script" href)="(\/_expo\/static\/js\/web\/[^"]+)"/g)].map(([, src]) => src))]
  if (!named.length) throw new Error('The dashboard page names no scripts')
  entry ??= named.find(isEntry)
  if (!entry) throw new Error('The dashboard page names no Expo entry script')
  if (!named.includes(entry)) {
    served = 0
    await new Promise(resolve => setTimeout(resolve, 1000))
    continue
  }
  const scripts = named.map(src => new URL(src, origin))
  // Those scripts name the chunks a screen loads later; a page drawn before they are served fails on the first one it opens.
  const answers = await Promise.all(scripts.map(src => fetch(src)))
  const bytes = await Promise.all(answers.map(answer => answer.arrayBuffer()))
  const bodies = bytes.map(body => Buffer.from(body).toString('utf8'))
  const chunks = [...new Set(bodies.flatMap(body => [...body.matchAll(/\/_expo\/static\/js\/web\/[^"']+\.js/g)].map(([path]) => path)))]
    .map(path => new URL(path, origin)).filter(chunk => !scripts.some(src => src.href === chunk.href))
  const later = await Promise.all(chunks.map(chunk => fetch(chunk, { method: 'HEAD' })))
  served = [...answers, ...later].every(answer => answer.status === 200 && answer.headers.get('content-type')?.includes('javascript')) ? served + 1 : 0
  if (compareDelivery && served === stableChecks) {
    for (const [index, script] of scripts.entries()) {
      localScripts.set(script.href, { body: Buffer.from(bytes[index]), contentType: answers[index].headers.get('content-type') })
    }
  }
  if (served < stableChecks) await new Promise(resolve => setTimeout(resolve, 1000))
}
const cookies = cookie.split('; ').map(value => ({name:value.slice(0,value.indexOf('=')),value:value.slice(value.indexOf('=')+1),url:origin}))
const browser=await chromium.launch({channel:'chromium'})
try {
  const cells = options.trace
    ? rates.flatMap(cpu => (compareDelivery ? ['network', 'local'] : ['network'])
      .map(delivery => ({ profile: [...selectedProfile.slice(0, 3), cpu], screen: traceScreen, trace: true, delivery })))
    : profiles.flatMap(profile => screens.map(screen => ({ profile, screen, trace: false })))
  // A deploy starts new Worker isolates, whose first answers take up to a second longer: the first navigations are made and not timed.
  const experiments = [...cells, ...cells].map(cell => ({ ...cell, sample: 0, trace: false }))
  for (let sample = 1; sample <= (options.trace ? traceSamples : 20); sample++) experiments.push(...cells.map(cell => ({ ...cell, sample })))
  if (!options.trace && profileMaps) for (const screen of screens) experiments.push({ sample: 1, profile: profiles[0], screen, trace: true })
  for (const { sample, profile: [profile, width, height, cpu], screen, trace, delivery } of experiments) {
    const context=await browser.newContext({viewport:{width,height},deviceScaleFactor:1,isMobile:profile==='phone',hasTouch:profile==='phone',locale:'en-US',timezoneId:'America/Los_Angeles',serviceWorkers:'block',storageState:{cookies:[],origins:[{origin,localStorage:[{name:`blawby.notification-offer.${userId}`,value:'true'}]}]}})
    await context.addCookies(cookies)
    try {
      const page=await context.newPage()
      if (delivery === 'local') {
        await page.route(url => localScripts.has(url.href), route => route.fulfill(localScripts.get(route.request().url())))
      }
      const session=await context.newCDPSession(page)
      await session.send('Network.enable')
      await session.send('Network.setCacheDisabled',{cacheDisabled:true})
      await session.send('Emulation.setCPUThrottlingRate',{rate:cpu})
      await session.send('Performance.enable')
      const requests=[]
      const failed=[]
      page.on('response', response=>{ if (response.status()>=400) failed.push(`${response.status()} ${new URL(response.url()).pathname}`) })
      page.on('requestfailed', request=>failed.push(`${request.failure()?.errorText} ${new URL(request.url()).pathname}`))
      session.on('Network.requestWillBeSent', ({ request, wallTime })=>{
        const url=new URL(request.url)
        if(url.origin===origin && ['/api/dashboard/today','/api/dashboard/bookings/calendar','/api/dashboard/context'].includes(url.pathname)) {
          requests.push({ path: url.pathname, started: wallTime * 1000 })
        }
      })
      await page.addInitScript(screen=>{
        // Layout shift without input since navigation: what moves as fonts and content arrive.
        window.dashboardLayoutShift=0
        new PerformanceObserver(list=>{ for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.dashboardLayoutShift+=entry.value }).observe({type:'layout-shift',buffered:true})
        let pending=false
        const visible=(el)=>{
          if(!el || !el.getClientRects().length) return false
          const rect=el.getBoundingClientRect()
          return rect.width>0 && rect.height>0 && rect.right>0 && rect.bottom>0 && rect.left<innerWidth && rect.top<innerHeight
        }
        const ready=()=>{
          if(screen==='today') return visible(document.querySelector('[data-testid=today-title]'))
            && ['today-list','today-website','today-empty'].some(id=>visible(document.querySelector(`[data-testid=${id}]`)))
          if(screen==='homes') return visible(document.querySelector('[data-testid=catalog-grid] [data-testid^=selector-item-]'))
          return Array.from(document.querySelectorAll('button[aria-label], [role=button][aria-label]')).some(el=>/^[A-Za-z]+ \d{4}$/.test(el.getAttribute('aria-label') ?? '') && visible(el))
            && Array.from(document.querySelectorAll('[data-testid^=night-]')).some(el=>el.textContent?.trim() && el.textContent?.trim()!=='…' && visible(el))
        }
        const observer=new MutationObserver(()=>{
          if (pending) return
          pending=true
          requestAnimationFrame(()=>{
            pending=false
            if (!ready()) return
            observer.disconnect()
            requestAnimationFrame(()=>performance.mark('dashboard-first-content'))
          })
        })
        observer.observe(document,{subtree:true,childList:true,attributes:true,characterData:true})
      },screen)
      const path='/dashboard/'+workspace+paths[screen]
      const events = []
      const capture = trace && options.trace
      let tracing
      let network
      if (capture) {
        network = recordNetwork(session)
        await page.addInitScript(() => {
          const observer = new MutationObserver(() => {
            if (!document.querySelector('#root *')) return
            performance.mark('dashboard-root-content')
            observer.disconnect()
          })
          observer.observe(document, { subtree: true, childList: true })
        })
      }
      if (trace) {
        tracing = await browser.newBrowserCDPSession()
        tracing.on('Tracing.dataCollected', ({ value }) => { for (const event of value) events.push(event) })
        const categories = 'blink.user_timing,devtools.timeline,disabled-by-default-v8.cpu_profiler'
        await tracing.send('Tracing.start', { categories: capture
          ? categories + ',v8,v8.execute,loading,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.frame'
          : categories })
      }
      const nav=await page.goto(origin+path,{waitUntil:'commit'})
      if (nav?.status()!==200) throw new Error(`${screen} HTTP ${nav?.status()}`)
      await page.waitForFunction(()=>performance.getEntriesByName('dashboard-first-content').length>0).catch(cause=>{
        throw new Error(`${profile} ${screen} sample ${sample} drew no content; failed responses: ${failed.join(', ') || 'none'}`, { cause })
      })
      if (!sample) continue
      if (tracing) {
        let timing
        if (capture) {
          await page.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length > 0, undefined, { polling: 50 })
          timing = await page.evaluate(() => {
            const start = name => performance.getEntriesByName(name)[0].startTime
            const nav = performance.getEntriesByType('navigation')[0]
            const scripts = performance.getEntriesByType('resource')
              .filter(resource => new URL(resource.name).pathname.includes('/_expo/static/js/web/') && resource.responseEnd > 0)
              .map(resource => ({ url: resource.name, end: resource.responseEnd, bytes: resource.decodedBodySize }))
            return {
              ttfb: nav.responseStart, html: nav.responseEnd, root: start('dashboard-root-content'),
              fp: start('first-paint'), fcp: start('first-contentful-paint'), ready: start('dashboard-first-content'),
              payloadBytes: new TextEncoder().encode(document.querySelector('#dashboard-payload').textContent).length,
              namedScripts: [...document.querySelectorAll('script[src], link[rel=preload][as=script]')].map(element => element.src ?? element.href),
              scripts,
            }
          })
          if (!timing.namedScripts.includes(origin + entry)) throw new Error('The deployed entry changed during the trace run')
          // Keep a short tail so the trace shows frame presentation and the requests started by the first draw.
          await new Promise(resolve => setTimeout(resolve, 1000))
        }
        const stopped = once(tracing, 'Tracing.tracingComplete')
        await tracing.send('Tracing.end')
        await stopped
        await tracing.detach()
        if (capture) {
          const artifact = join(artifactDir, `${profile}-${screen}-${cpu}x-${delivery}-${sample}`)
          writeFileSync(artifact + '.trace.json', JSON.stringify({ traceEvents: events }), { mode: 0o600 })
          await loadTraceSourceMaps(timing.scripts)
          const measurement = { sample, profile, screen, cpu, delivery, artifact, ...summarizeTrace(events, timing, network) }
          if (sample === 1) await page.screenshot({ path: artifact + '.png', timeout: 10000 })
          measurements.push(measurement)
          appendFileSync(resultFile, JSON.stringify(measurement) + '\n', { mode: 0o600 })
          console.log(`${profile} ${screen} ${cpu}× ${delivery} sample ${sample}: HTML ${Math.round(timing.html)} ms, root ${Math.round(timing.root)} ms, FCP ${Math.round(timing.fcp)} ms`)
        } else {
          profilesAtPaint.push([screen, summarizeProfile(events)])
        }
        continue
      }
      const metrics=Object.fromEntries((await session.send('Performance.getMetrics')).metrics.map(x=>[x.name,x.value]))
      const timing=await page.evaluate(()=>{
        const paint=performance.getEntriesByName('dashboard-first-content')[0].startTime
        const page=performance.getEntriesByType('navigation')[0]
        const resources=performance.getEntriesByType('resource').filter(r=>r.responseEnd>0&&r.responseEnd<=paint)
        const scripts=resources.filter(r=>r.name.includes('/_expo/static/js/web/'))
        const documents=resources.filter(r=>/\/api\/dashboard\/(today|context|bookings\/calendar)(\?|$)/.test(r.name))
        const jsEnd=Math.max(page.responseEnd,...scripts.map(r=>r.responseEnd))
        const documentEnd=Math.max(page.responseEnd,...documents.map(r=>r.responseEnd))
        const networkEnd=Math.max(page.responseEnd,...resources.map(r=>r.responseEnd))
        return {paint,ttfb:page.responseStart,html:page.responseEnd,jsWindow:jsEnd-Math.min(jsEnd,...scripts.map(r=>r.startTime)),jsEnd,documentNet:documents.reduce((sum,r)=>sum+r.duration,0),postResources:paint-Math.max(jsEnd,documentEnd),
          afterNetwork:paint-networkEnd,paintTimestamp:performance.timeOrigin+paint,
          embedded:!!document.querySelector('#dashboard-payload'),scripts:scripts.length,jsRawBytes:scripts.reduce((n,r)=>n+r.decodedBodySize,0),jsEncodedBytes:scripts.reduce((n,r)=>n+r.encodedBodySize,0),chunks:scripts.map(r=>({path:new URL(r.name).pathname.split('/').at(-1),bytes:r.decodedBodySize}))}
      })
      // The shift once the fonts the first content asked for have arrived and drawn, read after the CPU metrics so the wait is not counted in them.
      const layoutShift=await page.evaluate(()=>document.fonts.ready.then(()=>new Promise(settle=>requestAnimationFrame(()=>requestAnimationFrame(()=>settle(window.dashboardLayoutShift))))))
      const measurement = {sample,profile,screen,layoutShift,d1:nav.headers()['x-d1-round-trip-count'],...timing,
        requests:requests.filter(({started})=>started<=timing.paintTimestamp).map(({path})=>path),
        scriptMs:metrics.ScriptDuration*1000,compileMs:metrics.V8CompileDuration*1000,styleLayoutMs:(metrics.LayoutDuration+metrics.RecalcStyleDuration)*1000}
      measurements.push(measurement)
      appendFileSync(resultFile, JSON.stringify(measurement) + '\n')
      console.log(JSON.stringify(measurement))
    } finally {await context.close()}
  }
} finally {await browser.close()}

if (options.trace) {
  const lines = traceReport()
  writeFileSync(`${resultFile}.md`, lines.join('\n') + '\n', { mode: 0o600 })
  print(lines)
} else {
  printTimings()
}
const summary = []
for (const [screen, { files, packages, phases, zod }] of profilesAtPaint) {
  summary.push('', `### ${screen} 4× CPU profile before visible content`, '', 'V8 sampled self time in an additional context, outside the timing samples. Metro maps stayed on the runner.', '',
    '| Package or application layer | Sampled ms |', '| --- | ---: |')
  for (const [name, ms] of packages) summary.push(`| ${name} | ${Math.round(ms)} |`)
  summary.push('', '| Source module | Evaluation ms | Render ms | Other JS ms | Total ms |', '| --- | ---: | ---: | ---: | ---: |')
  for (const [name, { evaluation, render, other }] of files) summary.push(`| \`${name}\` | ${Math.round(evaluation)} | ${Math.round(render)} | ${Math.round(other)} | ${Math.round(evaluation + render + other)} |`)
  summary.push('', 'Chrome main-thread trace durations. These times can overlap with the sampled costs above.', '', '| Browser event | ms |', '| --- | ---: |')
  for (const [name, ms] of phases) summary.push(`| ${name} | ${Math.round(ms)} |`)
  summary.push('', `Zod sampled self time before visible content was ${Math.round(zod)} ms.`)
}
if (summary.length) print(summary)

function reportComparison(baselineFile, candidateFile) {
  const read = file => readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const arms = [['Baseline', read(baselineFile)], ['Candidate', read(candidateFile)]]
  const contexts = arms[0][1].length / (profiles.length * screens.length)
  if (contexts < 40) throw new Error(`Each arm needs at least 40 contexts per cell, found ${contexts}`)
  print([
    '## Interleaved cold-paint results',
    '',
    `Baseline and candidate alternated on this runner in blocks of 20 fresh contexts per cell, ${contexts} per cell in each arm.`,
    '',
    ...timingsTable(arms, contexts),
  ])
}

function timingsTable(arms, expected) {
  const rows = [
    '| Build | Profile | Screen | Contexts | Paint p50 / p90 | Paint after first byte p50 / p90 | HTML first byte p50 / p90 | HTML end | JS transfer window | JS after HTML | Encoded bytes | Decoded bytes | JS CPU | Compile CPU | Style / layout CPU | After scripts and documents | After last completed resource | Other tab started by the mark | Layout shift p50 / p90 |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ]
  for (const [profile] of profiles) for (const screen of screens) for (const [arm, records] of arms) {
    const cell = records.filter(item => item.profile === profile && item.screen === screen)
    if (cell.length !== expected) throw new Error(`${arm} ${profile} ${screen} must have ${expected} samples, found ${cell.length}`)
    const median = key => Math.round(quantile(cell.map(run => run[key]), .5))
    const transferTail = Math.round(quantile(cell.map(run => run.jsEnd - run.html), .5))
    const spread = values => `${Math.round(quantile(values, .5))} / ${Math.round(quantile(values, .9))}`
    const shift = values => `${quantile(values, .5).toFixed(3)} / ${quantile(values, .9).toFixed(3)}`
    const otherTab = screen === 'today' ? '/api/dashboard/bookings/calendar' : '/api/dashboard/today'
    const otherTabRequests = cell.filter(run => run.requests.includes(otherTab)).length
    rows.push(`| ${arm} | ${profile} | ${screen} | ${cell.length} | ${spread(cell.map(run => run.paint))} | ${spread(cell.map(run => run.paint - run.ttfb))} | ${spread(cell.map(run => run.ttfb))} | ${median('html')} | ${median('jsWindow')} | ${transferTail} | ${median('jsEncodedBytes')} | ${median('jsRawBytes')} | ${median('scriptMs')} | ${median('compileMs')} | ${median('styleLayoutMs')} | ${median('postResources')} | ${median('afterNetwork')} | ${otherTabRequests} | ${shift(cell.map(run => run.layoutShift))} |`)
  }
  return [...rows, '', 'Times are in milliseconds and columns show p50 unless labeled. Phone uses 4× CPU throttling and desktop uses native CPU. Paint is the dashboard-first-content mark on the frame callback after the visible screen readiness check. It uses a separate clock event from browser first paint and first contentful paint. Script CPU can overlap transfer. Layout shift is the sum of shifts without input from navigation until the fonts the first content uses have drawn.']
}

function printTimings() {
  print([
    '## Signed-in dashboard cold paint',
    '',
    `Runner CPU is ${cpus()[0]?.model ?? 'unreported'}.`,
    `Edge TCP handshake RTT from the runner over eight samples was ${quantile(rtt, .5).toFixed(1)} ms p50 (${Math.min(...rtt).toFixed(1)}–${Math.max(...rtt).toFixed(1)} ms).`,
    '',
    ...timingsTable([['Current block', measurements]], 20),
  ])
}

function print(lines) {
  const report = lines.join('\n') + '\n'
  console.log(report)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report)
}

function summarizeProfile(events) {
  const paint = events.find(event => event.name === 'dashboard-first-content' && event.cat.includes('blink.user_timing'))
  if (!paint) throw new Error('Chrome trace is missing the first-content mark')
  const files = new Map()
  const packages = new Map()
  const evaluated = events.filter(event => event.pid === paint.pid && event.tid === paint.tid && event.name === 'EvaluateScript' && event.ph === 'X')
  const phases = new Map([['EvaluateScript', 0], ['UpdateLayoutTree', 0], ['Layout', 0], ['Paint', 0]])
  const sourceOf = frame => frame?.url?.includes('/_expo/static/js/web/') ? sourceLocation(frame) : undefined
  for (const event of events) {
    if (event.pid === paint.pid && event.tid === paint.tid && event.ph === 'X' && event.ts < paint.ts && phases.has(event.name)) {
      phases.set(event.name, phases.get(event.name) + Math.min(event.dur, paint.ts - event.ts) / 1000)
    }
  }
  for (const { node, nodes, start, end } of profileSamples(events, paint)) {
    if (end > paint.ts) continue
    const source = sourceOf(node?.callFrame)
    if (!source) continue
    const path = source.module
    const pkg = path.match(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)(?!.*\/node_modules\/)/)?.[1] ?? path.split('/').slice(0, path.startsWith('apps/') ? 2 : 1).join('/')
    const times = files.get(path) ?? { evaluation: 0, render: 0, other: 0 }
    let category = evaluated.some(event => event.ts <= end && end < event.ts + event.dur) ? 'evaluation' : 'other'
    for (let caller = node; caller; caller = nodes.get(caller.parent)) {
      const frame = sourceOf(caller.callFrame)
      const name = frame?.function ?? caller.callFrame.functionName
      if (/loadModuleImplementation|metroRequire|guardedLoadModule/.test(name) || frame?.module.includes('/metro-require/require.js')) { category = 'evaluation'; break }
      if (/renderWithHooks|beginWork|commitRoot|performWorkOnRoot/.test(name) || (caller !== node && frame?.module.includes('/react-dom/cjs/'))) { category = 'render'; break }
    }
    if (category === 'other' && pkg === 'react-dom') category = 'render'
    const self = (end - start) / 1000
    times[category] += self
    files.set(path, times)
    packages.set(pkg, (packages.get(pkg) ?? 0) + self)
  }
  if (!files.size) throw new Error('Chrome trace yielded no dashboard CPU samples before first content')
  const top = map => [...map].sort((a, b) => b[1] - a[1]).slice(0, 12)
  const total = ({ evaluation, render, other }) => evaluation + render + other
  return { files: [...files].sort((a, b) => total(b[1]) - total(a[1])).slice(0, 15), packages: top(packages), phases, zod: packages.get('zod') ?? 0 }
}

function* profileSamples(events, rendererMark) {
  const profiles = new Map()
  for (const event of events) {
    if (event.pid !== rendererMark.pid) continue
    if (event.name === 'Profile' && event.tid === rendererMark.tid) {
      profiles.set(event.id, { time: event.args.data.startTime, nodes: new Map() })
    }
    // V8 emits chunks from a sampling thread, with the renderer profile's ID.
    if (event.name !== 'ProfileChunk') continue
    const profile = profiles.get(event.id)
    const { cpuProfile, timeDeltas } = event.args.data
    if (!profile || !cpuProfile) continue
    for (const node of cpuProfile.nodes ?? []) profile.nodes.set(node.id, node)
    for (const [index, id] of (cpuProfile.samples ?? []).entries()) {
      const start = profile.time
      profile.time += timeDeltas[index]
      yield { node: profile.nodes.get(id), nodes: profile.nodes, start, end: profile.time }
    }
  }
}

function recordNetwork(session) {
  const requests = []
  const active = new Map()
  session.on('Network.requestWillBeSent', ({ requestId, request, timestamp, type, initiator, redirectResponse }) => {
    if (redirectResponse) Object.assign(active.get(requestId) ?? {}, { end: timestamp, status: redirectResponse.status })
    const url = new URL(request.url)
    // Request URLs can carry signed asset credentials. Keep the path and the names of query parameters.
    const query = [...new Set(url.searchParams.keys())].join('&')
    const item = {
      url: url.protocol === 'data:' ? 'data:' : url.origin + url.pathname + (query ? '?' + query : ''),
      method: request.method, type, initiator: initiator.type, start: timestamp,
    }
    requests.push(item)
    active.set(requestId, item)
  })
  session.on('Network.responseReceived', ({ requestId, response, timestamp, type }) => {
    const item = active.get(requestId)
    if (item) Object.assign(item, { response: timestamp, status: response.status, type })
  })
  const finish = ({ requestId, timestamp, errorText }) => {
    const item = active.get(requestId)
    if (item) Object.assign(item, { end: timestamp, error: errorText })
    active.delete(requestId)
  }
  session.on('Network.loadingFinished', finish)
  session.on('Network.loadingFailed', finish)
  return requests
}

function sourceLocation(frame) {
  const file = frame.url ? basename(new URL(frame.url, origin).pathname) : '(native)'
  if (!sourceMaps.has(file)) {
    sourceMaps.set(file, readSourceMap(file))
  }
  const entry = sourceMaps.get(file)?.findEntry(frame.lineNumber, frame.columnNumber)
  return {
    module: entry?.originalSource?.replace(/^\//, '') ?? file,
    line: (entry?.originalLine ?? frame.lineNumber ?? -1) + 1 || null,
    column: (entry?.originalColumn ?? frame.columnNumber ?? -1) + 1 || null,
    function: entry?.name || frame.functionName || '(anonymous)',
    mapped: !!entry?.originalSource,
  }
}

function readSourceMap(file) {
  const path = [process.env.DASHBOARD_PROFILE_MAPS, scriptDir].filter(Boolean)
    .map(dir => join(dir, file + '.map')).find(existsSync)
  return path ? new SourceMap(JSON.parse(readFileSync(path, 'utf8'))) : null
}

async function loadTraceSourceMaps(scripts) {
  await Promise.all([...new Set(scripts.map(script => script.url))].map(async url => {
    const file = basename(new URL(url).pathname)
    if (sourceMaps.has(file)) return
    const local = readSourceMap(file)
    if (local) {
      sourceMaps.set(file, local)
      return
    }
    const response = await fetch(url + '.map')
    if (response.status === 404 || response.status === 403 || response.headers.get('content-type')?.includes('text/html')) {
      sourceMaps.set(file, null)
      return
    }
    if (!response.ok) throw new Error(`Source map for ${file} returned HTTP ${response.status}`)
    sourceMaps.set(file, new SourceMap(await response.json()))
  }))
}

function summarizeTrace(events, timing, requests) {
  const mark = events.find(event => event.name === 'dashboard-root-content' && event.cat.includes('blink.user_timing'))
  if (!mark) throw new Error('Chrome trace is missing the root-content mark')
  const zero = mark.ts - timing.root * 1000
  const ms = timestamp => (timestamp - zero) / 1000
  const main = events.filter(event => event.pid === mark.pid && event.tid === mark.tid).sort((a, b) => a.ts - b.ts)
  const buckets = ['idle', 'other', 'execute', 'compile', 'htmlParse', 'styleLayout', 'paint']
  const boundaries = (start, end) => [{ ts: start, bucket: 0, count: 0 }, { ts: end, bucket: 0, count: 0 }]
  const start = zero + timing.html * 1000
  const end = zero + timing.fcp * 1000
  if (end <= start) throw new Error('FCP preceded HTML response end; there is no post-HTML window to profile')
  const root = Math.min(end, Math.max(start, mark.ts))
  const points = [...boundaries(start, end), { ts: root, bucket: 0, count: 0 }]
  const bucketOf = name => {
    if (/^(PrePaint|Paint|Layerize|UpdateLayer|CompositeLayers|Commit)$/.test(name)) return 6
    if (/^(UpdateLayoutTree|Layout|RecalculateStyles|ScheduleStyleRecalculation)$/.test(name)) return 5
    if (name === 'ParseHTML') return 4
    if (/^(?:v8[.:].*?(?:compile|parse|deserializ)\w*|CompileScript)$/i.test(name)) return 3
    if (/^(EvaluateScript|EvaluateModule|FunctionCall|RunMicrotasks|v8\.execute|v8\.callFunction)$/.test(name)) return 2
    if (name === 'RunTask') return 1
    return 0
  }
  for (const event of main) {
    if (event.ph !== 'X' || !event.dur) continue
    const bucket = bucketOf(event.name)
    const from = Math.max(start, event.ts)
    const to = Math.min(end, event.ts + event.dur)
    if (!bucket || to <= from) continue
    points.push({ ts: from, bucket, count: 1 }, { ts: to, bucket, count: -1 })
  }
  const beforeRoot = Object.fromEntries(buckets.map(name => [name, 0]))
  const afterRoot = { ...beforeRoot }
  const active = buckets.map(() => 0)
  let previous = start
  for (const { ts, bucket, count } of points.sort((a, b) => a.ts - b.ts)) {
    const phase = previous < root ? beforeRoot : afterRoot
    phase[buckets[Math.max(0, active.findLastIndex(count => count > 0))]] += (ts - previous) / 1000
    active[bucket] += count
    previous = ts
  }
  const functions = new Map()
  for (const sample of profileSamples(events, mark)) {
    const self = (Math.min(end, sample.end) - Math.max(start, sample.start)) / 1000
    const frame = sample.node?.callFrame
    if (self <= 0 || !frame || ['(root)', '(idle)', '(program)'].includes(frame.functionName)) continue
    const location = sourceLocation(frame)
    const key = JSON.stringify(location)
    const row = functions.get(key) ?? { ...location, self: 0 }
    row.self += self
    functions.set(key, row)
  }
  if (!functions.size) throw new Error('Chrome trace yielded no sampled functions between HTML end and FCP')
  const evaluations = main.filter(event => /^Evaluate(Script|Module)$/.test(event.name) && event.ph === 'X')
    .map(event => ({ url: event.args?.data?.url ?? '(inline or unknown)', start: ms(event.ts), end: ms(event.ts + event.dur) }))
  const initialEvaluated = new Set(evaluations.filter(event => event.start < timing.root && timing.namedScripts.includes(event.url)).map(event => event.url))
  const initialScriptsEnd = Math.max(...timing.scripts.filter(script => initialEvaluated.has(script.url)).map(script => script.end))
  if (!Number.isFinite(initialScriptsEnd)) throw new Error('No evaluated startup script matched browser resource timings')
  const firstRootPaint = main.find(event => event.name === 'Paint' && event.ts >= mark.ts && event.ts <= end)
  // Streaming parse events on different threads can overlap each other and the renderer budget.
  const backgroundParseThreadMs = events.filter(event => event.pid === mark.pid && event.tid !== mark.tid
    && event.name === 'v8.parseOnBackgroundParsing' && event.ph === 'X')
    .reduce((sum, event) => sum + Math.max(0, Math.min(end, event.ts + event.dur) - Math.max(start, event.ts)) / 1000, 0)
  const documentRequest = requests.find(item => item.type === 'Document')
  if (!documentRequest || Math.abs(ms(documentRequest.end * 1e6) - timing.html) > 25) {
    throw new Error('Chrome trace and CDP network clocks did not agree on HTML response end')
  }
  const network = requests.map(item => ({
    ...item, start: ms(item.start * 1e6), response: item.response === undefined ? null : ms(item.response * 1e6),
    end: item.end === undefined ? null : ms(item.end * 1e6),
  }))
  return {
    ...timing, beforeRoot, afterRoot, evaluations, network, initialScriptsEnd, backgroundParseThreadMs,
    firstRootPaint: firstRootPaint ? ms(firstRootPaint.ts) : null,
    inFlight: network.filter(item => item.start < timing.fcp && (item.end ?? Infinity) > timing.root),
    functions: [...functions.values()].sort((a, b) => b.self - a.self).slice(0, 25),
  }
}

function traceReport() {
  const lines = [
    `## ${options.trace} cold-load traces`,
    '',
    'Times are milliseconds. Timeline timestamps are relative to navigation start. Main-thread wall-time buckets are exclusive, with nested compile, HTML, style/layout and paint time taken out of script execution. Idle means outside traced renderer main-thread work; resource fetches, compilation on other threads and frame presentation can overlap it.',
    '',
    '| CPU | Script delivery | Runs | TTFB | HTML end | Last startup script received | Root content | First paint | FCP | Dashboard-ready mark | HTML end → FCP p50 / p90 | Root → FCP p50 / p90 |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ]
  const median = values => quantile(values, .5).toFixed(1)
  const spread = values => median(values) + ' / ' + quantile(values, .9).toFixed(1)
  const groups = Map.groupBy(measurements, run => `${run.cpu}× | ${run.delivery}`)
  for (const [cell, runs] of groups) {
    const difference = field => spread(runs.map(run => run.fcp - run[field]))
    lines.push(`| ${cell} | ${runs.length} | ${['ttfb', 'html', 'initialScriptsEnd', 'root', 'fp', 'fcp', 'ready'].map(field => median(runs.map(run => run[field]))).join(' | ')} | ${difference('html')} | ${difference('root')} |`)
  }
  lines.push('', '| CPU | Script delivery | Main-thread activity | HTML end → root p50 | Root → FCP p50 | HTML end → FCP p50 |', '| --- | --- | --- | ---: | ---: | ---: |')
  for (const [cell, runs] of groups) {
    for (const bucket of Object.keys(runs[0].beforeRoot)) {
      lines.push(`| ${cell} | ${bucket} | ${median(runs.map(run => run.beforeRoot[bucket]))} | ${median(runs.map(run => run.afterRoot[bucket]))} | ${median(runs.map(run => run.beforeRoot[bucket] + run.afterRoot[bucket]))} |`)
    }
  }
  lines.push('', 'The JSONL has each run’s evaluated scripts, all network requests, requests overlapping root → FCP, and top 25 sampled functions by self time. The companion directory holds Chrome traces and a screenshot per CPU rate.')
  return lines
}
