#!/usr/bin/env -S node --experimental-strip-types
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { register } from 'node:module'
import { fileURLToPath } from 'node:url'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'

register('../tests/unit/support/alias-hooks.mjs', import.meta.url)

// Claude's 250 KB limit includes the directory listing text. Reserve 10 KB for it.
const LIST_RESPONSE_BYTES_LIMIT = 240_000
const CODEX_NOTES_LIMIT = 5_000

const [
  { mcpToolsListResult },
  { mcpServerIdentity },
  { MCP_PUBLIC_TOOLS, MCP_TOOLS },
  { MCP_PROMPTS, renderMcpPrompt, referencedMcpTools },
  { mcpDisclosure, mcpDocumentationToolContract, mcpDocumentationFingerprint },
] = await Promise.all([
  import('../server/utils/mcp-listing.ts'),
  import('../server/utils/mcp-discovery.ts'),
  import('../server/utils/mcp-tools/index.ts'),
  import('../server/utils/mcp-prompts.ts'),
  import('../server/utils/mcp-documentation.ts'),
])

const root = fileURLToPath(new URL('..', import.meta.url))
const snapshotFile = path.join(root, 'server/utils/mcp-catalog-snapshots/tenant.json')
function json(value) {
  return `${JSON.stringify(value, null, 2)}\n`
}

export function documentationDependencies(text, tools, previousTools = []) {
  const byName = new Map(tools.map(tool => [tool.name, tool]))
  const names = referencedMcpTools(text, [...byName.keys()], previousTools.map(tool => tool.name))
  for (const [, anchor] of text.matchAll(/mcp-tool-reference(?:\.md)?#([a-zA-Z0-9_-]+)/g)) {
    if (!byName.has(anchor)) throw new Error(`Unknown MCP tool reference anchor: ${anchor}`)
    names.push(anchor)
  }
  return Object.fromEntries([...new Set(names)].sort().map(name => [name, mcpDocumentationFingerprint([byName.get(name)])]))
}

export function promptSnapshots(tools, previousTools = []) {
  return MCP_PROMPTS.map(prompt => {
    const args = Object.fromEntries(prompt.arguments.map(argument => [argument.name, `<${argument.name}>`]))
    const rendered = renderMcpPrompt(prompt.name, args)
    let toolContracts
    try {
      toolContracts = documentationDependencies(rendered.text, tools, previousTools)
    } catch (error) {
      throw new Error(`Runtime workflow ${prompt.name}: ${error.message}`, { cause: error })
    }
    return {
      ...prompt,
      rendered,
      toolContracts,
    }
  })
}

function catalogSnapshot(tools, fingerprint, previous) {
  return {
    surface: 'tenant',
    fingerprint,
    documentationFingerprint: mcpDocumentationFingerprint(tools),
    tools: tools.map(mcpDocumentationToolContract).sort((a, b) => a.name.localeCompare(b.name)),
    prompts: promptSnapshots(tools, previous?.tools),
  }
}

async function listResponseBytes(result) {
  const handler = createMcpHandler(() => {
    const server = new McpServer(mcpServerIdentity({}), { capabilities: { tools: {} } })
    server.server.setRequestHandler('tools/list', () => result)
    return server
  }, { responseMode: 'json' })
  const client = new Client({ name: 'catalog-check', version: '1.0.0' }, {
    versionNegotiation: { mode: { pin: '2026-07-28' } },
  })
  let bytes
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost/api/mcp'), {
    fetch: async (input, init) => {
      const request = new Request(input, init)
      const response = await handler.fetch(request)
      if (request.headers.get('mcp-method') === 'tools/list') bytes = (await response.clone().arrayBuffer()).byteLength
      return response
    },
  })
  try {
    await client.connect(transport)
    const { tools } = await client.listTools()
    if (tools.length !== result.tools.length) throw new Error('The client did not receive the complete tool list')
    for (const tool of tools) {
      if (!tool.title?.trim() || tool.annotations?.title !== tool.title) throw new Error(`${tool.name} needs matching titles in tools/list`)
      for (const key of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) {
        if (typeof tool.annotations[key] !== 'boolean') throw new Error(`${tool.name} is missing ${key} in tools/list`)
      }
    }
  } finally {
    await client.close()
  }
  if (bytes === undefined) throw new Error('The MCP client received no tools/list response')
  return bytes
}

