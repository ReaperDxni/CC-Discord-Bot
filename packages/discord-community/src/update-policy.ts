import { z } from 'zod'
import { createSelfRolePolicy, SetupError, type Category, type Channel, type SelfRoleContext } from '@reaperdxni/discord-core'
import { inspectSecurity } from '@reaperdxni/discord-core/security'
import { previewBroadcast } from './messages.ts'

export const updateKinds = ['Announcement', 'Patch notes', 'Development update', 'Maintenance notice'] as const
export type UpdateKind = typeof updateKinds[number]

const key = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)

function text(max: number, multiline = false) {
  return z.string().max(max).refine(value =>
    !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(multiline ? value.replaceAll('\n', '') : value),
  multiline ? 'Use printable text.' : 'Use a single line of printable text.')
    .trim().refine(value => {
      const plain = value.normalize('NFKC').replace(/\p{Cf}/gu, '').trim()
      return plain.length > 0 && !/<\s*[@#]|@(?:everyone|here)/iu.test(plain)
    }, 'Enter visible text without mentions. Select a notification role separately.')
}

export const updateSection = z.strictObject({ heading: text(256), body: text(1024, true) })
export const updateInput = z.strictObject({
  kind: z.enum(updateKinds),
  title: text(256),
  body: text(4096, true),
  version: text(64).optional(),
  sections: z.array(updateSection).max(25).default([]),
  channelId: key,
  roleId: key.optional(),
}).refine(input => {
  const size = input.kind.length + input.title.length + input.body.length + (input.version?.length ?? 0)
  return input.sections.reduce((total, section) => total + section.heading.length + section.body.length, size) <= 6000
}, 'Use at most 6,000 combined embed characters.')

export type UpdateInput = z.input<typeof updateInput>
export type UpdateSection = z.infer<typeof updateSection>
export type UpdateContext = Pick<SelfRoleContext, 'layout' | 'permissions' | 'threads'>
  & Partial<Pick<SelfRoleContext, 'config' | 'administration' | 'verificationRoleId'>>

function publicChannel(category: Category, channel: Channel) {
  return category.access !== 'private' && !channel.nsfw && ['text', 'announcement'].includes(channel.type)
}

// A staff account or the bot can see a restricted channel. Check the baseline
// separately so an exception cannot make that channel appear public.
function audience(context: UpdateContext) {
  const { newcomer, bot } = inspectSecurity(context.layout, context.permissions, context.threads)
  const readable = new Set(newcomer.channels.filter(({ permissions }) =>
    permissions.ViewChannel?.allowed && permissions.ReadMessageHistory?.allowed).map(channel => channel.channelId))
  return { readable, bot }
}

// Keep readable channels with blocked posting selectable for review of the denial.
export function updateDestinations(context: UpdateContext) {
  return destinations(context, audience(context).readable)
}

function destinations(context: UpdateContext, readable: Set<string>) {
  return context.layout.categories.flatMap(category => category.channels
    .filter(channel => publicChannel(category, channel) && readable.has(channel.id))
    .map(({ id, name }) => ({ id, name })))
}

export function updateReadiness(context: UpdateContext) {
  const { readable, bot } = audience(context)
  const targets = new Set(destinations(context, readable).map(channel => channel.id))
  if (!targets.size) return 'No public destination. Check ViewChannel and ReadMessageHistory for new members.'
  const ready = bot.channels.filter(channel => targets.has(channel.channelId) &&
    channel.permissions.SendMessages?.allowed && channel.permissions.EmbedLinks?.allowed)
  return ready.length + ' of ' + targets.size + ' public destinations ready' +
    (ready.length < targets.size ? ' · Check bot SendMessages and EmbedLinks in the preview.' : '.')
}

function broadcast(context: UpdateContext, input: z.output<typeof updateInput>) {
  const { layout } = context
  const { kind, title, body, version, sections, channelId } = input
  const matches = layout.categories.flatMap(category =>
    category.channels.filter(channel => channel.id === channelId).map(channel => ({ category, channel })))
  if (matches.length !== 1) throw new SetupError('Missing or ambiguous update channel. Check the configured channel ID.')
  const { category, channel } = matches[0]
  if (!publicChannel(category, channel)) {
    throw new SetupError('Select a public, unrestricted text or announcement channel.')
  }

  const { readable, bot } = audience(context)
  if (!readable.has(channelId)) {
    throw new SetupError('Choose a public channel with ViewChannel and ReadMessageHistory for new members.')
  }

  // Only the generated template contains instructions. All staff text is inserted once as literal values.
  const values: Record<string, string> = { kind, title, body }
  if (version) values.version = version
  const fields = sections.map((section, index) => {
    values['heading' + index] = section.heading
    values['body' + index] = section.body
    return { name: '{value:heading' + index + '}', value: '{value:body' + index + '}' }
  })
  return previewBroadcast(layout, bot, {
    id: 'update', label: kind, templateId: 'update', channelId, values,
  }, {
    id: 'update', embeds: [{
      author: '{value:kind}', title: '{value:title}', description: '{value:body}',
      fields, footer: version ? '{value:version}' : undefined,
    }],
  })
}

// The caller authorizes the staff action. Re-evaluate the current layout,
// bot grants and notification allowlist at publication, even after a successful review.
export function previewUpdate(context: UpdateContext, input: UpdateInput) {
  const parsed = updateInput.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const reason = issue.code === 'custom' ? issue.message : 'Check fields, IDs and text limits.'
    throw new SetupError('Invalid update at ' + (issue.path.join('.') || 'root') + '. ' + reason)
  }
  const { plan, payload, characters } = broadcast(context, parsed.data)
  const { roleId } = parsed.data
  const checks = [...plan.checks]
  if (roleId) {
    const { config, administration, verificationRoleId } = context
    const decision = config && administration && verificationRoleId
      ? createSelfRolePolicy({ ...context, config, administration, verificationRoleId }).inspect(roleId)
      : { allowed: false, reason: 'Check the notification panels, staff roles and verification role.' }
    checks.push({ name: 'Notification role', permission: 'NotificationRole', ...decision })
  }
  const blocked = checks.filter(check => !check.allowed)
  const delivery = {
    channelId: plan.channelId, checks, canPost: blocked.length === 0,
    reason: blocked.length ? blocked.map(check => check.permission + ' · ' + check.reason).join(' / ')
      : 'Ready for simulated publication.',
  }
  // Role references are metadata only. Never enable mention parsing or put a role token in the payload.
  return { payload, characters, channelName: plan.channelName, roleId, delivery }
}

export type UpdatePreview = ReturnType<typeof previewUpdate>
export type UpdateDelivery = UpdatePreview['delivery']

export function assessUpdateDelivery(context: UpdateContext, input: UpdateInput): UpdateDelivery {
  return previewUpdate(context, input).delivery
}
