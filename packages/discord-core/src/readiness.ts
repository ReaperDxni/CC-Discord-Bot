import { z } from 'zod'
import { activeBotModuleIds, botModuleIds, practiceModuleIds, type BotAdministration, type BotConfig, type BotModuleId } from './bot.ts'
import { SetupError } from './errors.ts'
import { reviewBindings, snowflake, validateObservation, type Bindings } from './observation.ts'
import { permissionsForBot, type ReadinessSource } from './readiness-permissions.ts'
import { id, readJson, resource, type Config } from './schema.ts'

export type { ReadinessSource } from './readiness-permissions.ts'

const channelPermissions = [
  'ViewChannel', 'ReadMessageHistory', 'SendMessages', 'SendMessagesInThreads', 'EmbedLinks',
  'AttachFiles', 'AddReactions', 'ManageMessages', 'CreatePublicThreads', 'CreatePrivateThreads', 'ManageThreads',
] as const
export type DraftRequirement = {
  draftId: string
  resourceId: string
  permissions: readonly typeof channelPermissions[number][]
}
export type ReadinessRequirement = { moduleId: BotModuleId, resourceId: string } & (
  | { kind: 'channel', permissions: readonly typeof channelPermissions[number][] }
  | { kind: 'assignRole' }
)

const remedies = {
  passed: '',
  wrongGuild: 'Select reviewed bindings for the captured server.',
  missingBinding: 'Review and bind this resource to a Discord ID.',
  duplicateBinding: 'Keep one unique Discord ID per resource and one resource per Discord ID.',
  managedRole: 'Select an unmanaged role and review its binding.',
  incompatibleBinding: 'Check the destination type and bind a compatible resource.',
  staleBinding: 'Refresh the capture and review the missing resource on both sides.',
  missingPermission: 'Review the required bot permission and applicable channel overrides.',
  hierarchy: 'Review role order. The bot must rank strictly above the role it assigns.',
  unverified: 'No destination was supplied. Review the module configuration before relying on delivery.',
  threadUnverified: 'Verify thread membership, locks and archive state separately.',
} as const
type Code = keyof typeof remedies
function guidance(requirement: string, code: Code) {
  if (code === 'missingPermission' && (requirement === 'ManageRoles' || requirement === 'ModerateMembers')) {
    return 'Review the bot’s server permissions and assigned roles.'
  }
  if (code === 'missingPermission' && requirement === 'ViewChannel') {
    return 'The bot cannot see this channel. Review its roles and channel overrides.'
  }
  return remedies[code]
}

const check = z.strictObject({
  target: id,
  requirement: z.enum([...channelPermissions, 'ManageRoles', 'RoleHierarchy', 'StaffRole', 'ModerateMembers', 'Destination', 'ThreadAccess', 'Binding']),
  code: z.enum(Object.keys(remedies) as Code[]),
  remediation: z.string().max(160),
}).refine(({ requirement, remediation, code }) => {
  if (remediation !== guidance(requirement, code)) return false
  if (requirement === 'Destination') return code === 'unverified'
  if (requirement === 'ThreadAccess') return code === 'threadUnverified'
  if (code === 'unverified') return channelPermissions.some(flag => flag === requirement)
  if (code === 'threadUnverified') return false
  if (requirement === 'ManageRoles' || requirement === 'ModerateMembers') {
    return code === 'passed' || code === 'missingPermission'
  }
  if (code === 'hierarchy') return requirement === 'RoleHierarchy'
  return code !== 'missingPermission' || channelPermissions.some(flag => flag === requirement)
})
type Check = z.infer<typeof check>
function finding(target: string, requirement: Check['requirement'], code: Code): Check {
  return { target, requirement, code, remediation: guidance(requirement, code) }
}

function status(checks: Check[]) {
  if (!checks.length) return 'disabled'
  if (checks.some(row => !['passed', 'unverified', 'threadUnverified'].includes(row.code))) return 'blocked'
  return checks.some(row => row.code !== 'passed') ? 'unverified' : 'ready'
}

function noDestination(moduleId: BotModuleId): Check[] {
  if (moduleId === 'moderation') return []
  if (moduleId === 'tickets' || moduleId === 'events' || moduleId === 'polls') {
    const rows = [finding(moduleId, 'ViewChannel', 'unverified'), finding(moduleId, 'SendMessages', 'unverified')]
    if (moduleId === 'tickets') rows.push(finding(moduleId, 'ReadMessageHistory', 'unverified'))
    return rows
  }
  return [finding(moduleId, 'Destination', 'unverified')]
}

