import { defineHandler } from 'nitro'
import { removeSeasonalRule } from '~/server/utils/seasonal-rules-screen'

export default defineHandler(removeSeasonalRule)
