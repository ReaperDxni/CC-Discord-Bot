import { OverwriteType, PermissionFlagsBits as P } from 'discord-api-types/v10'
import { z } from 'zod'
import { SetupError } from './errors.ts'
import { snowflake, type Observation } from './observation.ts'
import { resource } from './schema.ts'
import { permissionMask } from './snapshot.ts'

const identity = z.strictObject({
  id: snowflake, username: resource.name, roleIds: z.array(snowflake).max(249),
})
const role = z.strictObject({
  id: snowflake, managed: z.boolean(), position: z.int().nonnegative(),
  permissions: permissionMask,
})
export type ReadinessSource = {
  observation: Observation
  bot: z.infer<typeof identity>
  roles: z.infer<typeof role>[]
}

export function permissionsForBot({ observation, bot, roles }: ReadinessSource) {
  const { guildId, state } = observation
  const invalid = new SetupError('Incomplete or inconsistent bot role data. Capture Discord readiness again.')
  if (!identity.safeParse(bot).success || !z.array(role).max(250).safeParse(roles).success) throw invalid
  const byId = new Map(roles.map(item => [item.id, item]))
  const everyone = byId.get(guildId)
  const assigned = new Set(bot.roleIds)
  if (!everyone || everyone.position !== 0 || everyone.managed || assigned.has(guildId)
    || assigned.size !== bot.roleIds.length || byId.size !== roles.length || roles.length !== state.roles.length + 1
    || state.roles.some(item => byId.get(item.id)?.managed !== item.managed)) throw invalid

  let guild = BigInt(everyone.permissions)
  let highest = 0
  for (const id of assigned) {
    const item = byId.get(id)
    if (!item) throw invalid
    guild |= BigInt(item.permissions)
    highest = Math.max(highest, item.position)
  }
  const administrator = Boolean(guild & P.Administrator)
  const has = (permission: keyof typeof P, mask = guild) => administrator || Boolean(mask & P[permission])

  function channelMask(channel: Observation['state']['channels'][number]) {
    if (administrator) return guild
    // Combine all matching roles before applying their allows, regardless of API order.
    const layers = Array.from({ length: 3 }, () => ({ allow: 0n, deny: 0n }))
    for (const entry of channel.permission_overwrites ?? []) {
      const layer = entry.type === OverwriteType.Member
        ? entry.id === state.bot ? layers[2] : undefined
        : entry.id === state.guild ? layers[0] : assigned.has(entry.id) ? layers[1] : undefined
      if (layer) {
        layer.allow |= BigInt(entry.allow)
        layer.deny |= BigInt(entry.deny)
      }
    }
    return layers.reduce((mask, layer) => (mask & ~layer.deny) | layer.allow, guild)
  }

  return { has, channelMask, above: (id: string) => highest > byId.get(id)!.position }
}
