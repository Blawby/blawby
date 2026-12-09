import { createInquiry } from '~/server/domain/inquiries'
import { MAX_MESSAGE_DOCUMENTS } from '~/server/domain/guest-threads/attachments'
import { jsonResponse } from '~/server/utils/api-response'
import { defineHandler } from 'nitro'
import { readBody } from 'nitro/h3'

const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024

/**
 * The website's inquiry form: the same operation MCP's create_inquiry runs, for the tenant this host resolves to.
 * A job application with a résumé is multipart: the form's fields as JSON in `payload`, and its documents as `files`.
 */
export default defineHandler(async (event) => {
  const organizationId = event.context.organizationId as string | null | undefined
  if (!organizationId) return jsonResponse({ error: 'Unknown tenant' }, { status: 404 })
  const multipart = event.req.headers.get('content-type')?.startsWith('multipart/form-data') ?? false
  const declared = Number(event.req.headers.get('content-length') ?? Number.NaN)
  if (multipart && !(Number.isSafeInteger(declared) && declared <= MAX_MESSAGE_DOCUMENTS * MAX_DOCUMENT_BYTES + 64 * 1024)) {
    return jsonResponse({ error: 'Each file must be 10 MB or less.', code: 'FILE_TOO_LARGE', field: 'files' }, { status: 413 })
  }
  let body: ApiRecord
  let files: { bytes: Uint8Array<ArrayBuffer>; filename: string }[] = []
  try {
    if (multipart) {
      const form = await event.req.formData()
      const payload = form.get('payload')
      if (typeof payload !== 'string') return jsonResponse({ error: 'Invalid request body' }, { status: 400 })
      body = JSON.parse(payload) as ApiRecord
      const parts = form.getAll('files')
      if (parts.some(part => !(part instanceof File))) return jsonResponse({ error: 'Files must be uploaded as files.', code: 'FILE_INVALID', field: 'files' }, { status: 400 })
      files = await Promise.all((parts as File[]).map(async file => ({ bytes: new Uint8Array(await file.arrayBuffer()), filename: file.name || 'file' })))
    } else body = await readBody(event)
  } catch {
    return jsonResponse({ error: 'Invalid request body' }, { status: 400 })
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return jsonResponse({ error: 'Invalid request body' }, { status: 400 })
  const outcome = await createInquiry(event, { organizationId, body, files })
  return jsonResponse(outcome.body, { status: outcome.status })
})
