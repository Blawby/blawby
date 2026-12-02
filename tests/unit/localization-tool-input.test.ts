import assert from 'node:assert/strict'
import test from 'node:test'
import { fromJsonSchema, type JsonSchemaType } from '@modelcontextprotocol/server'
import { LOCALES_TOOLS } from '../../server/utils/mcp-tools/locales.ts'

const input = (name: string) => {
  const tool = LOCALES_TOOLS.find(tool => tool.name === name)
  assert(tool)
  return fromJsonSchema<Record<string, unknown>>(tool.inputSchema as JsonSchemaType)['~standard']
}

test('document translation input retains its target, blocks and concurrency timestamp', async () => {
  const args = {
    organization_id: 'site', resource_type: 'content_document', resource_id: 'about', locale: 'de',
    values: { title: 'Über uns', summary: 'Unser Unternehmen' },
    content_blocks: [{ id: 'heading', source_block_id: 'source-heading', type: 'heading', data: { text: 'Über uns' } }],
    updated_at: '2026-12-02T00:00:00.000Z',
  }
  const result = await input('put_resource_localization').validate(args)
  assert.equal(result.issues, undefined)
  assert.deepEqual(result.value, args)
})

test('resource translation inputs reject fields and document options belonging to another resource', async () => {
  const put = input('put_resource_localization')
  const category = { organization_id: 'site', resource_type: 'article_category', resource_id: 'guides', locale: 'de', values: { name: 'Anleitungen', description: 'Schritt für Schritt' } }
  const result = await put.validate(category)
  assert.equal(result.issues, undefined)
  assert.deepEqual(result.value, category)
  assert((await put.validate({ ...category, values: { brand_description: 'Nicht für Kategorien' } })).issues?.length)
  assert((await put.validate({ ...category, content_blocks: [] })).issues?.length)
  assert((await put.validate({ ...category, updated_at: null })).issues?.length)

  const replace = input('replace_resource_localizations')
  const batch = { organization_id: 'site', resource_type: 'article_category', locale: 'de', items: [{ resource_id: 'guides', values: category.values }] }
  const saved = await replace.validate(batch)
  assert.equal(saved.issues, undefined)
  assert.deepEqual(saved.value, batch)
  assert((await replace.validate({ ...batch, items: [{ resource_id: 'guides', values: { brand_description: 'Nicht für Kategorien' } }] })).issues?.length)
})
