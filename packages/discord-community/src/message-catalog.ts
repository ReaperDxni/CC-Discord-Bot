import { z } from 'zod'
import { readJson, SetupError } from '@reaperdxni/discord-core'

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const text = z.string().max(8192).refine(value =>
  value.trim() !== '' && !/[\p{Cs}\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value.replaceAll('\n', '')))
const field = z.strictObject({ name: text, value: text, inline: z.boolean().optional() })
const embed = z.strictObject({
  color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
  author: text.optional(), title: text.optional(), description: text.optional(),
  fields: z.array(field).max(25).optional(), footer: text.optional(),
}).refine(e => e.title || e.description || e.author || e.footer || e.fields?.length)
const base = { id, label: text, style: z.enum(['primary', 'secondary', 'success']) }
const button = z.discriminatedUnion('action', [
  z.strictObject({ ...base, action: z.literal('verify') }),
  z.strictObject({ ...base, action: z.literal('respond'), response: text }),
  z.strictObject({ ...base, action: z.literal('open'), messageId: id }),
])
const template = z.strictObject({
  id, content: text.optional(), embeds: z.array(embed).max(10).optional(),
  buttons: z.array(button).max(5).optional(),
}).refine(t => t.content || t.embeds?.length)
const message = z.strictObject({
  id, label: text.refine(s => s.length <= 80 && !s.includes('\n')), templateId: id, channelId: id,
  threadId: id.optional(), values: z.record(id, text).optional(),
})
const catalog = z.strictObject({
  version: z.literal(1), templates: z.array(template).min(1).max(100),
  messages: z.array(message).min(1).max(100),
})
export type Catalog = z.infer<typeof catalog>
export type Message = Catalog['messages'][number]
export type Template = Catalog['templates'][number]

function unique(items: { id: string }[], label: string) {
  const ids = new Set(items.map(item => item.id))
  if (ids.size !== items.length) throw new SetupError('Duplicate ' + label + ' ID.')
  return ids
}

export function validateCatalog(input: unknown): Catalog {
  const parsed = catalog.safeParse(input)
  if (!parsed.success) {
    const path = parsed.error.issues[0].path.filter(part => typeof part === 'number' || /^[a-zA-Z]+$/.test(String(part)))
    throw new SetupError('Invalid message catalog at ' + (path.join('.') || 'root') + '. Check fields and limits.')
  }
  const data = parsed.data
  const templates = unique(data.templates, 'template')
  const messages = unique(data.messages, 'message')
  for (const item of data.messages) {
    if (!templates.has(item.templateId)) throw new SetupError('Unknown template for ' + item.id + '.')
  }
  for (const item of data.templates) {
    unique(item.buttons ?? [], 'button')
    for (const control of item.buttons ?? []) {
      if (control.action === 'open' && !messages.has(control.messageId)) throw new SetupError('Unknown button destination.')
    }
  }
  return data
}

export function parseMessages(source: string) {
  return validateCatalog(readJson(source, 262144, 'Message catalog exceeds 256 KiB.'))
}
