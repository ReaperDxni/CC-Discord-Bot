import { readJson, SetupError, v1Schema, type Config } from '@reaperdxni/discord-core'
import {
  activeBotModuleIds, buildBotModuleStatuses, inspectBotRoles,
  type BotAdministration, type BotConfig, type BotDiagnostic, type BotModuleId,
} from '@reaperdxni/discord-core/bot'
import {
  compareRoleAccess, parsePermissions, parseThreads, type PermissionFixture, type ThreadScenario,
} from '@reaperdxni/discord-core/permissions'
import { inspectSecurity, securityReport } from '@reaperdxni/discord-core/security'
import { botPermissionDiagnostics } from './bot-permissions.ts'
import { practiceDiagnostics } from './practice.ts'
import { invalidMessagePreviews, inspectMessageDelivery, parseMessages, type Catalog } from './messages.ts'
import { onboardingChannels, inspectCommunity, planVerification, planWelcome, restrictedRole, type Community } from './index.ts'

export function auditServer(config: Config, community: Community, fixture: PermissionFixture, threads: ThreadScenario[],
  catalog?: Catalog) {
  return auditDelivery(config, community, fixture, threads, inspectSecurity(config, fixture, threads), catalog)
}

function auditDelivery(config: Config, community: Community, fixture: PermissionFixture, threads: ThreadScenario[],
  security: ReturnType<typeof inspectSecurity>, catalog?: Catalog, invalidWelcome = false) {
  const onboarding = onboardingChannels(community)
  const { findings, coverage, assignments, newcomer, bot } = security
  const channels = new Map(config.categories.flatMap(category =>
    category.channels.map(channel => [channel.id, { channel, category }] as const)))
  for (const id of onboarding) {
    const target = channels.get(id)
    const permissions = newcomer.channels.find(channel => channel.channelId === id)?.permissions
    if (!target || target.category.access === 'private' || target.channel.nsfw
      || !['text', 'announcement'].includes(target.channel.type)
      || !permissions?.ViewChannel?.allowed || !permissions.ReadMessageHistory?.allowed) {
      findings.push({
        severity: 'high', code: 'ONBOARDING_CHANNEL_UNAVAILABLE', target: id, subjects: ['@everyone'],
        message: 'A welcome or rules reference is missing, unsuitable or unreadable for a new member.',
        recommendation: 'Use a public text or announcement channel with view and history access.',
      })
    }
  }

  const welcome = community.welcome.channelId
  const destination = bot.channels.find(channel => channel.channelId === welcome)
  if (destination && !destination.permissions.SendMessages?.allowed) {
    findings.push({
      severity: 'medium', code: 'WELCOME_SEND_BLOCKED', target: welcome, subjects: ['@bot'],
      message: 'The simulated bot cannot post the welcome message.',
      recommendation: 'Check ViewChannel and SendMessages for the bot in this channel before enabling delivery.',
    })
  }
  if (community.verification) {
    const { roleId } = community.verification
    const assignment = assignments.find(item => item.roleId === roleId)
    if (!assignment?.allowed) {
      findings.push({
        severity: 'high', code: 'VERIFICATION_ASSIGNMENT_BLOCKED', target: roleId, subjects: ['@bot'],
        message: assignment?.reason ?? 'The verification role is missing.',
        recommendation: 'Use an unmanaged member role below the bot and verify ManageRoles.',
      })
    }
    const role = fixture.roles.find(item => item.id === roleId)
    if (role) {
      const elevated = role.permissions.filter(p => ['Administrator', 'ManageRoles', 'ManageThreads'].includes(p))
      if (elevated.length) {
        findings.push({
          severity: 'critical', code: 'VERIFICATION_PRIVILEGE', target: roleId, subjects: elevated,
          message: 'The self-service verification role grants management permissions.',
          recommendation: 'Choose a member role without management permissions.',
        })
      }
      const impact = compareRoleAccess(config, fixture, null, roleId, threads)
      const sensitive = impact.changes.filter(change => change.review && change.scope !== 'guild')
      if (restrictedRole(config, roleId) || sensitive.length) {
        const targets = new Set(sensitive.map(change => change.scope + '/' + change.id))
        for (const category of config.categories) {
          if (category.access !== 'standard' && category.roles.includes(roleId)) targets.add('category/' + category.id)
        }
        findings.push({
          severity: 'high', code: 'VERIFICATION_RESTRICTED_ACCESS', target: roleId, subjects: [...targets],
          message: 'Verification would grant restricted access or the role appears in a restricted preset.',
          recommendation: 'Review private visibility, thread management and posting exceptions before selecting a role.',
        })
      }
    }
  }
  if (catalog) {
    for (const plan of inspectMessageDelivery(catalog, bot)) {
      if (plan.error !== undefined) {
        findings.push({
          severity: 'medium', code: 'MESSAGE_TARGET_INVALID', target: plan.id, subjects: [plan.threadId ?? plan.channelId],
          message: plan.error,
          recommendation: 'Review the draft destination and thread parent in config/messages.json.',
        })
        continue
      }
      // Existing checks already report welcome posting and requested thread replies.
      const checked = plan.threadId
        ? threads.some(t => t.id === plan.threadId && t.checkBotReply)
        : !invalidWelcome && plan.channelId === welcome
      const blocked = plan.checks.filter(check => !check.allowed && (!checked || check.permission === 'EmbedLinks'))
      if (blocked.length) {
        findings.push({
          severity: 'medium', code: 'MESSAGE_SEND_BLOCKED', target: plan.id, subjects: [plan.threadId ?? plan.channelId],
          message: 'The simulated bot lacks ' + blocked.map(check => check.permission).join(' and ') + ' for this draft.',
          recommendation: 'Review posting, thread access and EmbedLinks in the message preview.',
        })
      }
      if (plan.wouldUnarchive && !checked) {
        findings.push({
          severity: 'low', code: 'MESSAGE_REOPENS_THREAD', target: plan.id, subjects: [plan.threadId!],
          message: 'Delivering this draft would reopen an archived thread.',
          recommendation: 'Review the thread state before replying.',
        })
      }
    }
  }
  return { ...securityReport(findings), coverage: { ...coverage, messages: catalog?.messages.length ?? 0 } }
}

