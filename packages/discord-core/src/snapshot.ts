import { ChannelType, OverwriteType } from 'discord-api-types/v10'
import { z } from 'zod'
import { types, type Snapshot } from './compare.ts'
import { SetupError } from './errors.ts'
import { channel, id, readJson, resource } from './schema.ts'

export const snapshotByteLimit = 32_000_000
const identity = { ...resource, resourceId: id.optional() }
export const permissionMask = z.string().regex(/^(0|[1-9][0-9]{0,19})$/)
  .refine(value => value.length < 20 || value <= '18446744073709551615')
const rule = z.strictObject({
  id, type: z.union([z.literal(OverwriteType.Role), z.literal(OverwriteType.Member)]),
  allow: permissionMask, deny: permissionMask,
})
const settings = z.strictObject({
  topic: channel.shape.topic, userLimit: channel.shape.userLimit,
  slowmode: channel.shape.slowmode, nsfw: channel.shape.nsfw,
})
const stateSchema = z.strictObject({
  guild: z.literal('offline-guild'),
  bot: z.literal('offline-bot'),
  roles: z.array(z.strictObject({ ...identity, managed: z.boolean() })).max(249),
  channels: z.array(z.strictObject({
    ...identity,
    type: z.int(),
    parent_id: id.nullish(),
    permission_overwrites: z.array(rule).max(251).optional(),
    settings: settings.optional(),
  })).max(500),
}).superRefine((state, ctx) => {
  const ids = new Set<string>([state.guild, state.bot])
  const bindings = new Set<string>()
  const parents = new Set(state.channels.filter(c => c.type === ChannelType.GuildCategory).map(c => c.id))
  const roles = new Set<string>([state.guild, ...state.roles.map(r => r.id)])
  function problem(message: string) {
    ctx.addIssue({ code: 'custom', message })
  }
  for (const item of [...state.roles, ...state.channels]) {
    if (ids.has(item.id)) problem('Duplicate or reserved synthetic ID.')
    ids.add(item.id)
    if (!item.resourceId) continue
    if (bindings.has(item.resourceId)) problem('Duplicate resource ID.')
    bindings.add(item.resourceId)
  }
  const childCounts = new Map<string, number>()
  for (const item of state.channels) {
    if (item.type === ChannelType.GuildCategory) {
      if (item.parent_id || item.settings) problem('Categories cannot have parents or channel settings.')
    } else {
      const type = Object.entries(types).find(([, value]) => value === item.type)?.[0]
      if (!channel.safeParse({ id: item.id, name: item.name, type, ...item.settings }).success) {
        problem('Unsupported channel type or incompatible settings.')
      }
      if (item.parent_id) {
        if (!parents.has(item.parent_id)) problem('Unknown parent category.')
        const count = (childCounts.get(item.parent_id) ?? 0) + 1
        if (count > 50) problem('Too many channels under one category.')
        childCounts.set(item.parent_id, count)
      }
    }
    const seen = new Set<string>()
    for (const entry of item.permission_overwrites ?? []) {
      if (entry.type === OverwriteType.Role && !roles.has(entry.id)) problem('Unknown overwrite role.')
      const key = entry.type + '/' + entry.id
      if (seen.has(key)) problem('Duplicate permission overwrite.')
      seen.add(key)
    }
  }
})

export function validateSnapshot(input: unknown): Snapshot {
  const result = stateSchema.safeParse(input)
  if (result.success) return result.data
  const issue = result.error.issues[0]
  const reason = issue.code === 'custom' ? issue.message : 'Check field names, types and limits.'
  throw new SetupError('Invalid offline snapshot at ' + (issue.path.join('.') || 'root') + '. ' + reason)
}

export function parseSnapshot(source: string): Snapshot {
  const input = readJson(source, snapshotByteLimit, 'Snapshot exceeds 32 MB.')
  const envelope = z.strictObject({ version: z.literal(1), kind: z.literal('offline-snapshot'), state: z.unknown() })
  const result = envelope.safeParse(input)
  if (!result.success) throw new SetupError('Expected a version 1 offline snapshot.')
  return validateSnapshot(result.data.state)
}

export function serializeSnapshot(state: Snapshot): string {
  const text = JSON.stringify({ version: 1, kind: 'offline-snapshot', state: validateSnapshot(state) }, null, 2) + '\n'
  if (new TextEncoder().encode(text).length > snapshotByteLimit) throw new SetupError('Snapshot exceeds 32 MB.')
  return text
}
