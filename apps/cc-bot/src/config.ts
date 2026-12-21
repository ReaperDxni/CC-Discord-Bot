import { readFileSync } from 'node:fs'
import { parseConfig, SetupError } from '@reaperdxni/discord-core'

export const repoRoot = new URL('../../../', import.meta.url)

export function loadConfig() {
  const file = new URL('config/server.json', repoRoot)
  try {
    return parseConfig(readFileSync(file, 'utf8'), 'CC Community')
  } catch (error) {
    const reason = error instanceof SetupError ? error.message : 'Cannot read the file.'
    throw new SetupError('Invalid config/server.json\n' + reason)
  }
}
