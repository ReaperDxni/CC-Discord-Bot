import type { Config } from './schema.ts'
import type { PermissionFixture } from './permission-fixture.ts'
import { createPermissionModel } from './permission-model.ts'
import type { ThreadScenario } from './thread-permissions.ts'

export const severities = ['critical', 'high', 'medium', 'low'] as const
export type Severity = typeof severities[number]
export type Finding = {
  severity: Severity
  code: string
  target: string
  subjects: string[]
  message: string
  recommendation: string
}

export function securityReport(findings: Finding[]) {
  const counts = { critical: 0, high: 0, medium: 0, low: 0 }
  const sorted = findings.map(finding => {
    counts[finding.severity]++
    return { ...finding, subjects: [...finding.subjects].sort() }
  })
  const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
  sorted.sort((a, b) => severities.indexOf(a.severity) - severities.indexOf(b.severity)
    || compare(a.code, b.code) || compare(a.target, b.target)
    || compare(a.subjects.join('/'), b.subjects.join('/')))
  return { version: 1, offline: true, counts, findings: sorted }
}

// Inspect both the configured samples and synthetic single-role profiles. A member
// exception or an absent test account must never hide a grant to an entire role.
export function inspectSecurity(config: Config, input: PermissionFixture, threads: ThreadScenario[] = []) {
  const { fixture, targets, bot, assignments, evaluate } = createPermissionModel(config, input, threads)
  const findings: Finding[] = []
  const newcomer = evaluate({ id: '@newcomer', roleIds: [] })
  const botProfile = evaluate(bot.member)
  const roles = fixture.roles.filter(role => role.id !== '@bot')
  const coverage = {
    roles: roles.length, channels: targets.length, members: fixture.members.length, threads: threads.length,
  }

  for (const flag of ['Administrator', 'ManageRoles', 'ManageThreads'] as const) {
    if (fixture.everyone.includes(flag)) {
      findings.push({
        code: 'EVERYONE_PRIVILEGE', severity: flag === 'ManageThreads' ? 'high' : 'critical',
        target: flag, subjects: ['@everyone'], message: 'A management permission is granted server-wide.',
        recommendation: 'Remove the baseline grant and restrict the permission to reviewed operators.',
      })
    }
  }
  for (const role of fixture.roles) {
    if (role.permissions.includes('Administrator')) {
      findings.push({
        severity: 'high', code: 'ROLE_ADMINISTRATOR', target: role.id, subjects: ['Administrator'],
        message: 'This role bypasses channel restrictions.',
        recommendation: 'Replace Administrator with the specific permissions needed for the role.',
      })
    } else if (role.id !== '@bot' && role.permissions.includes('ManageRoles')) {
      findings.push({
        severity: 'medium', code: 'ROLE_MANAGEMENT', target: role.id, subjects: ['ManageRoles'],
        message: 'Role management is delegated to a member role.',
        recommendation: 'Review role holders and the roles below this position.',
      })
    }
    const elevated = role.permissions.filter(flag => flag === 'Administrator' || flag === 'ManageRoles')
    if (elevated.length && assignments.some(a => a.roleId === role.id && a.allowed)) {
      findings.push({
        severity: 'high', code: 'BOT_CAN_GRANT_PRIVILEGE', target: role.id, subjects: elevated,
        message: 'The simulated bot can assign an elevated role.',
        recommendation: 'Keep privileged roles above the bot and limit its assignment scope.',
      })
    }
  }

  // Group by resource and rule so a broad grant produces a single actionable finding.
  const exposures = new Map<string, Finding>()
  const invitations = new Map(threads.map(thread => [thread.id, new Set(thread.memberIds)]))
  function expose(code: string, target: string, subject: string, message: string, recommendation: string) {
    const key = code + '/' + target
    let row = exposures.get(key)
    if (!row) {
      const severity = code === 'PRIVATE_THREAD_MANAGER' ? 'medium' : 'high'
      row = { code, target, severity, subjects: [], message, recommendation }
      exposures.set(key, row)
    }
    if (subject === '@everyone' && code === 'PRIVATE_CHANNEL_VISIBLE') row.severity = 'critical'
    row.subjects.push(subject)
  }

  function inspect(profile: ReturnType<typeof evaluate>, subject: string) {
    // Owner access is expected. Administrator grants are reported at their source.
    if (profile.bypass) return
    profile.channels.forEach((channel, i) => {
      const { category } = targets[i]
      if (channel.unexpectedPrivateAccess) {
        expose('PRIVATE_CHANNEL_VISIBLE', channel.channelId, subject,
          'A profile outside the private category role list can view this channel.',
          'Review ViewChannel exceptions and restore the intended private overwrite.')
      }
      const allowedPoster = category.roles.some(role => profile.roleIds.includes(role))
      const p = channel.permissions
      if (category.access === 'announcements' && ((!allowedPoster && p.SendMessages?.allowed)
        || p.SendMessagesInThreads?.allowed || p.CreatePrivateThreads?.allowed || p.CreatePublicThreads?.allowed)) {
        expose('POSTING_OUTSIDE_POLICY', channel.channelId, subject,
          'Posting or thread creation exceeds the restricted posting preset.',
          'Check SendMessages and thread permissions on this child channel.')
      }
      if (p.ManageThreads?.allowed && subject === '@everyone' && !fixture.everyone.includes('ManageThreads')) {
        expose('PUBLIC_THREAD_MANAGEMENT', channel.channelId, subject,
          'A channel exception grants thread management to newcomers.',
          'Restrict ManageThreads to reviewed moderators.')
      }
      for (const thread of channel.threads) {
        if (thread.visibility === 'private' && thread.permissions.ViewThread.allowed
          && !invitations.get(thread.id)!.has(profile.id)) {
          expose('PRIVATE_THREAD_MANAGER', thread.id, subject,
            'Thread management allows access without a private thread invitation.',
            'Verify that these profiles should moderate private conversations here.')
        }
      }
    })
  }
  inspect(newcomer, '@everyone')
  for (const role of roles) inspect(evaluate({ id: '@role', roleIds: [role.id] }), 'role/' + role.id)
  const protectedMembers = new Set<string>()
  for (const member of fixture.members) {
    const profile = evaluate(member)
    if (profile.bypass) protectedMembers.add(member.id)
    inspect(profile, 'member/' + member.id)
  }
  findings.push(...exposures.values())

  const botThreads = new Map(botProfile.channels.flatMap(channel => channel.threads).map(thread => [thread.id, thread]))
  for (const scenario of threads) {
    if (!scenario.checkBotReply) continue
    const thread = botThreads.get(scenario.id)!
    if (!thread.permissions.SendMessagesInThreads.allowed) {
      findings.push({
        severity: 'medium', code: 'BOT_THREAD_REPLY_BLOCKED', target: thread.id, subjects: ['@bot'],
        message: 'The bot cannot reply in this sample thread.',
        recommendation: 'Check the parent, membership, lock and reply permissions before enabling replies.',
      })
    } else if (thread.wouldUnarchive) {
      findings.push({
        severity: 'low', code: 'BOT_THREAD_REOPENS', target: thread.id, subjects: ['@bot'],
        message: 'A bot reply would reopen an archived thread.',
        recommendation: 'Skip archived threads unless reopening is intentional.',
      })
    }
  }
  return { findings, coverage, assignments, protectedMembers, newcomer, bot: botProfile }
}
