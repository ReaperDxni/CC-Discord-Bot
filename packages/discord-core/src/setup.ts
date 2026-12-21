import { SetupError } from './errors.ts'
import { ChannelType } from 'discord-api-types/v10'
import { rules, type ChannelSettings, type compare, type Snapshot } from './compare.ts'

type Writer = {
  createRole(body: { name: string, permissions: '0' }, resourceId: string): Promise<string>
  createChannel(body: Omit<Snapshot['channels'][number], 'id' | 'resourceId' | 'settings'>, resourceId: string, settings?: ChannelSettings): Promise<string>
}

export async function createMissing(result: ReturnType<typeof compare>, state: Snapshot, writer: Writer) {
  const { guild } = state
  const { missingRoles, missingChannels } = result
  const roleIds = new Map(result.roleIds)
  const parents = new Map(result.parents)
  for (const { id: key, name } of missingRoles) {
    const id = await writer.createRole({ name, permissions: '0' }, key)
    roleIds.set(key, id)
  }
  for (const { category, id: key, name, type, settings } of missingChannels) {
    const isCategory = type === ChannelType.GuildCategory
    const parent_id = parents.get(category.id)
    if (!isCategory && !parent_id) throw new SetupError('Missing category ' + category.name)
    const id = await writer.createChannel({
      name, type, ...(!isCategory && { parent_id }),
      permission_overwrites: rules(category, guild, state.bot, roleIds),
    }, key, settings)
    if (isCategory) parents.set(key, id)
  }
}
