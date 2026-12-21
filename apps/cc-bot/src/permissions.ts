import { readFileSync } from 'node:fs'
import { SetupError, type Config } from '@reaperdxni/discord-core'
import {
  auditPermissions, compareRoleAccess, parsePermissions, parseThreads,
  type Decision, type PermissionFixture, type PermissionReport, type ThreadScenario,
} from '@reaperdxni/discord-core/permissions'
import { restrictedRole, type Community } from '@reaperdxni/discord-community'
import { repoRoot } from './config.ts'
import { optionalBotFileMissing } from './bot.ts'

export function loadPermissions() {
  try {
    return parsePermissions(readFileSync(new URL('config/permissions.json', repoRoot), 'utf8'))
  } catch (error) {
    if (error instanceof SetupError) throw error
    throw new SetupError('Cannot read config/permissions.json.')
  }
}

export function loadThreads() {
  try {
    return parseThreads(readFileSync(new URL('config/threads.json', repoRoot), 'utf8'))
  } catch (error) {
    if (optionalBotFileMissing(error)) return []
    if (error instanceof SetupError) throw error
    throw new SetupError('Cannot read config/threads.json.')
  }
}

function botChecks(report: PermissionReport, community: Community, scenarios: ThreadScenario[]) {
  const bot = report.members.find(member => member.id === 'bot')!
  const target = bot.channels.find(channel => channel.channelId === community.welcome.channelId)
  if (!target || !['text', 'announcement'].includes(target.type)) {
    throw new SetupError('Expected a text or announcement channel for welcome messages.')
  }
  const post = target.permissions.SendMessages!
  const checks = [{ task: 'Post welcome in #' + target.name, allowed: post.allowed, reason: 'SendMessages · ' + post.reason }]
  if (community.verification) {
    const roleId = community.verification.roleId
    const assignment = report.assignments.find(item => item.roleId === roleId)
    if (!assignment) throw new SetupError('Unknown verification role for permission check.')
    checks.push({ task: 'Assign ' + roleId, allowed: assignment.allowed, reason: assignment.reason })
  }
  const threads = new Map(bot.channels.flatMap(channel => channel.threads).map(thread => [thread.id, thread]))
  for (const scenario of scenarios) {
    if (!scenario.checkBotReply) continue
    const thread = threads.get(scenario.id)!
    const reply = thread.permissions.SendMessagesInThreads
    const reason = thread.permissions.ViewThread.allowed ? reply.reason : thread.permissions.ViewThread.reason
    checks.push({ task: 'Reply in ' + thread.id, allowed: reply.allowed,
      reason: reason + (thread.wouldUnarchive ? ' · Would reopen archived thread' : '') })
  }
  return checks
}

function rolePreview(config: Config, fixture: PermissionFixture, args: string[], threads: ThreadScenario[]) {
  const [, memberId, roleId, format] = args
  if (args.length !== 3 && !(args.length === 4 && format === '--json')) {
    throw new SetupError('Expected permissions --compare-role <member> <role-id> [--json].')
  }
  const impact = compareRoleAccess(config, fixture, memberId, roleId, threads)
  if (format) return JSON.stringify({ offline: true, ...impact }, null, 2)
  const { assignment, changes } = impact
  const lines = [
    'Offline role comparison · ' + memberId + ' + ' + roleId + ' · No role assigned',
    'Bot assignment · ' + (assignment.allowed ? 'PASS' : 'BLOCKED') + ' · ' + assignment.reason,
  ]
  if (impact.alreadyAssigned) lines.push('Member already holds this role.')
  if (!changes.length) lines.push('No effective permission changes.')
  else lines.push('Hypothetical changes · ' + changes.length + ' · ' + changes.filter(c => c.review).length + ' for review')
  for (const change of changes) {
    lines.push((change.review ? 'REVIEW · ' : '') + change.scope + ' ' + change.id + ' · ' + change.permission,
      '  ' + (change.before.allowed ? 'YES → NO' : 'NO → YES') + ' · ' + change.before.reason + ' → ' + change.after.reason)
  }
  return lines.join('\n')
}

