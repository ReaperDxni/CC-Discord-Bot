import { OverwriteType, PermissionFlagsBits as P } from 'discord-api-types/v10'
import { rules } from './compare.ts'
import { SetupError } from './errors.ts'
import {
  bindFixture, type ChannelFlag, type Permission, type PermissionFixture,
} from './permission-fixture.ts'
import { bindThreads, threadAccess, type ThreadScenario } from './thread-permissions.ts'
import { v1Schema, type Channel, type Config } from './schema.ts'

type Member = PermissionFixture['members'][number]
type Role = PermissionFixture['roles'][number]
export type Decision = { allowed: boolean, reason: string }
export type ChannelDecisions = Partial<Record<ChannelFlag, Decision>>
type ChannelResult = {
  channelId: string
  name: string
  type: Channel['type']
  permissions: ChannelDecisions
  threads: ReturnType<typeof threadAccess>[]
  unexpectedPrivateAccess: boolean
}

function mask(flags: Permission[]) {
  return flags.reduce((bits, flag) => bits | P[flag], 0n)
}

// Use the same category presets as the setup simulator. A fixture row replaces
// just one target on one child, modelling a channel out of sync with its category.
function channelRules(config: Config, fixture: PermissionFixture, scenarios: ThreadScenario[]) {
  const threads = bindThreads(config, fixture, scenarios)
  const ids = new Map(config.roles.map(role => [role.id, role.id]))
  return config.categories.flatMap(category => {
    const preset = rules(category, '@everyone', 'bot', ids).map(rule => ({
      ...rule, allow: BigInt(rule.allow), deny: BigInt(rule.deny),
    }))
    return category.channels.map(channel => {
      const entries = [...preset]
      for (const row of fixture.overwrites) {
        if (row.channelId !== channel.id) continue
        const id = row.roleId ?? row.memberId!
        const type = row.roleId ? OverwriteType.Role : OverwriteType.Member
        const index = entries.findIndex(entry => entry.type === type && entry.id === id)
        entries[index < 0 ? entries.length : index] = { id, type, allow: mask(row.allow), deny: mask(row.deny) }
      }
      return { channel, entries, category, threads: threads.get(channel.id) ?? [] }
    })
  })
}

function guildPermissions(member: Member, fixture: PermissionFixture) {
  const roles = fixture.roles.filter(role => member.roleIds.includes(role.id))
  const grants = [{ id: '@everyone', permissions: fixture.everyone }, ...roles]
  const sources = new Map<Permission, string[]>()
  for (const role of grants) {
    for (const flag of role.permissions) {
      if (!sources.has(flag)) sources.set(flag, [])
      sources.get(flag)!.push(role.id)
    }
  }
  const admins = sources.get('Administrator') ?? []
  const bypass = member.owner ? 'Server owner' : admins.length ? 'Administrator from ' + admins.join(', ') : undefined
  function base(flag: Permission): Decision {
    if (bypass) return { allowed: true, reason: bypass }
    const ids = sources.get(flag) ?? []
    return ids.length
      ? { allowed: true, reason: 'Granted by ' + ids.join(', ') }
      : { allowed: false, reason: 'No server grant for ' + flag }
  }
  return { member, bypass, base }
}

function decideChannel(actor: ReturnType<typeof guildPermissions>, target: ReturnType<typeof channelRules>[number]): ChannelResult {
  const { member, bypass, base } = actor
  const { channel, category, entries } = target
  const groups = [
    entries.filter(rule => rule.type === OverwriteType.Role && rule.id === '@everyone'),
    entries.filter(rule => rule.type === OverwriteType.Role && member.roleIds.includes(rule.id)),
    entries.filter(rule => rule.type === OverwriteType.Member && rule.id === member.id),
  ]

  function decide(flag: ChannelFlag): Decision {
    if (bypass) return base(flag)
    if (member.timedOut && flag !== 'ViewChannel' && flag !== 'ReadMessageHistory') {
      return { allowed: false, reason: 'Member timeout' }
    }
    let result = base(flag)
    // Aggregate each tier before applying it. Role position never breaks ties here.
    for (const group of groups) {
      for (const effect of ['deny', 'allow'] as const) {
        const matches = group.filter(rule => rule[effect] & P[flag])
        if (!matches.length) continue
        const sources = matches.map(rule => (rule.type === OverwriteType.Member ? 'member ' : 'role ') + rule.id)
        result = { allowed: effect === 'allow', reason: 'Channel ' + effect + ' from ' + sources.join(', ') }
      }
    }
    return result
  }

  const view = decide('ViewChannel')
  const permissions: ChannelDecisions = { ViewChannel: view }
  function check(flag: ChannelFlag, prerequisite: ChannelFlag = 'ViewChannel') {
    permissions[flag] = permissions[prerequisite]!.allowed
      ? decide(flag) : { allowed: false, reason: 'Requires ' + prerequisite }
  }
  check('ReadMessageHistory')
  const audio = channel.type === 'voice' || channel.type === 'stage'
  if (audio) {
    check('Connect')
    check(channel.type === 'voice' ? 'Speak' : 'RequestToSpeak', 'Connect')
  } else {
    check('SendMessages')
    check('SendMessagesInThreads')
    check('EmbedLinks')
    check('ManageThreads')
    // Forum post creation uses SendMessages. Announcement channels have no private threads.
    if (channel.type !== 'forum') check('CreatePublicThreads')
    if (channel.type === 'text') check('CreatePrivateThreads')
  }
  const unexpectedPrivateAccess = category.access === 'private' && view.allowed && member.id !== 'bot'
    && !member.roleIds.some(roleId => category.roles.includes(roleId))
  const threads = target.threads.map(thread => threadAccess(thread, member.id, permissions))
  return { channelId: channel.id, name: channel.name, type: channel.type, permissions, threads, unexpectedPrivateAccess }
}

function assignment(target: Role, belowBot: boolean, manage: Decision): Decision {
  if (target.managed) return { allowed: false, reason: 'Integration-managed role' }
  if (!belowBot) return { allowed: false, reason: 'Role must be below the bot' }
  if (!manage.allowed) return manage
  return { allowed: true, reason: 'Below the bot with ManageRoles' }
}

export function createPermissionModel(layout: Config, input: PermissionFixture, threads: ThreadScenario[]) {
  const parsed = v1Schema.safeParse(layout)
  if (!parsed.success) throw new SetupError('Invalid layout for permission simulation.')
  const fixture = bindFixture(parsed.data, input)
  const targets = channelRules(parsed.data, fixture, threads)
  const bot = guildPermissions({ id: 'bot', roleIds: ['@bot'] }, fixture)
  const manage = bot.base('ManageRoles')
  const position = fixture.roles.findIndex(role => role.id === '@bot')
  const assignments = fixture.roles.flatMap((role, i) => role.id === '@bot' ? [] : [{
    roleId: role.id, ...assignment(role, i > position, manage),
  }])
  function evaluate(member: Member) {
    const actor = guildPermissions(member, fixture)
    return {
      id: member.id, roleIds: member.roleIds, bypass: actor.bypass,
      guild: {
        Administrator: actor.base('Administrator'),
        ManageRoles: member.timedOut && !actor.bypass ? { allowed: false, reason: 'Member timeout' } : actor.base('ManageRoles'),
      },
      channels: targets.map(target => decideChannel(actor, target)),
    }
  }
  return { fixture, targets, bot, manage, assignments, evaluate }
}
