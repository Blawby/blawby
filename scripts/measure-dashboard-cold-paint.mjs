import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { lookup } from 'node:dns/promises'
import { createConnection } from 'node:net'
import { once } from 'node:events'
import { SourceMap } from 'node:module'
import { cpus } from 'node:os'
import { basename, join } from 'node:path'
import { chromium } from 'playwright'
import { credentialCookie } from './utils/e2e-auth.mjs'

const profiles = [['phone', 390, 844, 4], ['desktop', 1440, 900, 1]]
// All Homes is the Homes tab's listing grid; Calendar opens on the workspace's default view.
const screens = ['today', 'calendar', 'homes']
const paths = { today: '', calendar: '/calendar', homes: '/products' }
const [host, workspace, resultFile, build] = process.argv.slice(2)
const measurements = []
const quantile = (values, p) => values.toSorted((a, b) => a - b)[Math.ceil(values.length * p) - 1]
if (host === '--report') {
  reportComparison(workspace, resultFile)
  process.exit(0)
}
const url = new URL(host)
if (url.protocol !== 'https:' || url.href !== url.origin + '/' || !/^[a-z0-9][a-z0-9-]*$/.test(workspace) || !resultFile || !build) {
  throw new Error('Supply an HTTPS origin, workspace slug, results file, and the exported web build that was deployed')
}
// The entry script's name is the build's content hash: the page of the version just deployed names it, and the page of the version it replaced does not.
const entries = readdirSync(join(build, '_expo/static/js/web')).filter(file => /^entry-[0-9a-f]+\.js$/.test(file))
if (entries.length !== 1) throw new Error(`The deployed build has ${entries.length} entry scripts`)
const entry = `/_expo/static/js/web/${entries[0]}`
const origin = url.origin
const hadSamples = existsSync(resultFile)
const profileMaps = hadSamples ? undefined : process.env.DASHBOARD_PROFILE_MAPS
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
for (let check = 0, served = 0; served < 15; check++) {
  if (check === 180) throw new Error('The deployed dashboard did not serve its page and the scripts it names for 15 seconds running')
  const page = await fetch(`${origin}/dashboard/${workspace}`, { headers: { cookie } })
  if (page.status !== 200) throw new Error(`The dashboard page answered ${page.status}`)
  // Every script the page names: the entry it runs (`<script src>`) as well as the chunks it preloads. Two builds share most chunks, so the entry
  // is the script that tells a page of one version from the other.
  const named = [...new Set([...(await page.text()).matchAll(/<(?:script src|link rel="preload" as="script" href)="(\/_expo\/static\/js\/web\/[^"]+)"/g)].map(([, src]) => src))]
  if (!named.length) throw new Error('The dashboard page names no scripts')
  if (!named.includes(entry)) {
    served = 0
    await new Promise(resolve => setTimeout(resolve, 1000))
    continue
  }
  const scripts = named.map(src => new URL(src, origin))
  // Those scripts name the chunks a screen loads later; a page drawn before they are served fails on the first one it opens.
  const answers = await Promise.all(scripts.map(src => fetch(src)))
  const bodies = await Promise.all(answers.map(answer => answer.text()))
  const chunks = [...new Set(bodies.flatMap(body => [...body.matchAll(/\/_expo\/static\/js\/web\/[^"']+\.js/g)].map(([path]) => path)))]
    .map(path => new URL(path, origin)).filter(chunk => !scripts.some(src => src.href === chunk.href))
  const later = await Promise.all(chunks.map(chunk => fetch(chunk, { method: 'HEAD' })))
  served = [...answers, ...later].every(answer => answer.status === 200 && answer.headers.get('content-type')?.includes('javascript')) ? served + 1 : 0
  await new Promise(resolve => setTimeout(resolve, 1000))
}
const cookies = cookie.split('; ').map(value => ({name:value.slice(0,value.indexOf('=')),value:value.slice(value.indexOf('=')+1),url:origin}))
const browser=await chromium.launch({channel:'chromium'})
try {
  const cells = profiles.flatMap(profile => screens.map(screen => ({ profile, screen, trace: false })))
  // A deploy starts new Worker isolates, whose first answers take up to a second longer: the first navigations are made and not timed.
  const experiments = [...cells, ...cells].map(cell => ({ ...cell, sample: 0 }))
  for (let sample = 1; sample <= 20; sample++) experiments.push(...cells.map(cell => ({ ...cell, sample })))
  if (profileMaps) for (const screen of screens) experiments.push({ sample: 1, profile: profiles[0], screen, trace: true })
  for (const { sample, profile: [profile, width, height, cpu], screen, trace } of experiments) {
    const context=await browser.newContext({viewport:{width,height},deviceScaleFactor:1,isMobile:profile==='phone',hasTouch:profile==='phone',locale:'en-US',timezoneId:'America/Los_Angeles',serviceWorkers:'block',storageState:{cookies:[],origins:[{origin,localStorage:[{name:`blawby.notification-offer.${userId}`,value:'true'}]}]}})
    await context.addCookies(cookies)
    try {
      const page=await context.newPage()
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
      let tracing
      if (trace) {
        tracing = await browser.newBrowserCDPSession()
        tracing.on('Tracing.dataCollected', ({ value }) => events.push(...value))
        await tracing.send('Tracing.start', { categories: 'blink.user_timing,devtools.timeline,disabled-by-default-v8.cpu_profiler' })
      }
      const nav=await page.goto(origin+path,{waitUntil:'commit'})
      if (nav?.status()!==200) throw new Error(`${screen} HTTP ${nav?.status()}`)
      await page.waitForFunction(()=>performance.getEntriesByName('dashboard-first-content').length>0).catch(cause=>{
        throw new Error(`${profile} ${screen} sample ${sample} drew no content; failed responses: ${failed.join(', ') || 'none'}`, { cause })
      })
      if (!sample) continue
      if (tracing) {
        const stopped = once(tracing, 'Tracing.tracingComplete')
        await tracing.send('Tracing.end')
        await stopped
        await tracing.detach()
        profilesAtPaint.push([screen, summarizeProfile(events)])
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

printTimings()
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
  return [...rows, '', 'Times are in milliseconds and columns show p50 unless labeled. Script CPU can overlap transfer. Layout shift is the sum of shifts without input from navigation until the fonts the first content uses have drawn.']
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
  const profiles = new Map()
  const sources = new Map()
  const frames = new Map()
  const files = new Map()
  const packages = new Map()
  const evaluated = events.filter(event => event.pid === paint.pid && event.tid === paint.tid && event.name === 'EvaluateScript' && event.ph === 'X')
  const phases = new Map([['EvaluateScript', 0], ['UpdateLayoutTree', 0], ['Layout', 0], ['Paint', 0]])
  const sourceOf = frame => {
    if (!frame?.url?.includes('/_expo/static/js/web/')) return undefined
    if (frames.has(frame)) return frames.get(frame)
    const file = basename(new URL(frame.url, origin).pathname)
    if (!sources.has(file)) sources.set(file, new SourceMap(JSON.parse(readFileSync(join(profileMaps, file + '.map'), 'utf8'))))
    const mapped = sources.get(file).findEntry(frame.lineNumber, frame.columnNumber)
    const source = { path: (mapped.originalSource ?? file).replace(/^\//, ''), name: mapped.name ?? frame.functionName }
    frames.set(frame, source)
    return source
  }
  for (const event of events) {
    if (event.pid !== paint.pid) continue
    if (event.tid === paint.tid && event.ph === 'X' && event.ts < paint.ts && phases.has(event.name)) {
      phases.set(event.name, phases.get(event.name) + Math.min(event.dur, paint.ts - event.ts) / 1000)
    }
    if (event.name === 'Profile') {
      profiles.set(event.id, { time: event.args.data.startTime, nodes: new Map() })
      continue
    }
    if (event.name !== 'ProfileChunk') continue
    const running = profiles.get(event.id)
    const { cpuProfile, timeDeltas } = event.args.data
    if (!running || !cpuProfile) continue
    for (const node of cpuProfile.nodes ?? []) running.nodes.set(node.id, node)
    for (const [index, id] of (cpuProfile.samples ?? []).entries()) {
      const delta = timeDeltas[index]
      running.time += delta
      if (running.time > paint.ts) break
      const source = sourceOf(running.nodes.get(id)?.callFrame)
      if (!source) continue
      const { path } = source
      const pkg = path.match(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)(?!.*\/node_modules\/)/)?.[1] ?? path.split('/').slice(0, path.startsWith('apps/') ? 2 : 1).join('/')
      const times = files.get(path) ?? { evaluation: 0, render: 0, other: 0 }
      let category = evaluated.some(event => event.ts <= running.time && running.time < event.ts + event.dur) ? 'evaluation' : 'other'
      for (let caller = running.nodes.get(id); caller; caller = running.nodes.get(caller.parent)) {
        const frame = sourceOf(caller.callFrame)
        const name = frame?.name ?? caller.callFrame?.functionName ?? ''
        if (/loadModuleImplementation|metroRequire|guardedLoadModule/.test(name) || frame?.path.includes('/metro-require/require.js')) { category = 'evaluation'; break }
        if (/renderWithHooks|beginWork|commitRoot|performWorkOnRoot/.test(name) || (frame !== source && frame?.path.includes('/react-dom/cjs/'))) { category = 'render'; break }
      }
      if (category === 'other' && pkg === 'react-dom') category = 'render'
      times[category] += delta / 1000
      files.set(path, times)
      packages.set(pkg, (packages.get(pkg) ?? 0) + delta / 1000)
    }
  }
  if (!files.size) throw new Error('Chrome trace yielded no dashboard CPU samples before first content')
  const top = map => [...map].sort((a, b) => b[1] - a[1]).slice(0, 12)
  const total = ({ evaluation, render, other }) => evaluation + render + other
  return { files: [...files].sort((a, b) => total(b[1]) - total(a[1])).slice(0, 15), packages: top(packages), phases, zod: packages.get('zod') ?? 0 }
}