function decisions(values: Record<string, Decision>) {
  return Object.entries(values).map(([flag, result]) =>
    '  ' + (result.allowed ? 'YES' : 'NO ') + '  ' + flag + ' · ' + result.reason)
}

export function permissionPreview(config: Config, community: Community, fixture: PermissionFixture, args: string[],
  threads: ThreadScenario[] = []) {
  if (args[0] === '--compare-role') return rolePreview(config, fixture, args, threads)
  const json = args.length === 1 && args[0] === '--json'
  if (!json && (args.length > 2 || args.some(arg => arg.startsWith('--')))) {
    throw new SetupError('Expected permissions [member [channel-id]] or permissions --json.')
  }
  const report = auditPermissions(config, fixture, threads)
  const checks = botChecks(report, community, threads)
  const privateWarnings = report.members.flatMap(member => member.channels
    .filter(channel => channel.unexpectedPrivateAccess)
    .map(channel => member.id + ' can see private #' + channel.name + ' outside its role list · '
      + channel.permissions.ViewChannel!.reason))
  const warnings = [...privateWarnings]
  const verificationImpact = community.verification
    ? compareRoleAccess(config, fixture, null, community.verification.roleId, threads)
    : undefined
  if (community.verification) {
    const roleId = community.verification.roleId
    const role = fixture.roles.find(item => item.id === roleId)!
    const elevated = role.permissions.some(p => ['ManageRoles', 'Administrator', 'ManageThreads'].includes(p))
    if (verificationImpact?.changes.some(change => change.review) || restrictedRole(config, roleId) || elevated) {
      warnings.push('Review verification role ' + roleId + ' for restricted access or elevated privileges.')
    }
  }
  if (json) return JSON.stringify({ offline: true, ...report, checks, warnings, verificationImpact }, null, 2)

  const lines = ['Offline permission simulation · Synthetic profiles only']
  if (args.length) {
    const member = report.members.find(person => person.id === args[0])
    if (!member) throw new SetupError('Unknown member. Run npm run permissions to list sample IDs.')
    const channels = member.channels.filter(channel => args.length === 1 || channel.channelId === args[1])
    if (!channels.length) throw new SetupError('Unknown channel ID. Use an ID from config/server.json.')
    lines.push(member.id + ' · @everyone ' + member.roleIds.join(' '))
    for (const channel of channels) {
      lines.push('', '#' + channel.name + ' · ' + channel.type + ' · ' + channel.channelId)
      lines.push(...decisions(channel.permissions))
      for (const thread of channel.threads) {
        const state = [thread.visibility, thread.locked && 'locked', thread.archived && 'archived'].filter(Boolean)
        lines.push('  Thread ' + thread.id + ' · ' + state.join(' · '), ...decisions(thread.permissions))
        if (thread.wouldUnarchive) lines.push('  Replying would reopen this thread.')
      }
      if (channel.unexpectedPrivateAccess) lines.push('  REVIEW · Private channel visible outside its role list')
    }
    return lines.join('\n')
  }
  lines.push('Highest first · ' + report.hierarchy.join(' > '), '', 'Bot capability checks')
  for (const check of checks) {
    lines.push((check.allowed ? 'PASS' : 'BLOCKED') + ' · ' + check.task + ' · ' + check.reason)
  }
  if (verificationImpact) {
    const { changes } = verificationImpact
    lines.push('New member after verification · ' + changes.length + ' permission changes · '
      + changes.filter(change => change.review).length + ' for review')
  }
  lines.push('', 'Sample members · visible channels')
  for (const member of report.members) {
    const visible = member.channels.filter(channel => channel.permissions.ViewChannel!.allowed).length
    lines.push('  ' + member.id + ' · ' + visible + '/' + member.channels.length)
  }
  lines.push('', 'Private access outside configured roles · ' + privateWarnings.length, ...warnings,
    'Details · npm run permissions -- <member> <channel-id>',
    'Role comparison · npm run permissions -- --compare-role <member> <role-id>')
  return lines.join('\n')
}
