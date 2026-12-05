import { defineHandler } from 'nitro'
import { writeStayNights } from '~/server/utils/stay-nights-screen'

export default defineHandler(writeStayNights)
