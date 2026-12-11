import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { writeMessageTemplateForm } from '~/server/utils/message-template-form'

export default defineHandler(event => writeMessageTemplateForm(event, getRouterParam(event, 'template_id') ?? ''))
