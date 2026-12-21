import { readFileSync } from 'node:fs'
import { parseCommunity, planVerification, planWelcome, type Community } from '@reaperdxni/discord-community'
import { SetupError, type BotConfig, type Config } from '@reaperdxni/discord-core'
import { repoRoot } from './config.ts'
import { verificationBlocker, type VerificationAccess } from './verification.ts'

export function loadCommunity() {
  try {
    return parseCommunity(readFileSync(new URL('config/community.json', repoRoot), 'utf8'))
  } catch (error) {
    const reason = error instanceof SetupError ? error.message : 'Cannot read the file.'
    throw new SetupError('Invalid config/community.json\n' + reason)
  }
}

export function welcomePreview(config: Config, settings: Community, args: string[], modules?: BotConfig['modules']) {
  if (args.length > 1 || args[0]?.startsWith('-')) {
    throw new SetupError('Expected welcome [sample-name].')
  }
  const plan = planWelcome(config, settings, { displayName: args[0] ?? 'Alex', bot: false }, modules)
  if (plan.status === 'skipped') return plan.reason
  return [
    'Offline member join · No message sent',
    '#' + plan.channelName + ' · ' + plan.content.length + '/2000 characters',
    '', plan.content, '', plan.warning ?? 'Bot permissions have not been verified.',
  ].join('\n')
}

export function verificationPreview(config: Config, settings: Community, args: string[], modules?: BotConfig['modules'],
  access?: VerificationAccess) {
  if (args.length) throw new SetupError('Expected verify without arguments.')
  const sample = { bot: false, accepted: false, roleIds: [] }
  const start = planVerification(config, settings, sample, modules)
  if (start.status === 'disabled') return modules?.verification === false
    ? 'Offline verification · Disabled in bot.json · No role assigned'
    : 'Offline verification · Disabled in community.json'
  if (modules) {
    if (!access) throw new SetupError('Check the permission samples before simulating verification.')
    const blocker = verificationBlocker(config, settings, access)
    if (blocker) return 'Offline verification · Assignment blocked · No role assigned\n' + blocker
  }
  const confirm = { ...sample, accepted: true }
  const first = planVerification(config, settings, confirm, modules)
  if (start.status !== 'pending' || first.status !== 'assigned') throw new SetupError('Unexpected verification result.')
  const again = planVerification(config, settings, { ...confirm, roleIds: first.roleIds }, modules)
  if (again.status !== 'already-assigned') throw new SetupError('Repeated confirmation changed the role assignment.')
  return [
    'Offline verification · Hypothetical role assignment · No Discord changes',
    'Before confirmation in #' + start.channelName + ' · No new role',
    'After confirmation · ' + first.roleName,
    'Repeated confirmation · No new role',
  ].join('\n')
}
