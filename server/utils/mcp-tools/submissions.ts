import { HTTPError } from 'nitro'
import { renderStructuredResponse } from '~/server/utils/mcp-render'
import type { McpToolDefinition } from './shared'
import { organizationTool, PHONE_FORMAT } from './shared'
import type { McpExecutorContext } from './execution'
import { NOT_HANDLED, requiredString } from './execution'
import { formAnswerInputJsonSchema, formAnswerSnapshotsJsonSchema } from '~/shared/form-questions'
import { createInquiry } from '~/server/domain/inquiries'

export const SUBMISSIONS_TOOLS: McpToolDefinition[] = [
  organizationTool({ name: 'create_inquiry', domain: 'submissions', minimumRole: 'admin', description: 'Record a named person’s inquiry or quote request in the inbox, with answers to the site’s inquiry_questions (get_organization_settings). It books nothing; use create_product_booking for that. Legal practices also need the person’s consent.',
    inputSchema: {
      name: { type: 'string', minLength: 1, maxLength: 100 }, email: { type: 'string', minLength: 3, maxLength: 200 }, phone: { type: 'string', description: `Optional. ${PHONE_FORMAT}` },
      message: { type: 'string', maxLength: 2000, description: '10+ characters. Required when the organization has no inquiry questions.' },
      answers: formAnswerInputJsonSchema(), questions_revision: { type: 'string', description: 'inquiry_questions_revision; required with answers.' },
      location_id: { type: 'string', description: 'Optional location the inquiry is about.' },
      locale: { type: 'string', description: 'The language they wrote in; defaults to the website’s.' },
      consent: { type: 'boolean', description: 'Legal practices: they acknowledged the contact and privacy notice.' },
      source: { type: 'string', minLength: 1, maxLength: 100, description: 'Such as phone call or event.' },
      idempotency_key: { type: 'string', minLength: 1, maxLength: 200 },
    },
    required: ['name', 'email', 'source', 'idempotency_key'],
    outputSchema: { type: 'object', properties: { success: { const: true }, conversation_id: { type: 'string' }, replayed: { type: 'boolean' }, answers: formAnswerSnapshotsJsonSchema() }, required: ['success', 'conversation_id', 'replayed', 'answers'] },
  }),
]

export async function handleSubmissionsTools(ctx: McpExecutorContext): Promise<unknown> {
  const { toolName, args, organization } = ctx
  if (toolName !== 'create_inquiry') return NOT_HANDLED
  if (!ctx.event) throw new HTTPError({ statusCode: 500, message: 'Inquiry creation requires the request context' })
  const outcome = await createInquiry(ctx.event, { organizationId: organization.organizationId, body: args,
    operator: { userId: organization.userId, idempotencyKey: requiredString(args, 'idempotency_key'), source: requiredString(args, 'source') } })
  return renderStructuredResponse({ ...outcome.body, http_status: outcome.status }, undefined, undefined, outcome.status >= 400)
}
