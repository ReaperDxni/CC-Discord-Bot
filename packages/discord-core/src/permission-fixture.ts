import { z } from 'zod'
import { SetupError } from './errors.ts'
import { id, readJson, type Config } from './schema.ts'

const channelFlags = z.enum([
  'ViewChannel', 'ReadMessageHistory', 'SendMessages', 'SendMessagesInThreads', 'EmbedLinks',
  'Connect', 'Speak', 'RequestToSpeak',
  'CreatePublicThreads', 'CreatePrivateThreads', 'ManageThreads',
])
const flags = z.enum([...channelFlags.options, 'ManageRoles', 'Administrator'])
export type ChannelFlag = z.infer<typeof channelFlags>
export type Permission = z.infer<typeof flags>

function distinct<T extends z.ZodType>(item: T, max: number) {
  return z.array(item).max(max).refine(values => new Set(values).size === values.length)
}

const roleId = id.or(z.literal('@bot'))
const override = z.strictObject({
  channelId: id,
  roleId: roleId.or(z.literal('@everyone')).optional(),
  memberId: id.optional(),
  allow: distinct(channelFlags, channelFlags.options.length),
  deny: distinct(channelFlags, channelFlags.options.length),
}).refine(row => Boolean(row.roleId) !== Boolean(row.memberId)
  && !row.allow.some(flag => row.deny.includes(flag)))

const fixture = z.strictObject({
  version: z.literal(1),
  everyone: distinct(flags, flags.options.length),
  roles: z.array(z.strictObject({
    id: roleId, permissions: distinct(flags, flags.options.length), managed: z.boolean().optional(),
  })).max(250),
  members: z.array(z.strictObject({
    id, roleIds: distinct(id, 249), owner: z.boolean().optional(), timedOut: z.boolean().optional(),
  })).max(50),
  overwrites: z.array(override).max(500),
})

export type PermissionFixture = z.infer<typeof fixture>

function validate(input: unknown) {
  const result = fixture.safeParse(input)
  if (!result.success) {
    const path = result.error.issues[0].path.join('.') || 'root'
    throw new SetupError('Invalid permission fixture at ' + path + '. Check fields, limits and duplicate values.')
  }
  return result.data
}

export function parsePermissions(source: string): PermissionFixture {
  return validate(readJson(source, 131072, 'Permission fixture exceeds 128 KB.'))
}

export function bindFixture(config: Config, input: PermissionFixture) {
  const data = validate(input)
  const roles = new Set(config.roles.map(role => role.id))
  const expected = new Set([...roles, '@bot'])
  for (const role of data.roles) {
    if (!expected.delete(role.id)) throw new SetupError('Unknown or duplicate permission role ID.')
  }
  if (expected.size) throw new SetupError('Include every layout role and @bot in the permission hierarchy.')
  const members = new Set(['bot'])
  for (const member of data.members) {
    if (members.has(member.id)) throw new SetupError('Duplicate or reserved sample member ID.')
    if (member.roleIds.some(key => !roles.has(key))) throw new SetupError('Unknown sample member role.')
    members.add(member.id)
  }
  if (data.members.filter(member => member.owner).length > 1) throw new SetupError('Only one sample owner is possible.')
  const channels = new Set(config.categories.flatMap(c => c.channels.map(channel => channel.id)))
  const targets = new Set<string>()
  for (const row of data.overwrites) {
    if (!channels.has(row.channelId)) throw new SetupError('Unknown permission channel ID.')
    if (row.roleId && !roles.has(row.roleId) && !['@everyone', '@bot'].includes(row.roleId)) {
      throw new SetupError('Unknown overwrite role ID.')
    }
    if (row.memberId && !members.has(row.memberId)) throw new SetupError('Unknown overwrite member ID.')
    const key = row.channelId + '/' + (row.roleId ? 'role/' + row.roleId : 'member/' + row.memberId)
    if (targets.has(key)) throw new SetupError('Duplicate permission overwrite target.')
    targets.add(key)
  }
  return data
}
