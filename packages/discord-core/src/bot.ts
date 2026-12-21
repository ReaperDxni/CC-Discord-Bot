import { z } from 'zod'
import { SetupError } from './errors.ts'
import { id, readJson, type Config } from './schema.ts'

export const botModuleIds = [
  'welcome', 'verification', 'tickets', 'moderation', 'events', 'polls', 'playtesting',
] as const
export const activeBotModuleIds = botModuleIds.filter(id => id !== 'playtesting')
export type BotModuleId = typeof botModuleIds[number]

const bot = z.strictObject({
  version: z.literal(1),
  modules: z.record(z.enum(botModuleIds), z.boolean()),
})
export type BotConfig = z.infer<typeof bot>

export type BotDiagnostic = {
  code: string
  target: string
  message: string
  recommendation: string
  severity: 'warning' | 'error'
  moduleIds: readonly BotModuleId[]
}

export type BotModuleStatus = {
  id: BotModuleId
  enabled: boolean
  readiness: 'disabled' | 'ready' | 'warning' | 'blocked'
  diagnostics: readonly BotDiagnostic[]
}

export function buildBotModuleStatuses(config: BotConfig, diagnostics: readonly BotDiagnostic[]): BotModuleStatus[] {
  return activeBotModuleIds.map(id => {
    const enabled = config.modules[id]
    const findings = diagnostics.filter(item => item.moduleIds.includes(id))
    let readiness: BotModuleStatus['readiness'] = 'ready'
    if (!enabled) readiness = 'disabled'
    else if (findings.some(item => item.severity === 'error')) readiness = 'blocked'
    else if (findings.length) readiness = 'warning'
    return { id, enabled, readiness, diagnostics: findings }
  })
}

function validateBot(input: unknown): BotConfig {
  const result = bot.safeParse(input)
  if (result.success) return result.data
  const issue = result.error.issues[0]
  if (issue.path[0] === 'version') throw new SetupError('Expected bot configuration version 1.')
  if (issue.code === 'unrecognized_keys') throw new SetupError('Unknown bot configuration field.')
  if (issue.path[0] === 'modules') {
    const key = botModuleIds.find(id => id === issue.path[1])
    if (key) throw new SetupError('Set modules.' + key + ' to true or false.')
    throw new SetupError('Provide all seven bot modules as boolean switches.')
  }
  throw new SetupError('Expected a version 1 bot configuration with modules.')
}

export function parseBotConfig(text: string): BotConfig {
  return validateBot(readJson(text, 8192, 'Bot configuration exceeds 8192 bytes.'))
}

export function serializeBotConfig(config: BotConfig): string {
  return JSON.stringify(validateBot(config), null, 2) + '\n'
}

const administration = z.strictObject({
  staffRoleIds: z.array(id).min(1).max(249),
  testerRoleId: id.optional(),
})
export type BotAdministration = z.infer<typeof administration>

const optIn = z.object({ botManagement: z.boolean().optional() })
const marker = z.strictObject({
  autoLink: z.literal(true),
  botManagement: z.literal(true),
  administration,
})

export function parseBotMarker(text: string): BotAdministration | undefined {
  const input = readJson(text, 8192, 'Designer marker exceeds 8192 bytes.')
  // Projects without bot management keep their own Designer marker conventions.
  const enabled = optIn.safeParse(input)
  if (!enabled.success) throw new SetupError('Expected a marker object with an optional boolean botManagement flag.')
  if (!enabled.data.botManagement) return undefined

  const result = marker.safeParse(input)
  if (!result.success) {
    throw new SetupError('Bot management requires autoLink true and administration with staffRoleIds and an optional testerRoleId. Check IDs and remove unknown fields.')
  }
  const { staffRoleIds, testerRoleId } = result.data.administration
  const roles = new Set(staffRoleIds)
  if (roles.size !== staffRoleIds.length || (testerRoleId && roles.has(testerRoleId))) {
    throw new SetupError('Use distinct staff and tester role IDs in administration.')
  }
  return result.data.administration
}

export const practiceModuleIds = ['tickets', 'moderation', 'events', 'polls'] as const

// Both the casebook and the offline readiness check use the same target restrictions.
export function eligibleModerationTarget(actor: { id: string, rank: number },
  member: { id: string, rank: number, protected: boolean, staff: boolean }) {
  return member.id !== actor.id && !member.staff && !member.protected && actor.rank < member.rank
}

export function inspectBotRoles(layout: Config, options: BotAdministration): BotDiagnostic[] {
  const roles = new Set(layout.roles.map(role => role.id))
  const diagnostics: BotDiagnostic[] = []
  if (options.staffRoleIds.some(id => !roles.has(id))) {
    diagnostics.push({
      code: 'STAFF_ROLE_MISSING', severity: 'error', target: 'administration.staffRoleIds',
      moduleIds: practiceModuleIds,
      message: 'Check administration.staffRoleIds against the roles in config/server.json.',
      recommendation: 'Update discord-designer.json to use existing staff role IDs from the server layout.',
    })
  }
  return diagnostics
}

export function validateBotRoles(layout: Config, options: BotAdministration) {
  const [first] = inspectBotRoles(layout, options)
  if (first) throw new SetupError(first.message)
}

// The V1 Designer rewrites bot.json. Extension settings have their own versioned file.
export const extensionIds = ['knowledgeBase', 'bugs', 'suggestions', 'giveaways', 'selfRoles', 'updates'] as const
export type Extensions = Record<typeof extensionIds[number], boolean>
const extensionFile = z.strictObject({
  version: z.literal(1),
  modules: z.strictObject({
    knowledgeBase: z.boolean().optional(), bugs: z.boolean().optional(), suggestions: z.boolean().optional(),
    giveaways: z.boolean().optional(), selfRoles: z.boolean().optional(), updates: z.boolean().optional(),
  }),
})

export function parseExtensions(source?: string): Extensions {
  const result = extensionFile.safeParse(source === undefined ? { version: 1, modules: {} }
    : readJson(source, 8192, 'Extension configuration exceeds 8192 bytes.', ['version', 'modules', ...extensionIds]))
  if (!result.success) {
    const issue = result.error.issues[0]
    if (issue.path[0] === 'version') throw new SetupError('Expected extension configuration version 1.')
    const key = extensionIds.find(id => id === issue.path[1])
    if (key) throw new SetupError('Set modules.' + key + ' to true or false.')
    if (issue.code === 'unrecognized_keys') throw new SetupError('Unknown extension configuration field.')
    throw new SetupError('Provide an extension configuration object with version and modules.')
  }
  return Object.fromEntries(extensionIds.map(id => [id, result.data.modules[id] ?? false])) as Extensions
}

export class ModuleDisabled extends SetupError {}

export function requireExtensionWrite(settings: Extensions | undefined, id: keyof Extensions) {
  if (!extensionIds.includes(id) || settings?.[id] !== true) {
    throw new ModuleDisabled('The requested module is disabled in config/extensions.json.')
  }
}

// Feature availability is an additional gate. Services still authorize the actor and record.
export function requireModuleWrite(modules: BotConfig['modules'] | undefined, id: BotModuleId) {
  if (id === 'playtesting') throw new ModuleDisabled('The playtesting module is disabled permanently.')
  if (!activeBotModuleIds.includes(id) || (modules && modules[id] !== true)) {
    throw new ModuleDisabled('The ' + id + ' module is disabled in config/bot.json.')
  }
}
