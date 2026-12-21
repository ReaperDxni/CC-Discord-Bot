import { SetupError } from './errors.ts'
import { legacySchema } from './legacy.ts'
import { v1Schema, type Config } from './schema.ts'

// Keep the existing live writer limited to its reviewed, name-based feature set.
export function liveBlocker(config: Config): string | undefined {
  const roleNames = new Map(config.roles.map(r => [r.id, r.name]))
  for (const category of config.categories) {
    for (const channel of category.channels) {
      if (channel.type !== 'text' && channel.type !== 'voice') {
        return 'Offline-only channel type ' + channel.type + ' on ' + channel.id + '.'
      }
      if (channel.topic || channel.slowmode || channel.nsfw || channel.userLimit) {
        return 'Offline-only channel settings on ' + channel.id + '.'
      }
    }
  }
  const result = legacySchema.safeParse({
    roles: config.roles.map(role => role.name),
    categories: config.categories.map(c => ({
      name: c.name, access: c.access,
      ...(c.access !== 'standard' && { roles: c.roles.map(id => roleNames.get(id)) }),
      text: c.channels.filter(ch => ch.type === 'text').map(ch => ch.name),
      voice: c.channels.filter(ch => ch.type === 'voice').map(ch => ch.name),
    })),
  })
  if (!result.success) {
    return 'Names, access rules or channel counts are outside the live setup limits. See docs/configuration.md.'
  }
}

export function assertLiveCompatible(config: Config) {
  if (!v1Schema.safeParse(config).success) throw new SetupError('Invalid server configuration.')
  const reason = liveBlocker(config)
  if (reason) throw new SetupError(reason)
}
