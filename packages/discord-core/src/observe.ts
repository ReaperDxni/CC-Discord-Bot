import { REST, RateLimitError } from '@discordjs/rest'
import { ChannelType, OverwriteType, Routes } from 'discord-api-types/v10'
import { z } from 'zod'
import { SetupError } from './errors.ts'
import { resource } from './schema.ts'
import { permissionMask } from './snapshot.ts'
import { snowflake, validateObservation } from './observation.ts'

const botSchema = z.object({ id: snowflake, bot: z.literal(true) })
const identity = { id: snowflake, name: resource.name, position: z.int() }
const roleSchema = z.object({ ...identity, managed: z.boolean() })
const guildSchema = z.object({
  id: snowflake, name: resource.name, approximate_member_count: z.int().nonnegative().optional(),
  roles: z.array(roleSchema).min(1).max(250),
})
const readinessBot = botSchema.extend({ username: z.string().trim().min(1).max(32) })
const readinessGuild = guildSchema.extend({
  roles: z.array(roleSchema.extend({ position: z.int().nonnegative(), permissions: permissionMask })).min(1).max(250),
})
const membership = z.object({
  user: z.object({ id: snowflake, bot: z.literal(true).optional() }),
  guild_id: snowflake.optional(), roles: z.array(snowflake).max(249),
})
const channelSchema = z.array(z.object({
  ...identity, guild_id: snowflake, type: z.int(), parent_id: snowflake.nullish(),
  permission_overwrites: z.array(z.object({
    id: snowflake, type: z.union([z.literal(OverwriteType.Role), z.literal(OverwriteType.Member)]),
    allow: permissionMask, deny: permissionMask,
  })).max(251),
  topic: z.string().max(4096).nullish(), nsfw: z.boolean().optional(),
  rate_limit_per_user: z.int().nonnegative().optional(), user_limit: z.int().nonnegative().optional(),
})).max(500)

export type Reader = Pick<REST, 'get'>
export function connectReader(token: string): Reader {
  const client = new REST({ version: '10', retries: 0, rejectOnRateLimit: () => true }).setToken(token)
  return { get: (route, options) => client.get(route, options) }
}

async function get(reader: Reader, route: Parameters<Reader['get']>[0], query?: URLSearchParams) {
  try { return await reader.get(route, { query }) }
  catch (error) {
    const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined
    if (status === 429 || error instanceof RateLimitError) {
      throw new SetupError('Discord rate limit reached. Wait before trying again.')
    }
    if (status === 401 || status === 403 || status === 404) {
      throw new SetupError('Discord access failed. Check bot credentials, server ID and bot membership.')
    }
    throw new SetupError('Discord read failed. Check bot credentials, guild access and connectivity.')
  }
}

async function readTarget<User extends z.infer<typeof botSchema>, Guild extends z.infer<typeof guildSchema>>(
  reader: Reader, guildId: string, account: z.ZodType<User>, server: z.ZodType<Guild>,
) {
  if (!snowflake.safeParse(guildId).success) throw new SetupError('Invalid Discord server ID.')
  const user = account.safeParse(await get(reader, Routes.user()))
  if (!user.success) throw new SetupError('Expected a Discord bot account.')
  const guild = server.safeParse(await get(reader, Routes.guild(guildId), new URLSearchParams({ with_counts: 'true' })))
  if (!guild.success || guild.data.id !== guildId || guild.data.roles.filter(role => role.id === guildId).length !== 1) {
    throw new SetupError('Unexpected server ID or invalid role list or permissions.')
  }
  return { user: user.data, guild: guild.data }
}

export async function readGuild(reader: Reader, guildId: string) {
  const { user, guild } = await readTarget(reader, guildId, botSchema, guildSchema)
  return capture(reader, user.id, guild)
}

export async function readReadinessSource(reader: Reader, guildId: string) {
  const { user, guild } = await readTarget(reader, guildId, readinessBot, readinessGuild)
  const ids = new Set(guild.roles.map(role => role.id))
  const everyone = guild.roles.find(role => role.id === guildId)!
  if (ids.size !== guild.roles.length || everyone.managed || everyone.position !== 0) {
    throw new SetupError('Invalid Discord role hierarchy.')
  }
  const member = membership.safeParse(await get(reader, Routes.guildMember(guildId, user.id)))
  if (!member.success || member.data.user.id !== user.id || (member.data.guild_id ?? guildId) !== guildId ||
    new Set(member.data.roles).size !== member.data.roles.length ||
    member.data.roles.some(id => id === guildId || !ids.has(id))) {
    throw new SetupError('Invalid bot membership or role assignments for the selected server.')
  }
  return {
    observation: await capture(reader, user.id, guild),
    bot: { id: user.id, username: user.username, roleIds: member.data.roles },
    roles: guild.roles.map(({ id, position, permissions, managed }) => ({ id, position, permissions, managed })),
  }
}

async function capture(reader: Reader, botId: string, guild: z.infer<typeof guildSchema>) {
  const guildId = guild.id
  const result = channelSchema.safeParse(await get(reader, Routes.guildChannels(guildId)))
  if (!result.success || result.data.some(ch => ch.guild_id !== guildId)) {
    throw new SetupError('Incomplete channels or channels from a different server.')
  }
  const roles = guild.roles.filter(role => role.id !== guildId)
    .sort((a,b) => b.position - a.position || a.id.length - b.id.length || a.id.localeCompare(b.id))
    .map(({ id, name, managed }) => ({ id, name, managed }))
  const members = new Map<string, string>()
  function alias(id: string) {
    if (id === botId) return 'offline-bot'
    if (!members.has(id)) members.set(id, 'member-' + (members.size + 1))
    return members.get(id)!
  }
  const channels = result.data.sort((a,b) => a.position - b.position || a.id.length - b.id.length || a.id.localeCompare(b.id))
    .map(ch => ({
      id: ch.id, name: ch.name, type: ch.type, parent_id: ch.parent_id ?? null,
      permission_overwrites: ch.permission_overwrites.map(rule => ({
        ...rule, id: rule.type === OverwriteType.Member ? alias(rule.id) : rule.id === guildId ? 'offline-guild' : rule.id,
      })),
      ...(ch.type === ChannelType.GuildCategory ? {} : { settings: {
        ...(ch.topic ? { topic: ch.topic } : {}), ...(ch.nsfw ? { nsfw: true } : {}),
        ...(ch.user_limit ? { userLimit: ch.user_limit } : {}),
        ...(ch.rate_limit_per_user ? { slowmode: ch.rate_limit_per_user } : {}),
      } }),
    }))
  return validateObservation({
    version: 1, kind: 'discord-observation', guildId, name: guild.name, capturedAt: new Date().toISOString(),
    approximateMembers: guild.approximate_member_count ?? null,
    state: { guild: 'offline-guild', bot: 'offline-bot', roles, channels },
  })
}
