import { defineHandler } from 'nitro'
import { writeMessageTemplateForm } from '~/server/utils/message-template-form'

export default defineHandler(event => writeMessageTemplateForm(event, null))
