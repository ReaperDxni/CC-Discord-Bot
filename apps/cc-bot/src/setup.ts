import type { Config } from '@reaperdxni/discord-core'
import { connect, sync, type SyncResult } from '@reaperdxni/discord-core/live'

export function formatSetupResult(result: SyncResult) {
  if (result.status === 'applied') return 'Setup complete. Verify the changes with `npm run inspect`.'
  return result.confirmation
    ? result.preview + '\n\nTo apply this plan after review, use:\nnpm run apply -- ' + result.confirmation
    : result.preview
}

export async function runSetup(config: Config, guild: string, token: string, confirmation?: string) {
  const api = connect(token, 'CC Discord Bot · Server setup')
  return formatSetupResult(await sync(api, config, guild, confirmation))
}
