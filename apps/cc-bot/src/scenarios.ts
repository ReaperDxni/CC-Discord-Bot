import { lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  parseSnapshot, planChanges, rehearse, serializeSnapshot, SetupError, simulate, snapshotByteLimit,
  type Config, type OfflinePlan,
} from '@reaperdxni/discord-core'
import { repoRoot } from './config.ts'

export function formatPlan(plan: OfflinePlan) {
  const count = (risk: string) => plan.changes.filter(change => change.risk === risk).length
  const lines = [
    'Offline snapshot comparison · No Discord writes',
    count('low') + ' low risk · ' + count('review') + ' for review · ' + count('blocked') + ' blocked',
  ]
  if (!plan.changes.length) lines.push('No managed changes.')
  for (const change of plan.changes) {
    lines.push('', '[' + change.risk + '] ' + change.action + ' ' + change.kind + ' ' + change.name + ' (' + change.resourceId + ')',
      '  ' + change.reason, '  ' + JSON.stringify(change.before) + ' → ' + JSON.stringify(change.after))
    if (change.dependsOn.length) lines.push('  Requires ' + change.dependsOn.join(', '))
  }
  lines.push('', 'Unmanaged · preserved: ' + plan.unmanaged.length)
  for (const item of plan.unmanaged) lines.push('  ' + item.kind + ' ' + item.name + ' [' + item.id + ']')
  return lines.join('\n')
}

function readSnapshot(root: string, file: string) {
  try {
    const path = realpathSync(resolve(root, file))
    const local = relative(realpathSync(root), path)
    const stat = statSync(path)
    if (isAbsolute(local) || local.startsWith('..' + sep) || extname(path) !== '.json'
      || !stat.isFile() || stat.size > snapshotByteLimit) {
      throw new SetupError('Use a snapshot JSON file inside the repository, up to 32 MB.')
    }
    return parseSnapshot(readFileSync(path, 'utf8'))
  } catch (error) {
    if (error instanceof SetupError) throw error
    throw new SetupError('Cannot read the snapshot. Check the path relative to the repository root.')
  }
}

export async function scenarioCommand(command: string, args: string[], config: Config, root = fileURLToPath(repoRoot)) {
  if (command === 'snapshot') {
    const name = args[0] ?? 'server'
    if (args.length > 1 || !/^[a-zA-Z0-9_-]{1,64}$/.test(name)) {
      throw new SetupError('Choose a snapshot name with 1–64 letters, digits, underscores or hyphens.')
    }
    const filename = name + '.snapshot.json'
    const dir = join(root, '.local')
    const { state } = await simulate(config)
    const text = serializeSnapshot(state)
    try {
      mkdirSync(dir, { recursive: true })
      if (!lstatSync(dir).isDirectory()) throw new SetupError('Use a local directory for snapshots.')
      writeFileSync(join(dir, filename), text, { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new SetupError('Snapshot already exists. Choose another name with npm run snapshot -- <name>.')
      }
      throw new SetupError('Cannot create snapshot in .local/.')
    }
    return 'Offline snapshot created at .local/' + filename
  }
  const [file, option] = args
  const json = command === 'plan' && option === '--json'
  if (!file || args.length !== (json ? 2 : 1)) {
    throw new SetupError('Expected plan <snapshot.json> [--json] or simulate <snapshot.json>.')
  }
  const state = readSnapshot(root, file)
  if (command === 'simulate') {
    const result = await rehearse(config, state)
    return formatPlan(result.plan) + '\n\nRehearsed in memory · Remaining changes: ' + result.remaining
  }
  const plan = await planChanges(config, state)
  return json ? JSON.stringify(plan, null, 2) : formatPlan(plan)
}
