import { defineHandler } from 'nitro'
import { redirect } from 'nitro/h3'
import { buildPostLoginUrl } from '~/shared/auth/return-target'

/** The dashboard's own address has no screen: the authenticated entry router opens the reader's start. */
export default defineHandler(() => redirect(buildPostLoginUrl(), 302))
