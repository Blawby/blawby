import { defineHandler } from 'nitro'
import { writeSeasonalRule } from '~/server/utils/seasonal-rules-screen'

export default defineHandler(writeSeasonalRule)
