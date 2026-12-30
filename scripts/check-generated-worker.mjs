import fs from 'node:fs'
import path from 'node:path'
import { initSync, parse } from 'es-module-lexer'

const serverRoot = path.resolve('.output/server')
const forbiddenSpecifiers = new Set(['nitropack/runtime', '@nuxt/devalue'])
const forbiddenGeneratedConfigs = [
  '.wrangler/deploy/config.json',
  '.output/server/wrangler.json',
]

const generatedConfigMatches = forbiddenGeneratedConfigs.filter(filePath => fs.existsSync(filePath))
if (generatedConfigMatches.length > 0) {
  throw new Error([
    'Nitro cloudflare.deployConfig must remain false.',
    'Redirected generated Wrangler configurations are forbidden.',
    `Remove: ${generatedConfigMatches.join(', ')}`,
  ].join('\n'))
}

const wranglerConfigPath = path.resolve('wrangler.toml')
if (!fs.existsSync(wranglerConfigPath)) {
  throw new Error(`Root Wrangler configuration is missing: ${wranglerConfigPath}`)
}

const wranglerConfig = fs.readFileSync(wranglerConfigPath, 'utf8')
if (!/^\s*main\s*=\s*["']\.output\/server\/index\.mjs["']\s*$/m.test(wranglerConfig)) {
  throw new Error('Root Wrangler main must be .output/server/index.mjs')
}

if (!fs.existsSync(serverRoot)) {
  throw new Error(`Generated Worker directory is missing: ${serverRoot}`)
}

const matches = []

function scanDirectory(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      scanDirectory(entryPath)
      continue
    }

    if (!/\.(?:cjs|js|mjs)$/.test(entry.name)) {
      continue
    }

    const file = path.relative(process.cwd(), entryPath)
    const [imports] = parse(fs.readFileSync(entryPath, 'utf8'), file)
    for (const { n: specifier } of imports) {
      if (!specifier) continue
      if (forbiddenSpecifiers.has(specifier)) {
        matches.push(`${file} imports unsupported module ${specifier}`)
      } else if (/^\.\.?\//.test(specifier)) {
        const target = path.resolve(directory, specifier)
        if (!target.startsWith(serverRoot + path.sep) || !fs.statSync(target, { throwIfNoEntry: false })?.isFile()) {
          matches.push(`${file} imports ${specifier} outside the Worker upload or missing from it`)
        }
      }
    }
  }
}

initSync()
scanDirectory(serverRoot)

if (matches.length > 0) {
  throw new Error(`Generated Worker contains invalid imports:\n${matches.join('\n')}`)
}

console.log(`Generated Worker imports validated: ${serverRoot}`)
