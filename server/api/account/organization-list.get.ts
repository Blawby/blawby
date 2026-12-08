import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readAccountPane } from '~/server/utils/dashboard-context'
import { organizationListPane } from '~/server/utils/organization-list-screen'

/** The signed-in account's organizations and what each still needs set up, as one layout document. */
export default defineHandler(async event => jsonResponse(await readAccountPane(event, organizationListPane(event)), { headers: { 'cache-control': 'private, no-store' } }))
