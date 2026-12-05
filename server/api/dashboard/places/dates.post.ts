import { defineHandler } from 'nitro'
import { writePlaceDates } from '~/server/utils/place-dates-screen'

export default defineHandler(writePlaceDates)
