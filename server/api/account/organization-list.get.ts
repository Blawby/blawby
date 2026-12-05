import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readOrganizationListScreen } from '~/server/utils/organization-list-screen'

/** The signed-in account's organizations and what each still needs set up, as one layout document. */
export default defineHandler(async event => jsonResponse(await readOrganizationListScreen(event), { headers: { 'cache-control': 'private, no-store' } }))
