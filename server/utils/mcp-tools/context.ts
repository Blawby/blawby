import type { McpToolDefinition } from './shared'
import { globalTool, locationListItemObject, organizationListItemObject, withToolAnnotations, workspaceContextObject } from './shared'

export const CONTEXT_TOOLS: McpToolDefinition[] = [
  globalTool(withToolAnnotations({
      name: 'get_workspace_context',
      description: 'Read the selected business and location, and the businesses you can use.',
      domain: 'context',
      minimumRole: 'member',
      inputSchema: { type: 'object', properties: {}, additionalProperties: true },
      outputSchema: {
        type: 'object',
        properties: {
          context: workspaceContextObject,
          organizations: { type: 'array', items: organizationListItemObject },
          locations: { type: 'array', items: locationListItemObject },
        },
        required: ['context', 'organizations', 'locations'],
      },
    })),
  globalTool(withToolAnnotations({
      name: 'set_workspace_context',
      description: 'Select the business or location later calls use. An ID given on a call wins over it.',
      domain: 'context',
      minimumRole: 'member',
      inputSchema: {
        type: 'object',
        properties: {
          organization_id: { type: 'string', minLength: 1, pattern: '^[\\s\\S]*\\S[\\s\\S]*$' },
          location_id: { type: 'string', minLength: 1, pattern: '^[\\s\\S]*\\S[\\s\\S]*$', description: 'From list_locations.' },
        },
        anyOf: [{ required: ['organization_id'] }, { required: ['location_id'] }],
        additionalProperties: true,
      },
      outputSchema: {
        type: 'object',
        properties: {
          success: { type: 'boolean' },
          context: workspaceContextObject,
          organizations: { type: 'array', items: organizationListItemObject },
          locations: { type: 'array', items: locationListItemObject },
        },
        required: ['success', 'context', 'organizations', 'locations'],
      },
    })),
]
