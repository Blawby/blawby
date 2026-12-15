import assert from 'node:assert/strict'
import { copyFileSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { brotliCompressSync, constants } from 'node:zlib'

const [traceDir, reportDir, baselineBuild, candidateBuild] = process.argv.slice(2)
const entryPattern = /^entry-[a-f0-9]+\.js$/
const median = (rows, key) => {
  const values = rows.map(row => row[key]).sort((a, b) => a - b)
  return ((values[4] + values[5]) / 2).toFixed(1)
}
const header = (response, name) => response.headers.find(field => field.name.toLowerCase() === name)?.value

function measure(row, files, entry, candidate) {
  const observed = new Set(row.namedScripts.map(url => new URL(url).pathname))
  for (const file of files) assert(observed.has(file), `The measured Today document names ${file}`)
  const url = row.namedScripts.find(url => new URL(url).pathname === entry)
  const requests = row.network.filter(request => request.url === url)
  assert.equal(requests.length, 1, 'The browser fetched the entry exactly once')
  const [request] = requests
  const trace = JSON.parse(readFileSync(row.artifact + '.trace.json', 'utf8')).traceEvents
  const sends = trace.filter(event => event.name === 'ResourceSendRequest').map(event => event.args.data)
  const responses = trace.filter(event => event.name === 'ResourceReceiveResponse').map(event => event.args.data)
  const document = responses.find(response => response.requestId === sends.find(send => send.resourceType === 'Document')?.requestId)
  const sent = sends.find(send => send.url === url)
  const response = responses.find(response => response.requestId === sent?.requestId)
  assert(document && response?.timing, 'The trace records the document and entry response timings')
  assert.equal(request.status, 200)
  assert.equal(sent.renderBlocking, 'non_blocking')
  if (candidate) {
    const links = header(document, 'link')?.split(/,\s*/) ?? []
    assert.deepEqual(links.toSorted(), files.map(path =>
      `<${path}>; rel=preload; as=script${path === entry ? '; fetchpriority=high' : ''}`).toSorted())
    assert(header(document, 'cache-control')?.includes('no-store'))
    for (const path of files) {
      const startupRequests = sends.filter(send => send.url && new URL(send.url).pathname === path)
      assert.equal(startupRequests.length, 1, `Expected one concurrent fetch for ${path}`)
      assert.equal(startupRequests[0].renderBlocking, 'non_blocking', path)
    }
  }
  const { receiveHeadersStart, sendEnd } = response.timing
  return {
    cpu: row.cpu,
    start: request.start,
    priority: sent.priority,
    headers: receiveHeadersStart - sendEnd,
    transfer: request.end - row.html,
    fcp: row.fcp - row.html,
  }
}

console.log('| Arm | CPU | Runs | Entry request start (ms) | Initial priority | Sent → headers (ms) | HTML end → entry complete (ms) | HTML end → FCP (ms) |')
console.log('| --- | --- | ---: | ---: | --- | ---: | ---: | ---: |')
const sizes = []
for (const [arm, build] of [['baseline', baselineBuild], ['candidate', candidateBuild]]) {
  // The live DOM can also contain scripts injected by the other tabs' prefetch after Today draws.
  const manifest = JSON.parse(readFileSync(join(build, '../server/page.json'), 'utf8'))
  const bootstrap = [...manifest.html.matchAll(/<script src="(\/_expo\/static\/js\/web\/[^"]+\.js)" defer><\/script>/g)].map(([, path]) => path)
  const files = [...new Set([...bootstrap, ...manifest.route, ...manifest.screens.today])]
  const entry = bootstrap.find(path => entryPattern.test(basename(path)))
  assert(entry, `The ${arm} export names an entry script`)
  const batches = readdirSync(traceDir).filter(name => name.startsWith(arm + '.'))
  assert.equal(batches.length, 4)
  const rows = batches.flatMap(batch => readFileSync(join(traceDir, batch, 'trace.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)))
  const measured = rows.map(row => measure(row, files, entry, arm === 'candidate'))
  for (const cpu of [1, 4]) {
    const cell = measured.filter(row => row.cpu === cpu)
    assert.equal(cell.length, 10)
    const counts = Object.groupBy(cell, row => row.priority)
    const priorities = Object.entries(counts).map(([priority, values]) => `${priority} (${values.length})`).join(', ')
    console.log(`| ${arm} | ${cpu}× | ${cell.length} | ${median(cell, 'start')} | ${priorities} | ${median(cell, 'headers')} | ${median(cell, 'transfer')} | ${median(cell, 'fcp')} |`)
  }
  const bytes = files.map(path => {
    const file = readFileSync(join(build, path))
    return { path, decoded: file.length, brotli: brotliCompressSync(file, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }).length }
  })
  const entryBytes = bytes.find(file => file.path === entry)
  sizes.push(`| ${arm} | ${basename(entryBytes.path)} | ${entryBytes.decoded} | ${entryBytes.brotli} | ${bytes.reduce((total, file) => total + file.decoded, 0)} | ${bytes.reduce((total, file) => total + file.brotli, 0)} |`)
  if (arm === 'candidate') copyFileSync(rows.find(row => row.cpu === 4 && row.sample === 1).artifact + '.png', join(reportDir, 'phone-today.png'))
}

console.log('\n| Arm | Entry | Entry decoded | Entry Brotli | Startup decoded | Startup Brotli |')
console.log('| --- | --- | ---: | ---: | ---: | ---: |')
console.log(sizes.join('\n'))
