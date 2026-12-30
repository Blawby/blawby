import { renderMcpToolReference } from '~/server/utils/mcp-documentation'

let reference: Promise<string> | undefined

export function loadMcpToolReference(): Promise<string> {
  reference ??= import('~/server/utils/mcp-tools/index').then(({ MCP_PUBLIC_TOOLS }) => renderMcpToolReference(MCP_PUBLIC_TOOLS))
  return reference
}
