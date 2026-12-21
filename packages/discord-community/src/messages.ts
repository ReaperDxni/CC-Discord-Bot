import { SetupError, type BotConfig, type Config } from '@reaperdxni/discord-core'
import {
  auditPermissions, compareRoleAccess, type PermissionFixture, type PermissionReport, type ThreadScenario,
} from '@reaperdxni/discord-core/permissions'
import { planVerification, previewWelcomeTemplate, type Community } from './onboarding.ts'
import { validateCatalog, type Catalog, type Message, type Template } from './message-catalog.ts'

export { parseMessages, type Catalog } from './message-catalog.ts'
export type MessageInputs = {
  layout: Config, community: Community, fixture: PermissionFixture, threads: ThreadScenario[], catalog: Catalog,
  modules?: BotConfig['modules'],
}

const token = /\{(member|server|welcome|(?:channel|value):[A-Za-z0-9_-]{1,64})\}/g
const styles = { primary: 1, secondary: 2, success: 3 }

export function safe(value: string) {
  if (/[\p{Cs}\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value.replaceAll('\n', ''))) {
    throw new SetupError('Invalid characters in rendered message.')
  }
  return value.replaceAll('@', '＠').replaceAll('<', '＜').replaceAll('>', '＞')
}

function render(layout: Config, community: Community | undefined, item: Message, template: Template, displayName: string,
  modules?: BotConfig['modules'], blockedByWelcome?: Set<string>) {
  const used = new Set<string>()
  const values = item.values ?? {}
  const review: { welcomeDisabled?: true } = {}
  function format(source: string, limit: number, label: string) {
    if (/[{}]/.test(source.replace(token, ''))) throw new SetupError('Unknown placeholder in ' + item.id + '.')
    const result = safe(source.replace(token, (_, key: string) => {
      if (key === 'member') {
        if (!community) throw new SetupError('Broadcasts cannot use member placeholders.')
        return displayName
      }
      if (key === 'server') return layout.server.name
      if (key === 'welcome') {
        if (!community || item.threadId || item.channelId !== community.welcome.channelId) {
          throw new SetupError('Welcome placeholder requires the configured welcome channel.')
        }
        // Check the remaining fields with the minimum possible substitution length.
        if (blockedByWelcome) {
          blockedByWelcome.add(item.id)
          return '…'
        }
        if (modules?.welcome === false) review.welcomeDisabled = true
        return previewWelcomeTemplate(layout, community, displayName).content
      }
      const [kind, id] = key.split(':')
      if (!id) throw new SetupError('Missing placeholder ID.')
      if (kind === 'value') {
        if (!Object.hasOwn(values, id)) throw new SetupError('Missing template value in ' + item.id + '.')
        used.add(id)
        return values[id]!
      }
      const parent = layout.categories.find(c => c.channels.some(ch => ch.id === id))
      const channel = parent?.channels.find(ch => ch.id === id)
      if (!channel || parent?.access === 'private' || channel.nsfw) {
        throw new SetupError('Unknown or restricted channel placeholder in ' + item.id + '.')
      }
      return '#' + channel.name
    }))
    if (!result.trim() || result.length > limit) {
      throw new SetupError(item.id + ' · ' + label + ' must contain 1–' + limit + ' characters after substitution.')
    }
    return result
  }

  let characters = 0
  function part(source: string, limit: number, label: string) {
    const result = format(source, limit, label)
    characters += result.length
    if (characters > 6000) throw new SetupError(item.id + ' exceeds 6,000 combined embed characters.')
    return result
  }
  const content = template.content && format(template.content, 2000, 'Content')
  const embeds = (template.embeds ?? []).map(e => ({
    color: e.color ? Number.parseInt(e.color.slice(1), 16) : undefined,
    author: e.author ? { name: part(e.author, 256, 'Author') } : undefined,
    title: e.title && part(e.title, 256, 'Title'),
    description: e.description && part(e.description, 4096, 'Description'),
    fields: e.fields?.map(f => ({
      name: part(f.name, 256, 'Field name'), value: part(f.value, 1024, 'Field value'), inline: f.inline,
    })),
    footer: e.footer ? { text: part(e.footer, 2048, 'Footer') } : undefined,
  }))
  const buttons = (template.buttons ?? []).filter(button => button.action !== 'verify' || community?.verification)
  const actions = buttons.map(control => {
    if (control.action === 'verify' && (item.threadId || community?.verification?.rulesChannelId !== item.channelId)) {
      throw new SetupError('Verification buttons require the configured rules channel.')
    }
    const label = format(control.label, 80, 'Button label')
    if (label.includes('\n')) throw new SetupError('Button labels must fit on one line.')
    const customId = item.id + ':' + control.id
    if (customId.length > 100) throw new SetupError('Button custom ID exceeds 100 characters.')
    return {
      ...control, label, customId,
      ...(control.action === 'verify' && modules?.verification === false && { disabled: true }),
      response: control.action === 'respond' ? format(control.response, 2000, 'Response') : undefined,
    }
  })
  if (Object.keys(values).some(key => !used.has(key))) throw new SetupError('Unused template value in ' + item.id + '.')
  const components = actions.map(action => ({
    type: 2, style: styles[action.style], label: action.label, custom_id: action.customId,
    ...(action.disabled && { disabled: true }),
  }))
  const payload = {
    content, embeds, allowed_mentions: { parse: [], replied_user: false },
    components: components.length ? [{ type: 1, components }] : [],
  }
  return { payload, characters, actions, ...review }
}

