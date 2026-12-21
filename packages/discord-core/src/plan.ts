import { createHash } from 'node:crypto'
import type { Config } from './schema.ts'
import { compare, type Snapshot } from './compare.ts'

export function plan(config: Config, state: Snapshot) {
  const result = compare(config, state)
  const { count, preview } = result
  const confirmation = count
    ? createHash('sha256').update(JSON.stringify([state.bot, config, preview])).digest('hex').slice(0, 16)
    : undefined
  return { ...result, confirmation }
}
