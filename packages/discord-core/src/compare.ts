import { SetupError } from './errors.ts'
import { ChannelType, OverwriteType, PermissionFlagsBits as P } from 'discord-api-types/v10'
import { liveBlocker } from './compatibility.ts'
import type { Category, Channel, Config } from './schema.ts'

type Rule = { id: string, type: number, allow: string, deny: string }
type Role = { id: string, resourceId?: string, name: string, managed: boolean }
export type ChannelSettings = Omit<Channel, 'name' | 'type' | 'id'>
type ObservedChannel = {
  resourceId?: string, settings?: ChannelSettings,
  id: string, name: string, type: number, parent_id?: string | null, permission_overwrites?: Rule[]
}
export type Snapshot = { guild: string, bot: string, roles: Role[], channels: ObservedChannel[] }

const posting = P.SendMessages | P.SendMessagesInThreads | P.CreatePublicThreads | P.CreatePrivateThreads

export function rules(category: Category, guild: string, bot: string, roles: Map<string, string>): Rule[] {
  if (category.access === 'standard') return []
  const hidden = category.access === 'private'
  const result: Rule[] = [
    { type: OverwriteType.Role, id: guild, allow: '0', deny: String(hidden ? P.ViewChannel : posting) },
  ]
  if (hidden) {
    result.push({ type: OverwriteType.Member, id: bot, allow: String(P.ViewChannel), deny: '0' })
  }
  for (const role of category.roles) {
    const id = roles.get(role)
    if (!id) throw new SetupError('Missing role ' + role)
    result.push({ type: OverwriteType.Role, id, allow: String(hidden ? P.ViewChannel : P.SendMessages), deny: '0' })
  }
  return result
}

export function signature(rules: Rule[]) {
  return rules.map(r => [r.id, r.type, r.allow, r.deny].join('/')).sort().join(',')
}

export function sameSettings(a: ChannelSettings = {}, b: ChannelSettings) {
  return a.topic === b.topic && a.userLimit === b.userLimit
    && a.slowmode === b.slowmode && a.nsfw === b.nsfw
}

export const types = {
  text: ChannelType.GuildText,
  voice: ChannelType.GuildVoice,
  forum: ChannelType.GuildForum,
  announcement: ChannelType.GuildAnnouncement,
  stage: ChannelType.GuildStageVoice,
}

// A resource ID is unique across the full document. Scope only the name fallback.
function matcher(state?: Snapshot) {
  const keys = new Set<string>()
  const claimed = new Set<string>()
  if (state) {
    for (const item of [...state.roles, ...state.channels]) {
      if (!item.resourceId) continue
      if (keys.has(item.resourceId)) throw new SetupError('Duplicate snapshot resource ID: ' + item.resourceId)
      keys.add(item.resourceId)
    }
  }
  return function findOne<T extends Role | ObservedChannel>(items: T[], key: string, name: string): T | undefined {
    const matches = keys.has(key)
      ? items.filter(item => item.resourceId === key)
      : items.filter(item => !item.resourceId && item.name.toLowerCase() === name.toLowerCase())
    const match = matches[0]
    if (keys.has(key) && match?.name !== name) {
      throw new SetupError('Resource identity conflict or rename for ' + key)
    }
    if (!match) return
    if (matches.length > 1 || match.name !== name || claimed.has(match.id)) {
      throw new SetupError('Name conflict for ' + name)
    }
    claimed.add(match.id)
    return match
  }
}

function accessLabel(category: Category, roleNames: Map<string, string>) {
  const names = category.roles.map(id => roleNames.get(id)).join(', ') || 'no custom roles'
  switch (category.access) {
    case 'standard': return 'Default server permissions'
    case 'private': return 'Visible to ' + names
    case 'announcements': return 'Posting restricted to ' + names
  }
}

export function compare(config: Config, state?: Snapshot) {
  const lines = [state ? 'Discord server ' + state.guild : 'Offline preview · Empty server']
  if (!state) {
    lines.push('Design: ' + config.server.name)
    if (config.server.description) lines.push('Description: ' + JSON.stringify(config.server.description))
    const blocker = liveBlocker(config)
    if (blocker) lines.push('Live setup blocked: ' + blocker)
  }
  const findOne = matcher(state)
  const roleIds = new Map<string, string>()
  const roleNames = new Map(config.roles.map(role => [role.id, role.name]))
  const missingRoles: Config['roles'] = []
  const missingChannels: {
    category: Category, id: string, name: string, type: ChannelType, settings?: ChannelSettings
  }[] = []
  const parents = new Map<string, string>()
  const mark = (item?: { id: string }) => item ? '= [' + item.id + '] ' : '+ '

  lines.push('', 'Roles')
  for (const desired of config.roles) {
    const role = findOne(state?.roles ?? [], desired.id, desired.name)
    if (role?.managed) throw new SetupError('An integration manages the role ' + desired.name)
    if (role) roleIds.set(desired.id, role.id)
    else missingRoles.push(desired)
    lines.push(mark(role) + desired.name)
  }

  const channels = state?.channels ?? []
  const categories = channels.filter(c => c.type === ChannelType.GuildCategory)
  for (const category of config.categories) {
    const parent = findOne(categories, category.id, category.name)
    function checkAccess(channel: ObservedChannel) {
      if (!state) return
      const expected = rules(category, state.guild, state.bot, roleIds)
      if (signature(channel.permission_overwrites ?? []) !== signature(expected)) {
        throw new SetupError('Unexpected channel permissions for ' + channel.name + '. Review the permissions before continuing.')
      }
    }
    if (parent) {
      checkAccess(parent)
      parents.set(category.id, parent.id)
    } else {
      missingChannels.push({ category, id: category.id, name: category.name, type: ChannelType.GuildCategory })
    }
    lines.push('', mark(parent) + category.name + ' · ' + accessLabel(category, roleNames))
    const children = parent ? channels.filter(c => c.parent_id === parent.id) : []
    for (const { id, name, type: kind, ...settings } of category.channels) {
      const type = types[kind]
      if (channels.some(c => c.resourceId === id && (!parent || c.parent_id !== parent.id))) {
        throw new SetupError('Channel moved between categories: ' + id)
      }
      const current = findOne(children, id, name)
      if (current) {
        if (current.type !== type) throw new SetupError('Unexpected channel type for ' + name)
        checkAccess(current)
        if (current.resourceId && !sameSettings(current.settings, settings)) {
          throw new SetupError('Unexpected channel settings for ' + id)
        }
      } else {
        missingChannels.push({ category, id, name, type, settings })
      }
      const prefix = kind === 'text' ? '#' : kind === 'voice' ? '🔊 ' : '[' + kind + '] '
      const details = Object.keys(settings).length ? ' · ' + JSON.stringify(settings) : ''
      lines.push('  ' + mark(current) + prefix + name + details)
    }
  }
  const count = missingRoles.length + missingChannels.length
  lines.push('', '+ new · = existing · Items to create: ' + count)
  const preview = lines.join('\n')
  return { preview, count, roleIds, parents, missingRoles, missingChannels }
}