// Validate each parsed draft independently. Discard rendered content and untrusted errors.
export function invalidMessagePreviews(layout: Config, community: Community, fixture: PermissionFixture, catalog: Catalog,
  blockedByWelcome?: Set<string>) {
  const profiles = fixture.members.length ? fixture.members.map(member => member.id) : ['guest']
  const templates = new Map(catalog.templates.map(template => [template.id, template]))
  const invalid = new Set<string>()
  for (const draft of catalog.messages) {
    const template = templates.get(draft.templateId)!
    try {
      for (const profile of profiles) render(layout, community, draft, template, safe(profile), undefined, blockedByWelcome)
    } catch {
      invalid.add(draft.id)
    }
  }
  return invalid
}

type Profile = PermissionReport['members'][number]

function delivery(bot: Profile, item: Message, template: Template) {
  const { id, channelId, threadId } = item
  const channel = bot.channels.find(ch => ch.channelId === channelId)
  const thread = channel?.threads.find(t => t.id === threadId)
  if (!channel || !channel.permissions.SendMessages || (!threadId && channel.type === 'forum')) {
    return { id, channelId, threadId, error: 'Use a text channel, announcement channel or existing thread.' } as const
  }
  if (threadId && !thread) {
    return { id, channelId, threadId, error: 'Unknown thread or incorrect parent.' } as const
  }
  let channelName
  try {
    channelName = safe(channel.name)
  } catch {
    return { id, channelId, threadId, error: 'Invalid characters in destination channel name.' } as const
  }
  const checks = [
    thread
      ? { name: 'Reply in thread', permission: 'SendMessagesInThreads', ...thread.permissions.SendMessagesInThreads }
      : { name: 'Post in channel', permission: 'SendMessages', ...channel.permissions.SendMessages },
  ]
  if (template.embeds?.length) {
    checks.push({ name: 'Embed links', permission: 'EmbedLinks', ...channel.permissions.EmbedLinks! })
  }
  const canPost = checks.every(check => check.allowed)
  return { id, channelId, threadId, channelName, checks, canPost, wouldUnarchive: !!thread?.wouldUnarchive && canPost }
}

// Check destinations independently of member-specific rendering. A stale target
// must not suppress findings for the rest of the catalog or the server.
export function inspectMessageDelivery(input: Catalog, bot: Profile) {
  const catalog = validateCatalog(input)
  const templates = new Map(catalog.templates.map(t => [t.id, t]))
  return catalog.messages.map(item => delivery(bot, item, templates.get(item.templateId)!))
}

// A broadcast has one rendering for every reader and no onboarding interactions.
// Keep validation, embed limits, mention escaping and bot checks identical to the standalone preview.
export function previewBroadcast(layout: Config, bot: Profile, message: Message, template: Template) {
  const catalog = validateCatalog({ version: 1, templates: [template], messages: [message] })
  const [item] = catalog.messages
  const [card] = catalog.templates
  if (item.threadId || card.buttons?.length) {
    throw new SetupError('Use a direct broadcast without buttons.')
  }
  const plan = delivery(bot, item, card)
  if (plan.error !== undefined) throw new SetupError(plan.error)
  const { payload, characters } = render(layout, undefined, item, card, '')
  return { plan, payload, characters }
}

