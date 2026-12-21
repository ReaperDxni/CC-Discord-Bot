// Browser-safe entry point. Discord transport and confirmations live under ./live.
export { schema, v1Schema, parseConfig, readJson, serialize, type Channel, type Category, type Config } from './schema.ts'
export { compare, type Snapshot } from './compare.ts'
export { SetupError } from './errors.ts'
export { accessFor, matrix, simulate, simulationPreview } from './simulator.ts'
export { assertLiveCompatible, liveBlocker } from './compatibility.ts'
export { parseSnapshot, serializeSnapshot, snapshotByteLimit } from './snapshot.ts'
export { planChanges, rehearse, type OfflinePlan, type OfflineChange } from './reconcile.ts'
export {
  activeBotModuleIds, ModuleDisabled, requireModuleWrite, requireExtensionWrite, parseExtensions, extensionIds, type Extensions,
  botModuleIds, buildBotModuleStatuses, parseBotConfig, parseBotMarker, serializeBotConfig, validateBotRoles,
  type BotAdministration, type BotConfig, type BotDiagnostic, type BotModuleId, type BotModuleStatus,
} from './bot.ts'
export {
  createSelfRolePolicy, parseSelfRoles, selfRolesSchema,
  type SelfRoleAction, type SelfRoleContext, type SelfRoleOption, type SelfRolePanel, type SelfRolePolicy, type SelfRolesConfig,
} from './self-roles.ts'
