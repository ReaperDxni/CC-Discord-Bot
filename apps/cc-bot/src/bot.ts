import { lstatSync, readFileSync } from 'node:fs'
import {
  parseSelfRoles, createSelfRolePolicy, parseConfig, activeBotModuleIds, readJson, parseExtensions, buildBotModuleStatuses, parseBotConfig, parseBotMarker, SetupError, type BotConfig, type BotDiagnostic,
} from '@reaperdxni/discord-core'
import { parsePermissions, parseThreads } from '@reaperdxni/discord-core/permissions'
import { parseCommunity, triageCriteria, updateReadiness } from '@reaperdxni/discord-community'
import { inspectBotDependencies } from '@reaperdxni/discord-community/bot'
import { giveawayAvailability, bugAvailability, knowledgeAvailability, operatorAdvice, suggestionAvailability } from './diagnostics.ts'
import { repoRoot } from './config.ts'

type Failure = 'invalid-marker' | 'missing-config' | 'invalid-config' | 'invalid-dependency' | 'read-error'

class BotProblem extends Error {
  status: Failure
  target?: string
  constructor(status: Failure, message: string, target?: string) {
    super(message)
    this.status = status
    this.target = target
  }
}

// Only read regular files at fixed project paths. Only absence is optional.
function read(root: URL, path: string) {
  try {
    if (path.startsWith('config/') && !lstatSync(new URL('config', root)).isDirectory()) throw new Error()
    const file = new URL(path, root)
    const stat = lstatSync(file)
    if (!stat.isFile()) throw new Error()
    if (path === 'config/self-roles.json' && stat.size > 131072) throw new BotProblem('invalid-config', path + ' exceeds 128 KiB.')
    if (stat.size > 8192 && (path === 'config/bug-triage.json' || path === 'config/extensions.json' || path === 'config/bot.json' || path === 'discord-designer.json')) {
      throw new BotProblem(path.startsWith('config/') ? 'invalid-config' : 'invalid-marker', path + ' exceeds 8192 bytes.')
    }
    return readFileSync(file, 'utf8')
  } catch (error) {
    if (error instanceof BotProblem) throw error
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new BotProblem('read-error', 'Cannot read ' + path + '. Check file type and permissions.', path)
  }
}

function administrationFor(root: URL) {
  const marker = read(root, 'discord-designer.json')
  return marker === undefined ? undefined : parseBotMarker(marker)
}

// The audit can run with a broken module file. Only a valid opt-in makes
// missing thread scenarios and message drafts optional for existing commands.
export function optionalBotFileMissing(error: unknown) {
  if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') return false
  try {
    return !!administrationFor(repoRoot)
  } catch {
    return false
  }
}

export function loadBot(root = repoRoot) {
  const noReport = { moduleStatuses: null, diagnostics: [], warnings: [] }
  let config: BotConfig | undefined
  let stage: Failure = 'invalid-marker'
  try {
    const administration = administrationFor(root)
    if (!administration) return { status: 'not-enabled', ...noReport } as const
    const text = read(root, 'config/bot.json')
    if (text === undefined) throw new BotProblem('missing-config', 'Bot management requires config/bot.json.')
    stage = 'invalid-config'
    const parsed = parseBotConfig(text)
    const source = read(root, 'config/extensions.json')
    let extensions
    try {
      extensions = parseExtensions(source)
    } catch (error) {
      const detail = error instanceof SetupError ? error.message : 'Cannot validate extension settings.'
      throw new BotProblem('invalid-config', 'config/extensions.json · ' + detail)
    }
    const rules = read(root, 'config/bug-triage.json')
    let criteria
    if (rules !== undefined) {
      try {
        criteria = triageCriteria.parse(readJson(rules, 8192, 'Invalid triage settings.'))
      } catch {
        throw new BotProblem('invalid-config', 'config/bug-triage.json · Check the triage thresholds and urgent terms.')
      }
    }
    let panels
    try {
      panels = parseSelfRoles(read(root, 'config/self-roles.json'))
    } catch (error) {
      if (error instanceof BotProblem) throw error
      throw new BotProblem('invalid-config', 'config/self-roles.json · ' +
        (error instanceof SetupError ? error.message : 'Check the notification panels.'))
    }
    config = parsed
    stage = 'invalid-dependency'
    const files = {
      server: read(root, 'config/server.json'),
      community: read(root, 'config/community.json'),
      permissions: read(root, 'config/permissions.json'),
      threads: read(root, 'config/threads.json'),
      messages: read(root, 'config/messages.json'),
    }
    const report = inspectBotDependencies(config, administration, files)
    const failure = report.configurationError
    if (failure) return { status: 'invalid-dependency', config, issue: failure.message, ...report } as const
    let notificationRoles
    let roleReadiness = 'Configure panels in config/self-roles.json.'
    if (extensions.selfRoles || panels.panels.length) {
      roleReadiness = 'Check the saved layout, permission profiles, threads and verification role.'
      try {
        const verificationRoleId = parseCommunity(files.community ?? '').verification?.roleId
        if (verificationRoleId) {
          const threads = files.threads === undefined ? [] : parseThreads(files.threads)
          const settings = { config: panels, verificationRoleId, threads }
          const policy = createSelfRolePolicy({ ...settings, administration,
            layout: parseConfig(files.server ?? ''), permissions: parsePermissions(files.permissions ?? '') })
          notificationRoles = settings
          const choices = panels.panels.flatMap(panel => panel.roles.map(role => policy.inspect(role.roleId)))
          const blocked = choices.filter(choice => !choice.allowed)
          roleReadiness = choices.length ? (choices.length - blocked.length) + ' of ' + choices.length +
            ' eligible · ' + (blocked[0]?.reason ?? 'Review selections in Notification roles.')
            : 'Configure panels in config/self-roles.json.'
        }
      } catch (error) {
        if (!(error instanceof SetupError)) throw error
      }
    }
    let updateStatus
    if (extensions.updates) {
      try {
        updateStatus = updateReadiness({
          layout: parseConfig(files.server ?? ''), permissions: parsePermissions(files.permissions ?? ''),
          threads: files.threads === undefined ? [] : parseThreads(files.threads),
        })
      } catch (error) {
        if (!(error instanceof SetupError)) throw error
        updateStatus = 'Check the saved layout, permission profiles and threads.'
      }
    }
    return { status: 'ready', config, administration, extensions, criteria, notificationRoles, roleReadiness, updateStatus, ...report } as const
  } catch (error) {
    if (config) {
      // The settings parsed, but a failed read prevented a complete inspection.
      const problem = error instanceof BotProblem ? error : undefined
      const issue = problem?.message ?? 'Unable to validate bot dependencies. Check the project files.'
      const diagnostics: BotDiagnostic[] = [{
        code: problem ? 'DEPENDENCY_UNREADABLE' : 'INSPECTION_FAILED', severity: 'error',
        moduleIds: activeBotModuleIds, target: problem?.target ?? 'config', message: issue,
        recommendation: problem ? 'Restore a readable regular file at this path.' : 'Validate project files and retry the offline check.',
      }]
      return { status: problem?.status ?? stage, config, issue, warnings: [], diagnostics,
        moduleStatuses: buildBotModuleStatuses(config, diagnostics) } as const
    }
    if (error instanceof BotProblem) return { status: error.status, config, issue: error.message, ...noReport } as const
    const file = stage === 'invalid-marker' ? 'discord-designer.json' : 'config/bot.json'
    const message = error instanceof SetupError
      ? error.message : 'Unable to validate bot settings. Check the project files.'
    return { status: stage, config, issue: file + ' · ' + message, ...noReport } as const
  }
}