// All profile changes live inside this session. The delivery check is independent
// of the operator's ability to rehearse a button on an unpublished draft.
export function createMessageSession(input: MessageInputs) {
  const { layout, community, threads, modules } = input
  const catalog = validateCatalog(input.catalog)
  const fixture = structuredClone(input.fixture)
  let report = auditPermissions(layout, fixture, threads)
  if (!fixture.members.length) {
    fixture.members.push({ id: 'guest', roleIds: [] })
    report = auditPermissions(layout, fixture, threads)
  }
  const profiles = fixture.members.map(member => member.id)
  const templates = new Map(catalog.templates.map(t => [t.id, t]))
  const bot = report.members.find(m => m.id === 'bot')!
  const messages = catalog.messages.map(item => {
    const plan = delivery(bot, item, templates.get(item.templateId)!)
    if (plan.error !== undefined) throw new SetupError(item.id + ' · ' + plan.error)
    return { ...item, plan }
  })

  function preview(messageId: string, memberId: string, displayName = memberId) {
    const item = messages.find(message => message.id === messageId)
    const member = fixture.members.find(profile => profile.id === memberId)
    if (!item || !member) throw new SetupError('Unknown message or member profile.')
    if (!displayName.trim() || displayName.length > 80 || displayName.includes('\n')) {
      throw new SetupError('Use a sample name with 1–80 printable characters.')
    }
    const draft = render(layout, community, item, templates.get(item.templateId)!, safe(displayName), modules)
    const reader = report.members.find(m => m.id === memberId)!
    const channel = reader.channels.find(ch => ch.channelId === item.channelId)!
    const thread = channel.threads.find(t => t.id === item.threadId)
    const read = thread?.permissions.ReadMessageHistory ?? channel.permissions.ReadMessageHistory!
    return {
      ...item.plan, label: item.label, memberId, ...draft,
      visible: read.allowed, canInteract: read.allowed && !member.timedOut,
    }
  }

  function interact(messageId: string, memberId: string, customId: string, displayName = memberId) {
    const current = preview(messageId, memberId, displayName)
    const action = current.actions.find(button => button.customId === customId)
    if (!action || !current.canInteract) throw new SetupError('This interaction is unavailable for the sample member.')
    if (action.action === 'respond') return { status: 'response', text: action.response! } as const
    if (action.action === 'open') {
      if (!preview(action.messageId, memberId, displayName).visible) throw new SetupError('Destination is hidden for this member.')
      return { status: 'open', messageId: action.messageId } as const
    }
    const member = fixture.members.find(m => m.id === memberId)!
    const result = planVerification(layout, community, { accepted: true, bot: false, roleIds: member.roleIds }, modules)
    if (result.status === 'disabled') throw new SetupError('Verification disabled. No role assigned.')
    if (result.status === 'already-assigned') return { status: 'unchanged', text: 'This member already has the verification role.' } as const
    if (result.status !== 'assigned') throw new SetupError('Verification unavailable.')
    const impact = compareRoleAccess(layout, fixture, memberId, result.roleId, threads)
    const role = fixture.roles.find(role => role.id === result.roleId)!
    const baseline = compareRoleAccess(layout, fixture, null, result.roleId, threads)
    if (!impact.assignment.allowed || impact.changes.some(c => c.review) || baseline.changes.some(c => c.review)
      || role.permissions.some(p => ['Administrator', 'ManageRoles', 'ManageThreads'].includes(p))) {
      throw new SetupError('Verification blocked. Check role hierarchy and sensitive access.')
    }
    member.roleIds = result.roleIds
    report = auditPermissions(layout, fixture, threads)
    return { status: 'assigned', text: 'Rules accepted. Added ' + safe(result.roleName) + ' to this sample member.' } as const
  }
  return { profiles, messages: messages.map(({ id, label, plan }) => ({ id, label, channelName: plan.channelName })), preview, interact }
}