async function main() {
  const args = process.argv.slice(2)
  for (const arg of args) if (arg !== '--write') throw new Error(`Unknown catalog argument: ${arg}`)
  const mode = args.includes('--write') ? '--write' : '--check'

  const previous = existsSync(snapshotFile) ? JSON.parse(readFileSync(snapshotFile, 'utf8')) : null
  const dispatchNames = new Set(MCP_TOOLS.map(tool => tool.name))
  const failures = []
  for (const tool of MCP_PUBLIC_TOOLS) {
    if (typeof tool.description !== 'string' || !tool.description.trim()) failures.push(`tenant: ${tool.name} needs a nonempty description`)
    if (!dispatchNames.has(tool.name)) failures.push(`tenant: public tool ${tool.name} is absent from dispatch`)
    // ChatGPT's connector matches a pattern against the whole value; JSON Schema finds it anywhere. Only a
    // pattern anchored at both ends means the same to both: '\S' refused every ID longer than one character.
    JSON.stringify([tool.inputSchema, tool.outputSchema], (key, value) => {
      if (key === 'pattern' && typeof value === 'string' && !(value.startsWith('^') && value.endsWith('$'))) failures.push(`tenant: ${tool.name} has unanchored pattern ${JSON.stringify(value)}`)
      return value
    })
  }

  const result = mcpToolsListResult(MCP_PUBLIC_TOOLS)
  const reversed = mcpToolsListResult(MCP_PUBLIC_TOOLS.toReversed())
  const fingerprint = result._meta['blawby/catalogFingerprint']
  if (fingerprint !== reversed._meta['blawby/catalogFingerprint']) failures.push('tenant: catalog fingerprint is not deterministic across tool order')

  let largestTool = 0
  for (const tool of result.tools) {
    const bytes = Buffer.byteLength(JSON.stringify(tool))
    largestTool = Math.max(largestTool, bytes)
    if (bytes > 100_000) failures.push(`${tool.name} is ${bytes} bytes, over Claude’s 100 KB per-tool budget`)
  }
  const responseBytes = await listResponseBytes(result)
  if (responseBytes > LIST_RESPONSE_BYTES_LIMIT) failures.push(`tenant: tools/list response is ${responseBytes} bytes, over the ${LIST_RESPONSE_BYTES_LIMIT} byte budget for Claude's directory`)
  // Codex drops every note on oversized input schemas. Tool descriptions carry those notes instead.
  const unnoted = result.tools.filter(tool => Buffer.byteLength(JSON.stringify(tool.inputSchema)) > CODEX_NOTES_LIMIT).map(tool => tool.name)
  if (unnoted.length) failures.push(`tenant: MCP tool inputs over ${CODEX_NOTES_LIMIT} bytes lose every note in Codex: ${unnoted.join(', ')}`)

  const readmeFile = path.join(root, 'README.md')
  const readme = readFileSync(readmeFile, 'utf8')
  const section = /<!-- mcp-disclosure -->[\s\S]*?<!-- \/mcp-disclosure -->/
  if (!section.test(readme)) failures.push('README.md needs the MCP disclosure markers')
  const updated = readme.replace(section, () => `<!-- mcp-disclosure -->\n${mcpDisclosure(MCP_PUBLIC_TOOLS)}\n<!-- /mcp-disclosure -->`)
  if (mode === '--check' && updated !== readme) failures.push('README.md disclosure drifted (run yarn mcp:catalog:write)')

  const generated = catalogSnapshot(MCP_PUBLIC_TOOLS, fingerprint, previous)

  if (mode === '--write') {
    if (!failures.length) {
      mkdirSync(path.dirname(snapshotFile), { recursive: true })
      if (updated !== readme) writeFileSync(readmeFile, updated)
      writeFileSync(snapshotFile, json(generated))
      console.log('Wrote MCP catalog snapshot.')
    }
  } else if (!previous) {
    failures.push('tenant: missing catalog snapshot (run yarn mcp:catalog:write)')
  } else if (json(previous) !== json(generated)) {
    failures.push('tenant: catalog or runtime workflow snapshot drifted (run yarn mcp:catalog:write and review the diff)')
  }

  if (failures.length) throw new Error(`MCP tool catalog check failed:\n${failures.map(failure => `- ${failure}`).join('\n')}`)
  console.log(`MCP tool catalog check passed. ${result.tools.length} tools, ${responseBytes} bytes in tools/list, largest tool ${largestTool} bytes.`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
