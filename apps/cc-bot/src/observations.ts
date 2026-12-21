import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SetupError, snapshotByteLimit, type Config } from '@reaperdxni/discord-core'
import {
  bindingLimit, compareObservation, parseBindings, parseObservation, snowflake, type Observation,
} from '@reaperdxni/discord-core/observation'
import { repoRoot } from './config.ts'

export const label = /^[A-Za-z0-9_-]{1,64}$/
const root = fileURLToPath(repoRoot)
export function directory(base: string, create = false) {
  const dir = join(base, 'observations')
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!lstatSync(dir).isDirectory()) throw new SetupError('Use a regular observations directory.')
  return dir
}

export async function authorizedReader(id: string) {
  const env = new URL('.env', repoRoot)
  if (existsSync(env)) process.loadEnvFile(env)
  const { DISCORD_GUILD_ID, DISCORD_BOT_TOKEN } = process.env
  if (id !== DISCORD_GUILD_ID || !DISCORD_BOT_TOKEN?.trim()) {
    throw new SetupError('Check the target against DISCORD_GUILD_ID and configure DISCORD_BOT_TOKEN locally.')
  }
  const { connectReader } = await import('@reaperdxni/discord-core/observe')
  return connectReader(DISCORD_BOT_TOKEN)
}

async function liveRead(id: string) {
  const reader = await authorizedReader(id)
  const { readGuild } = await import('@reaperdxni/discord-core/observe')
  return readGuild(reader, id)
}

export async function observeCommand(args: string[], base = root, read = liveRead) {
  const [id, name] = args
  if (args.length !== 2 || !snowflake.safeParse(id).success || !label.test(name)) {
    throw new SetupError('Expected observe <authorized-guild-id> <local-name>.')
  }
  const filename = name + '.observation.json'
  const path = join(directory(base, true), filename)
  if (existsSync(path)) throw new SetupError('Observation already exists. Choose a new name.')
  const result = await read(id)
  if (result.guildId !== id) throw new SetupError('Unexpected Discord server ID.')
  const text = JSON.stringify(result) + '\n'
  const observation = parseObservation(text)
  try {
    writeFileSync(path, text, { flag: 'wx', mode: 0o600 })
  } catch {
    throw new SetupError('Could not save the observation. Check permissions and choose an unused name.')
  }
  return summary(observation) + '\nRead-only capture saved to observations/' + filename
}

function summary({ guildId, capturedAt, state, approximateMembers }: Observation) {
  const quantity = (n: number, noun: string, plural = noun + 's') => n + ' ' + (n === 1 ? noun : plural)
  const categories = state.channels.filter(ch => ch.type === 4).length
  return [
    'Guild ' + guildId + ' · Captured ' + capturedAt,
    quantity(state.roles.length, 'role') + ' · ' + quantity(categories, 'category', 'categories') + ' · ' +
      quantity(state.channels.length - categories, 'channel') + ' · Members (approx.) ' + (approximateMembers ?? 'unknown'),
  ].join('\n')
}

export function loadLocal(base: string, file: string, limit: number) {
  try {
    const path = join(directory(base), file)
    const info = lstatSync(path)
    if (!info.isFile() || info.size > limit) throw new Error()
    return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path))
  } catch { throw new SetupError('Check the local file name, size and UTF-8 encoding in observations/.') }
}

export async function compareCommand(args: string[], config: Config, base = root) {
  if (!args.length || args.length > 2 || !args.every(value => label.test(value))) {
    throw new SetupError('Expected compare <observation-name> [bindings-name].')
  }
  const source = parseObservation(loadLocal(base, args[0] + '.observation.json', snapshotByteLimit))
  const selected = args[1] ? parseBindings(loadLocal(base, args[1] + '.bindings.json', bindingLimit)) :
    { version: 1 as const, kind: 'discord-bindings' as const, guildId: source.guildId, links: [] }
  const plan = await compareObservation(config, source, selected)
  return [
    'Offline comparison · No Discord writes', summary(source),
    selected.links.length + ' linked · ' + plan.unmanaged.length + ' unlinked or managed by integrations',
    selected.links.length ? 'Review any unlinked items before interpreting the plan.' :
      'No reviewed links. Match identities in the Designer before interpreting differences.',
    ...plan.changes.map(change => '[' + change.risk + '] ' + change.action + ' ' + change.kind + ' ' + change.resourceId),
  ].join('\n')
}