type Dependencies = {
  server: string | undefined
  community: string | undefined
  permissions: string | undefined
  threads?: string
  messages?: string
}

type DeliveryWarning = Pick<BotDiagnostic, 'code' | 'target' | 'message' | 'recommendation'>

const sharedModules: Record<keyof Dependencies, readonly BotModuleId[]> = {
  server: activeBotModuleIds,
  community: ['welcome', 'verification'],
  permissions: activeBotModuleIds,
  threads: activeBotModuleIds,
  messages: activeBotModuleIds,
}

// Community settings include private templates. Only diagnostics and warnings belong in reports.
export function inspectBotDependencies(config: BotConfig, administration: BotAdministration, files: Dependencies) {
  const diagnostics: BotDiagnostic[] = []
  const warnings: DeliveryWarning[] = []
  function error(code: string, target: string, moduleIds: readonly BotModuleId[], message: string, recommendation: string) {
    diagnostics.push({ code, target, moduleIds, message, recommendation, severity: 'error' })
  }

  function dependency<T>(name: keyof Dependencies, parse: (source: string) => T): T | undefined {
    const target = 'config/' + name + '.json'
    const text = files[name]
    if (text === undefined) {
      error('DEPENDENCY_MISSING', target, sharedModules[name], 'Missing ' + target + '.',
        'Restore ' + target + ' with version 1 settings for this project.')
      return
    }
    try {
      return parse(text)
    } catch {
      error('DEPENDENCY_INVALID', target, sharedModules[name], 'Invalid ' + target + '. Check the file format and references.',
        'Validate ' + target + ' against the version 1 format and remove duplicate keys.')
    }
  }

  const layout = dependency('server', text => v1Schema.parse(readJson(text, 1500000, 'JSON exceeds 1.5 MB.')))
  if (layout) diagnostics.push(...inspectBotRoles(layout, administration))

  const review = dependency('community', inspectCommunity)
  const community = review?.settings
  if (community) {
    const roleId = community.verification?.roleId
    if (review.verificationIssues.length) {
      error('VERIFICATION_INVALID', 'config/community.json', ['verification'],
        'Check the verification rule in config/community.json.', review.verificationIssues.join(' '))
    } else if (config.modules.verification && !community.verification) {
      error('VERIFICATION_RULE_MISSING', 'config/community.json', ['verification'],
        'Verification is enabled but config/community.json has no verification rule.',
        'Set verification.rulesChannelId and verification.roleId to existing IDs or disable verification.')
    } else if (roleId && (administration.staffRoleIds.includes(roleId) || roleId === administration.testerRoleId)) {
      error('VERIFICATION_ROLE_RESERVED', 'config/community.json', ['verification'],
        'Verification cannot assign staff or tester roles. Choose an ordinary member role in config/community.json.',
        'Set verification.roleId to an ordinary role outside the staff and tester roles.')
    } else if (layout) {
      try {
        planVerification(layout, community, { bot: false, accepted: false, roleIds: [] })
      } catch {
        error('VERIFICATION_REFERENCE_INVALID', 'config/community.json', ['verification'],
          'The verification rules channel or member role is invalid.',
          'Select a public text or announcement channel and an existing member role without restricted access.')
      }
    }
    if (review.invalidTemplate) {
      error('WELCOME_TEMPLATE_INVALID', 'config/community.json', ['welcome'],
        'The welcome template is invalid.',
        'Use 1–2,000 characters and only {member}, {server} or {channel:ID} placeholders.')
    } else if (layout) {
      try {
        planWelcome(layout, community, { bot: false, displayName: 'Alex' })
      } catch {
        error('WELCOME_REFERENCE_INVALID', 'config/community.json', ['welcome'],
          'The welcome destination or template is invalid.',
          'Use public text or announcement channels for the destination and placeholders. Keep rendered text within 2,000 characters.')
      }
    }
  }

  const fixture = dependency('permissions', parsePermissions)
  const threads = files.threads === undefined ? [] : dependency('threads', parseThreads)
  const catalog = files.messages === undefined ? undefined : dependency('messages', parseMessages)
  // Missing participants affect rehearsal readiness. Configuration validation stays independent.
  const exercises: BotDiagnostic[] = []
  function summary(settings?: Community) {
    const findings = [...diagnostics, ...exercises]
    if (settings) findings.push(...botPermissionDiagnostics(settings, warnings))
    return {
      configurationError: diagnostics.at(0), diagnostics: findings, warnings,
      moduleStatuses: buildBotModuleStatuses(config, findings),
    }
  }
  if (!layout || !fixture || !threads) return summary()

  // Keep independent checks available without exposing invalid references as warning targets.
  const invalidWelcome = diagnostics.some(item => item.code.startsWith('WELCOME_'))
  const invalidVerification = diagnostics.some(item => item.code.startsWith('VERIFICATION_'))
  let security
  try {
    security = inspectSecurity(layout, fixture, threads)
  } catch {
    error('PERMISSION_REFERENCE_INVALID', 'config/permissions.json', activeBotModuleIds,
      'Check role, channel and profile references in config/permissions.json and config/threads.json.',
      'Match role and channel IDs to config/server.json and thread members to the permission profiles.')
    return summary()
  }
  exercises.push(...practiceDiagnostics(fixture, administration, security))
  if (!community) return summary()
  const onboarding = invalidVerification ? { ...community, verification: undefined } : community
  const report = auditDelivery(layout, onboarding, fixture, threads, security, catalog, invalidWelcome)
  const blockedByWelcome = invalidWelcome ? new Set<string>() : undefined
  const invalidDrafts = catalog
    ? invalidMessagePreviews(layout, onboarding, fixture, catalog, blockedByWelcome) : new Set<string>()
  for (const finding of report.findings) {
    if (finding.code === 'MESSAGE_TARGET_INVALID') invalidDrafts.add(finding.target)
  }
  if (invalidDrafts.size) {
    error('MESSAGE_PREVIEW_INVALID', 'config/messages.json', sharedModules.messages,
      'Check destinations, onboarding references and template limits for all profiles in config/messages.json.',
      'Verify channel and thread IDs and shorten drafts that exceed limits after profile substitution.')
  }
  for (const { code, target, message, recommendation } of report.findings) {
    if (invalidWelcome && (code.startsWith('WELCOME_') ||
      (code.startsWith('ONBOARDING_') && target !== onboarding.verification?.rulesChannelId))) continue
    if (code.startsWith('MESSAGE_') && (invalidDrafts.has(target) || blockedByWelcome?.has(target))) continue
    if (/^(WELCOME_|ONBOARDING_|VERIFICATION_|MESSAGE_|BOT_THREAD_)/.test(code)) {
      warnings.push({ code, target, message, recommendation })
    }
  }
  return summary(onboarding)
}

export function checkBotDependencies(config: BotConfig, administration: BotAdministration, files: Dependencies) {
  const { configurationError: first, warnings } = inspectBotDependencies(config, administration, files)
  if (first?.code === 'VERIFICATION_RULE_MISSING') {
    throw new SetupError('Add a verification rule with a rules channel and member role in config/community.json or disable verification.')
  }
  if (first?.code === 'VERIFICATION_REFERENCE_INVALID' || first?.code === 'WELCOME_REFERENCE_INVALID') {
    throw new SetupError('Check the welcome template, channels and verification role in config/community.json.')
  }
  if (first) throw new SetupError(first.message)
  return warnings
}
