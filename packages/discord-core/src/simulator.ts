import { ChannelType, OverwriteType, PermissionFlagsBits as P } from 'discord-api-types/v10'
import { compare, type Snapshot } from './compare.ts'
import type { Config } from './schema.ts'
import { createMissing } from './setup.ts'

export async function simulate(config: Config, initial?: Snapshot) {
  const state: Snapshot = initial ? structuredClone(initial) : {
    guild: 'offline-guild', bot: 'offline-bot', roles: [], channels: [],
  }
  const ids = new Set([state.guild, state.bot, ...state.roles.map(r => r.id), ...state.channels.map(c => c.id)])
  let next = 0
  function allocate() {
    while (ids.has('local-' + ++next)) continue
    return 'local-' + next
  }

  const before = compare(config, state)
  await createMissing(before, state, {
    async createRole({ name }, resourceId) {
      const id = allocate()
      state.roles.push({ id, resourceId, name, managed: false })
      return id
    },
    async createChannel(body, resourceId, settings) {
      const id = allocate()
      state.channels.push({ ...body, id, resourceId, ...(settings && { settings }) })
      return id
    },
  })
  const remaining = compare(config, state).count
  if (remaining) throw new Error('Simulation did not converge.')
  return { state, created: before.count, remaining }
}

// Model ordinary members with baseline view and send permissions, without member overrides.
export function accessFor(state: Snapshot, channel: Snapshot['channels'][number], roleIds: string[]) {
  let permissions = P.ViewChannel | P.SendMessages
  const rules = channel.permission_overwrites ?? []
  for (const group of [[state.guild], roleIds]) {
    const matches = rules.filter(rule => rule.type === OverwriteType.Role && group.includes(rule.id))
    for (const rule of matches) permissions &= ~BigInt(rule.deny)
    for (const rule of matches) permissions |= BigInt(rule.allow)
  }
  if (!(permissions & P.ViewChannel)) return 'Hidden'
  if (channel.type === ChannelType.GuildVoice || channel.type === ChannelType.GuildStageVoice) return 'Visible'
  return permissions & P.SendMessages ? 'Post' : 'Read'
}

export function matrix(state: Snapshot) {
  const roles = [[], ...state.roles.map(role => [role.id])]
  return state.channels.filter(c => c.type === ChannelType.GuildCategory).map(category => ({
    name: category.name,
    access: roles.map(ids => accessFor(state, category, ids)),
  }))
}

export async function simulationPreview(config: Config) {
  const { state, created, remaining } = await simulate(config)
  return [
    'Offline simulation · Empty server',
    'Created in memory: ' + created + ' · Items to create on second pass: ' + remaining,
    'Category access · Assumes baseline view and send permissions for ordinary members.',
    ['Category', '@everyone', ...config.roles.map(role => role.name)].join(' | '),
    ...matrix(state).map(row => [row.name, ...row.access].join(' | ')),
  ].join('\n')
}