function completeCapabilities(checks: Check[], moduleId?: BotModuleId) {
  const capabilities = checks.filter(row => row.requirement !== 'StaffRole' && row.requirement !== 'ModerateMembers')
  if (!capabilities.length || capabilities.some(row => row.code === 'unverified')) {
    if (!moduleId) return false
    const expected = noDestination(moduleId)
    return expected.length === capabilities.length && expected.every(item => capabilities.some(row =>
      row.target === item.target && row.requirement === item.requirement && row.code === item.code))
  }

  // Each assignment needs its own guild permission and target-specific hierarchy check.
  const assignments = new Map<string, number>()
  const channels = new Map<string, Map<Check['requirement'], Code>>()
  for (const { target, requirement, code } of capabilities) {
    if (requirement === 'ManageRoles' || requirement === 'RoleHierarchy') {
      const delta = requirement === 'ManageRoles' ? 1 : -1
      assignments.set(target, (assignments.get(target) ?? 0) + delta)
    } else {
      const flags = channels.get(target) ?? new Map<Check['requirement'], Code>()
      flags.set(requirement, code)
      channels.set(target, flags)
    }
  }
  // Removing both assignment rows must not turn a rules-channel check into a successful verification.
  if ((moduleId === 'verification' || moduleId === 'playtesting') && !assignments.size) return false
  if ([...assignments.values()].some(balance => balance !== 0)) return false
  if ((!moduleId || moduleId === 'welcome') && !capabilities.some(row =>
    row.requirement === 'SendMessages' || row.requirement === 'SendMessagesInThreads')) return false
  for (const flags of channels.values()) {
    const view = flags.get('ViewChannel')
    if (!view) return false
    if (moduleId === 'verification' && (!flags.has('ReadMessageHistory') || !flags.has('SendMessages'))) return false
    const thread = flags.has('SendMessagesInThreads')
    if (!thread && !flags.has('SendMessages') && (flags.has('EmbedLinks') || flags.has('AttachFiles'))) return false
    if (view === 'passed' || view === 'missingPermission') {
      if (thread !== flags.has('ThreadAccess')) return false
      if (view === 'missingPermission' && [...flags.values()].includes('passed')) return false
    } else if ([...flags.values()].some(code => code !== view)) return false
  }
  return true
}

// Historical V1 captures include a seventh module with mandatory staff checks.
const capturedPracticeIds = [...practiceModuleIds, 'playtesting'] as const
const moduleReport = z.strictObject({
  id: z.enum(botModuleIds), enabled: z.boolean(),
  status: z.enum(['ready', 'disabled', 'blocked', 'unverified']),
  checks: z.array(check).max(2048),
}).refine(item => item.enabled === Boolean(item.checks.length) && item.status === status(item.checks)
  && (!item.enabled || completeCapabilities(item.checks, item.id))
  && item.checks.every(row => row.requirement !== 'Binding')
  && item.checks.some(row => row.requirement === 'StaffRole') === (item.enabled && capturedPracticeIds.some(id => item.id === id))
  && item.checks.some(row => row.requirement === 'ModerateMembers') === (item.enabled && item.id === 'moderation'))
const draftReport = z.strictObject({
  id, status: z.enum(['ready', 'blocked', 'unverified']),
  checks: z.array(check).min(1).max(12),
}).refine(item => item.status === status(item.checks) && completeCapabilities(item.checks) && item.checks.every(row =>
  row.target === item.checks[0].target && (row.requirement === 'ThreadAccess'
    || channelPermissions.some(flag => flag === row.requirement))))
const report = z.strictObject({
  version: z.literal(1), kind: z.literal('discord-readiness'),
  guildId: snowflake, name: resource.name, capturedAt: z.iso.datetime(),
  bot: z.strictObject({ id: snowflake, username: resource.name }),
  bindingBlockers: z.array(check).max(749).refine(rows => rows.every(row => row.requirement === 'Binding' &&
    ['wrongGuild', 'duplicateBinding', 'managedRole', 'incompatibleBinding', 'staleBinding'].includes(row.code))),
  drafts: z.array(draftReport).max(100).refine(rows => new Set(rows.map(row => row.id)).size === rows.length),
  modules: z.array(moduleReport).refine(rows => [activeBotModuleIds, botModuleIds].some(ids =>
    rows.length === ids.length && rows.every((row, i) => row.id === ids[i]))),
}).refine(({ guildId, bindingBlockers, modules, drafts }) => {
  const blockers = new Map(bindingBlockers.map(row => [row.target, row.code]))
  if (blockers.size !== bindingBlockers.length) return false
  const wrongGuild = bindingBlockers.some(row => row.code === 'wrongGuild')
  if (wrongGuild && bindingBlockers.some(row => row.code !== 'wrongGuild')) return false

  const outcomes = new Map<string, Code>()
  const bindings = new Map<string, { kind: 'role' | 'channel', missing: boolean }>()
  for (const { checks } of [...modules, ...drafts]) {
    for (const { target, requirement, code } of checks) {
      if (code === 'unverified') continue
      // Guild grants can pass even when a role binding fails. Only the hierarchy depends on that link.
      const guildGrant = requirement === 'ManageRoles' || requirement === 'ModerateMembers'
      if (requirement === 'ModerateMembers' && target !== guildId) return false
      if (!guildGrant) {
        // A configuration ID identifies one resource across all modules and drafts.
        const kind = requirement === 'RoleHierarchy' || requirement === 'StaffRole' ? 'role' : 'channel'
        const missing = code === 'missingBinding'
        const prior = bindings.get(target)
        if (prior && (prior.kind !== kind || prior.missing !== missing)) return false
        bindings.set(target, { kind, missing })
        const problem = wrongGuild ? 'wrongGuild' : blockers.get(target)
        if (problem && problem !== code) return false
        if (!problem && ['wrongGuild', 'duplicateBinding', 'managedRole', 'staleBinding'].includes(code)) return false
      }
      const key = guildGrant ? requirement : target + '/' + requirement
      if (outcomes.has(key) && outcomes.get(key) !== code) return false
      outcomes.set(key, code)
    }
  }
  return true
})
export type ReadinessReport = z.infer<typeof report>

