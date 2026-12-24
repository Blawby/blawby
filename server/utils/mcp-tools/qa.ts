import { HTTPError } from 'nitro'
import { findAuthUsersByIds } from '~/server/utils/auth'
import type { McpToolDefinition } from './shared'
import { pageInfoObject, paginationInputSchema, qaItemObject, organizationTool } from './shared'
import type { McpExecutorContext } from './execution'
import { queryAll } from '~/server/db'
import { listQa, createQa, updateQa, deleteQa, reorderQa, normalizePagePath } from '~/server/utils/location-qa'
import { paginateMcpCollection } from '~/server/utils/mcp-pagination'
import { NOT_HANDLED, requiredString, assertDomainSuccess, placedAt } from './execution'

const qaScope = {
  location_id: { type: ['string', 'null'], description: 'Not with page_path; null for site or page Q&A.' },
  page_path: { type: ['string', 'null'], description: 'Such as /about; null for site or location Q&A.' },
  allOf: [{ not: { required: ['location_id', 'page_path'], properties: { location_id: { type: 'string' }, page_path: { type: 'string' } } } }],
} as const
const qaFields = {
  question: { type: 'string', description: 'Up to 500 characters.' },
  answer: { type: ['string', 'null'] }, question_author: { type: ['string', 'null'] },
  is_owner_answer: { type: 'boolean' }, sort_order: { type: 'integer' }, status: { type: 'string', enum: ['published', 'hidden'] },
} as const

export const QA_TOOLS: McpToolDefinition[] = [
  organizationTool({ name: 'create_qa', description: 'Create a question and answer for the site, one page or one location. Every call creates another; don’t retry an unclear response.', domain: 'qa', minimumRole: 'admin', inputSchema: { ...qaScope, ...qaFields }, required: ['question'], outputSchema: { type: 'object', properties: { id: { type: 'string' }, created: { type: 'boolean' } }, required: ['id', 'created'] } }),
  organizationTool({ name: 'update_qa', description: 'Edit an authored question and answer. Google ones can’t be edited here.', domain: 'qa', minimumRole: 'admin', inputSchema: { ...qaScope, ...qaFields, sort_order: { type: 'integer', minimum: 0, description: 'Its place among the authored questions here, 0 first; the others move along.' }, qa_id: { type: 'string' }, anyOf: Object.keys(qaFields).map(field => ({ required: [field] })) }, required: ['qa_id'], outputSchema: { type: 'object', properties: { qa_id: { type: 'string' }, updated: { type: 'boolean' } }, required: ['qa_id', 'updated'] } }),
  organizationTool({ name: 'delete_qa', description: 'Delete an authored question and answer. Imported Google ones can’t be deleted here.', domain: 'qa', minimumRole: 'admin', inputSchema: { ...qaScope, qa_id: { type: 'string' } }, required: ['qa_id'], outputSchema: { type: 'object', properties: { qa_id: { type: 'string' }, deleted: { type: 'boolean' } }, required: ['qa_id', 'deleted'] } }),
  organizationTool({
    name: 'list_qa',
    description: 'List questions and answers: the site’s, one location’s (location_id) or one page’s (page_path).',
    domain: 'qa',
    minimumRole: 'admin',
    inputSchema: { ...qaScope, ...paginationInputSchema },
    outputSchema: {
      type: 'object',
      properties: { items: { type: 'array', items: qaItemObject }, page_info: pageInfoObject },
      required: ['items', 'page_info'],
    },
  }),
]

export async function handleQaTools(ctx: McpExecutorContext): Promise<unknown> {
  const { toolName, args, organization } = ctx
  const scope = {
    organizationId: organization.organizationId,
    locationId: (args.location_id ?? null) as string | null,
    pagePath: (args.page_path ?? null) as string | null,
  }
  const authoredWrite = toolName === 'create_qa' || toolName === 'update_qa'
  const actor = authoredWrite ? (await findAuthUsersByIds(organization.env, [organization.userId])).get(organization.userId) ?? null : null
  if (authoredWrite && !actor) throw new HTTPError({ statusCode: 401, statusMessage: 'The authenticated Q&A author was not found' })
  switch (toolName) {
    case 'create_qa': {
      const result = await createQa(organization.db, scope, { ...args, question: args.question }, actor)
      assertDomainSuccess(result)
      return result.data
    }
    case 'update_qa': {
      const qaId = requiredString(args, 'qa_id')
      const { sort_order: place, ...fields } = args
      const edits = Object.keys(qaFields).some(field => field !== 'sort_order' && fields[field] !== undefined)
      const saved = edits ? await updateQa(organization.db, scope, qaId, fields, actor) : { qa_id: qaId, updated: false }
      if (place === undefined) return saved
      // Placed among the authored questions of its scope; the others move along.
      const siblings = (await listQa(organization.db, scope.organizationId, scope.locationId, false, scope.pagePath)).filter(item => item.source === 'manual').map(item => item.id)
      const placed = await reorderQa(organization.db, scope, placedAt(siblings, qaId, place).map((id, index) => ({ id, sort_order: index })), actor)
      return { qa_id: qaId, updated: saved.updated || placed.updated > 0 }
    }
    case 'delete_qa': {
      const result = await deleteQa(organization.db, scope, requiredString(args, 'qa_id'))
      assertDomainSuccess(result)
      return result.data
    }
    case 'list_qa': {
      const { organizationId, locationId, pagePath } = scope
      const items = await listQa(organization.db, organizationId, locationId, false, pagePath)
      if (pagePath) {
        // A page's own FAQ blocks are answered with its Q&A records.
        const faqBlocks = await queryAll<{ id: string; data_json: string; created_at: string; updated_at: string }>(organization.db, `
          SELECT cb.id, cb.data_json, cd.created_at, cd.updated_at
          FROM content_blocks cb
          JOIN content_documents cd ON cd.id = cb.document_id
          WHERE cd.organization_id = ? AND cd.kind = 'page' AND cd.row_role = 'root' AND cd.path = ? AND cb.type = 'faq'
        `, [organizationId, normalizePagePath(pagePath)])
        for (const block of faqBlocks) {
          const data = JSON.parse(block.data_json) as { items?: Array<{ id?: string; title?: string; question?: string; description?: string; answer?: string }> }
          for (const [index, item] of (data.items ?? []).entries()) {
            const question = item.title ?? item.question
            const id = item.id || `${block.id}-q${index}`
            if (!question || items.some(existing => existing.id === id || existing.question === question)) continue
            items.push({
              id, organization_id: organizationId, location_id: null, page_path: pagePath, question,
              question_author: null, question_date: null, answer: item.description ?? item.answer ?? null, answer_author: null, answer_date: null,
              is_owner_answer: 1, upvote_count: 0, source: 'manual', status: 'published', sort_order: items.length,
              created_at: block.created_at, updated_at: block.updated_at,
            })
          }
        }
      }
      return paginateMcpCollection(items, args, { resource: `qa:${organizationId}:${locationId ?? ''}:${pagePath ?? ''}` })
    }
    default:
      return NOT_HANDLED
  }
}
