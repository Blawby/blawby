import { defineHandler } from 'nitro'
import { writeSession } from '~/server/utils/session-form-screen'

export default defineHandler(writeSession)