// Only an unmanaged project may fall back to the original exercise behavior.
export function loadBotRuntime(root = repoRoot) {
  return runtimeFromReport(loadBot(root))
}

export function runtimeFromReport(result: ReturnType<typeof loadBot>) {
  if (result.status === 'not-enabled') return undefined
  if (result.status !== 'ready') throw new SetupError(result.issue)
  return { config: result.config, administration: result.administration, extensions: result.extensions,
    ...(result.notificationRoles && { notificationRoles: result.notificationRoles }),
    ...(result.criteria && { criteria: result.criteria }) }
}

export function botCommand(args: string[], root = repoRoot) {
  const json = args.includes('--json')
  if (args.length > 1 || (args.length && !json)) {
    const error = 'Expected bot [--json].'
    return { output: json ? JSON.stringify({ offline: true, error }) : error, exitCode: 1 }
  }
  const result = loadBot(root)
  const { status, moduleStatuses, warnings, diagnostics } = result
  const config = status === 'not-enabled' ? undefined : result.config
  const issues = status === 'ready' || status === 'not-enabled' ? [] : [result.issue]
  const exitCode = status === 'ready' || status === 'not-enabled' ? 0 : status === 'read-error' ? 1 : 2
  if (json) {
    const summary = {
      offline: true, status, version: config?.version ?? null, modules: config?.modules ?? null,
      moduleStatuses, issues, warnings,
      ...(result.status === 'ready' && result.updateStatus && { updateStatus: result.updateStatus }),
      ...(result.status === 'ready' && result.extensions.selfRoles && { roleReadiness: result.roleReadiness }),
      extensions: status === 'ready' ? result.extensions : null,
    }
    return { output: JSON.stringify(summary, null, 2), exitCode }
  }
  const lines = ['Offline bot management · ' + status]
  if (!moduleStatuses) lines.push(...issues.map(issue => 'error · ' + issue))
  for (const { id, enabled, readiness } of moduleStatuses ?? []) {
    lines.push(id + ' · ' + (enabled ? 'Enabled · ' + readiness : 'Disabled'))
  }
  if (result.status === 'ready') {
    for (const [id, enabled] of Object.entries(result.extensions)) {
      if (enabled && id === 'knowledgeBase') lines.push('knowledgeBase · ' + knowledgeAvailability(result.config.modules.tickets))
      else if (enabled && id === 'bugs') lines.push('bugs · ' + bugAvailability(result.extensions.knowledgeBase))
      else if (enabled && id === 'selfRoles') lines.push('selfRoles · ' + result.roleReadiness)
      else if (enabled && id === 'giveaways') lines.push('giveaways · ' + giveawayAvailability(diagnostics))
      else if (enabled && id === 'suggestions') lines.push('suggestions · ' + suggestionAvailability(diagnostics))
      else if (enabled && id === 'updates') lines.push('updates · ' + result.updateStatus)
    }
  }
  for (const item of diagnostics) {
    const scope = item.moduleIds.join(', ') || 'Project'
    lines.push('', item.severity + ' · ' + scope + ' · ' + item.code + ' · ' + item.target, item.message, operatorAdvice(item))
  }
  return { output: lines.join('\n'), exitCode }
}