function validateReport(input: unknown): ReadinessReport {
  const result = report.safeParse(input)
  if (!result.success) throw new SetupError('Expected a valid version 1 Discord readiness report.')
  return result.data
}

export function parseReadinessReport(text: string) {
  return validateReport(readJson(text, 6_000_000, 'Readiness report exceeds 6 MB.'))
}

export function serializeReadinessReport(value: ReadinessReport) {
  return JSON.stringify(validateReport(value), null, 2) + '\n'
}

export function evaluateReadiness(config: Config, bot: BotConfig, administration: BotAdministration,
  bindings: Bindings, source: ReadinessSource, requirements: readonly ReadinessRequirement[],
  drafts: readonly DraftRequirement[] = []): ReadinessReport {
  const observation = validateObservation(source.observation)
  const { guildId, name, capturedAt, state } = observation
  const access = permissionsForBot({ ...source, observation })
  const { resolved, problems, wrongGuild } = reviewBindings(config, observation, bindings)
  const bindingBlockers = Array.from(problems, ([target, code]) => finding(target, 'Binding', code))
  if (wrongGuild && !bindingBlockers.length) bindingBlockers.push(finding(guildId, 'Binding', 'wrongGuild'))

  function resolve(target: string, role: boolean) {
    const actual = resolved.get(target)
    if (!actual) {
      const code = wrongGuild ? 'wrongGuild' : problems.get(target) ?? 'missingBinding'
      return { code } as const
    }
    const compatible = role ? actual.kind === 'role' : ['text', 'announcement', 'forum'].includes(actual.kind)
    return compatible ? { actual } as const : { code: 'incompatibleBinding' } as const
  }

  function channelChecks(target: string, required: DraftRequirement['permissions']) {
    const checks: Check[] = []
    const permissions = new Set<typeof channelPermissions[number]>(['ViewChannel', ...required])
    const thread = permissions.has('SendMessagesInThreads')
    if (!thread && (permissions.has('EmbedLinks') || permissions.has('AttachFiles'))) permissions.add('SendMessages')
    const { actual, code } = resolve(target, false)
    if (!actual) {
      for (const flag of permissions) checks.push(finding(target, flag, code))
      return checks
    }
    const mask = access.channelMask(state.channels.find(channel => channel.id === actual.id)!)
    for (const flag of permissions) {
      const incompatible = flag === 'CreatePrivateThreads' && actual.kind !== 'text'
        || flag === 'CreatePublicThreads' && actual.kind === 'forum'
      checks.push(finding(target, flag, incompatible ? 'incompatibleBinding'
        : access.has(flag, mask) && access.has('ViewChannel', mask) ? 'passed' : 'missingPermission'))
    }
    if (thread) checks.push(finding(target, 'ThreadAccess', 'threadUnverified'))
    return checks
  }

  function inspect(moduleId: BotModuleId): Check[] {
    const checks: Check[] = []
    if (practiceModuleIds.some(key => key === moduleId)) {
      for (const target of administration.staffRoleIds) {
        checks.push(finding(target, 'StaffRole', resolve(target, true).code ?? 'passed'))
      }
    }
    if (moduleId === 'moderation') {
      checks.push(finding(guildId, 'ModerateMembers', access.has('ModerateMembers') ? 'passed' : 'missingPermission'))
    }
    const destinations = requirements.filter(item => item.moduleId === moduleId)
    if (!destinations.length) checks.push(...noDestination(moduleId))
    for (const destination of destinations) {
      const target = destination.resourceId
      if (destination.kind === 'assignRole') {
        checks.push(finding(target, 'ManageRoles', access.has('ManageRoles') ? 'passed' : 'missingPermission'))
        const role = resolve(target, true)
        checks.push(finding(target, 'RoleHierarchy', role.code ?? (access.above(role.actual.id) ? 'passed' : 'hierarchy')))
        continue
      }
      checks.push(...channelChecks(target, destination.permissions))
    }
    return checks
  }

  return validateReport({
    version: 1, kind: 'discord-readiness', guildId, name, capturedAt,
    bot: { id: source.bot.id, username: source.bot.username }, bindingBlockers,
    drafts: drafts.map(({ draftId, resourceId, permissions }) => {
      const checks = channelChecks(resourceId, permissions)
      return { id: draftId, status: status(checks), checks }
    }),
    modules: activeBotModuleIds.map(id => {
      const enabled = bot.modules[id]
      const checks = enabled ? inspect(id) : []
      return { id, enabled, status: status(checks), checks }
    }),
  })
}
