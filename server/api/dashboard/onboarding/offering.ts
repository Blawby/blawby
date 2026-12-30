import { defineHandler } from 'nitro'
import { runOfferingSetup } from '~/server/utils/offering-setup-flow'

export default defineHandler(async event => (await runOfferingSetup(event)).response)
