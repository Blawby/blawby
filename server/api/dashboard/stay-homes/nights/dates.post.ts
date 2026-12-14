import { defineHandler } from 'nitro'
import { selectStayNightDates } from '~/server/utils/stay-nights-screen'

export default defineHandler(selectStayNightDates)
