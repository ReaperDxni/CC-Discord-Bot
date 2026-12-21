import { assertLiveCompatible } from './compatibility.ts'
import { SetupError } from './errors.ts'
import { REST } from '@discordjs/rest'
import { Routes } from 'discord-api-types/v10'
import type { Config } from './schema.ts'
import type { Snapshot } from './compare.ts'
import { plan } from './plan.ts'
import { createMissing } from './setup.ts'

type CreateRoute = ReturnType<typeof Routes.guildChannels> | ReturnType<typeof Routes.guildRoles>

export interface DiscordApi {
  read(guild: string): Promise<Snapshot>
  create(route: CreateRoute, body: object): Promise<string>
}

export type SyncResult =
  | { status: 'inspected', preview: string, confirmation?: string }
  | { status: 'applied' }

export function connect(token: string, reason: string): DiscordApi {
  const client = new REST({ version: '10', retries: 0 }).setToken(token)
  return {
    async read(guild: string): Promise<Snapshot> {
      const user = await client.get(Routes.user()) as { id: string }
      const roles = await client.get(Routes.guildRoles(guild)) as Snapshot['roles']
      const channels = await client.get(Routes.guildChannels(guild)) as Snapshot['channels']
      return { bot: user.id, guild, roles, channels }
    },
    async create(route, body) {
      const result = await client.post(route, { body, reason }) as { id: string }
      return result.id
    },
  }
}

export async function sync(api: DiscordApi, config: Config, guild: string, confirm?: string): Promise<SyncResult> {
  assertLiveCompatible(config)
  const state = await api.read(guild)
  if (state.guild !== guild) throw new SetupError('Unexpected server ID in Discord snapshot.')
  const result = plan(config, state)
  const { preview, confirmation } = result
  if (confirm === undefined) {
    return { status: 'inspected', preview, confirmation }
  }
  if (!confirmation || confirmation !== confirm) {
    throw new SetupError('Invalid or outdated confirmation code. Inspect the server again.')
  }
  await createMissing(result, state, {
    createRole: body => api.create(Routes.guildRoles(guild), body),
    createChannel: body => api.create(Routes.guildChannels(guild), body),
  })
  return { status: 'applied' }
}
