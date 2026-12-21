import { z } from 'zod'
import {
  createSelfRolePolicy, requireExtensionWrite, SetupError,
  type Extensions, type SelfRoleAction, type SelfRoleContext, type SelfRoleOption, type SelfRolePanel,
} from '@reaperdxni/discord-core'
import type { Decision } from '@reaperdxni/discord-core/permissions'

const key = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const timestamp = z.int().nonnegative()
const action = z.enum(['add', 'remove'])
export const selfRoleEvent = z.strictObject({
  type: action, actor: key, roleId: key, revision: z.int().positive(), at: timestamp,
})
export const selfRoleState = z.strictObject({ version: z.literal(1), events: z.array(selfRoleEvent) })
export type SelfRoleEvent = z.infer<typeof selfRoleEvent>
export type SelfRoleState = z.infer<typeof selfRoleState>

export type SelfRoleSelection = {
  revision: number
  roleIds: string[]
  selectedRoleIds: string[]
}
export type SelfRolePreview = SelfRoleSelection & Decision & { roleId: string, action: SelfRoleAction }
export type SelfRoleView = SelfRoleSelection & {
  panels: (Omit<SelfRolePanel, 'roles'> & {
    roles: (SelfRoleOption & Decision & { selected: boolean, preExisting: boolean, action: SelfRoleAction })[]
  })[]
}
export type SelfRoles = {
  current(actor: string): SelfRoleView
  preview(actor: string, roleId: string, action: SelfRoleAction): SelfRolePreview
  add(actor: string, roleId: string, revision: number): SelfRoleEvent
  remove(actor: string, roleId: string, revision: number): SelfRoleEvent
  history(actor: string): SelfRoleEvent[]
}

type Account = { grants: Set<string>, history: SelfRoleEvent[] }

// The trusted fixture contains membership outside this service. Keep notification
// grants separate so even a listed role assigned elsewhere cannot be revoked here.
// Only storage gets the aggregate snapshot. Browser imports replay actor commands.
export function restoreSelfRoles(context: SelfRoleContext, muted: (actor: string) => boolean,
  now: () => number, extensions: Extensions | undefined, state: unknown) {
  createSelfRolePolicy(context)
  const accounts = new Map<string, Account>()
  const events: SelfRoleEvent[] = []

  function profile(actor: string) {
    const matches = context.permissions.members.filter(member => member.id === actor)
    if (!key.safeParse(actor).success || actor === 'bot' || matches.length !== 1) {
      throw new SetupError('Choose a known notification profile.')
    }
    return matches[0]
  }

  // Read the latest roster and policy for every operation, including after a
  // successful preview. Never accept role IDs or permissions from a saved view.
  function prepare(actor: string) {
    const member = profile(actor)
    const account = accounts.get(actor)
    const grants = account?.grants ?? new Set<string>()
    const baseline = new Set(member.roleIds)
    const roleIds = [...member.roleIds, ...[...grants].filter(id => !baseline.has(id))]
    const members = context.permissions.members.map(row => row === member ? { ...row, roleIds } : row)
    const policy = createSelfRolePolicy({ ...context, permissions: { ...context.permissions, members } })
    for (const id of grants) {
      const decision = policy.inspect(id)
      if (!decision.allowed) throw new SetupError('Review the existing notification selection. ' + decision.reason)
    }
    const listed = new Set(context.config.panels.flatMap(panel => panel.roles.map(option => option.roleId)))
    function selection(ids: string[]): SelfRoleSelection {
      return { revision: account?.history.length ?? 0, roleIds: ids, selectedRoleIds: ids.filter(id => listed.has(id)) }
    }
    function check(roleId: string, type: SelfRoleAction, replay = false): Decision {
      if (!replay && extensions?.selfRoles !== true) {
        return { allowed: false, reason: 'Notification role changes are disabled in config/extensions.json.' }
      }
      if (!replay && (member.timedOut || muted(actor))) {
        return { allowed: false, reason: 'This profile is read-only during a timeout.' }
      }
      return policy.check(actor, roleId, type, baseline)
    }
    return { baseline, roleIds, selection, check }
  }

  function apply(event: SelfRoleEvent, replay: boolean) {
    const { actor, type, roleId, revision, at } = event
    const account: Account = accounts.get(actor) ?? { grants: new Set(), history: [] }
    if (revision !== account.history.length + 1) throw new SetupError('Review your latest notification selections first.')
    if (at < (events.at(-1)?.at ?? 0)) throw new SetupError('Check the notification clock.')
    const decision = prepare(actor).check(roleId, type, replay)
    if (!decision.allowed) throw new SetupError(decision.reason)
    if (type === 'add') account.grants.add(roleId)
    else account.grants.delete(roleId)
    account.history.push(event)
    accounts.set(actor, account)
    events.push(event)
  }

  // A later timeout or disabled switch does not invalidate earlier actions.
  // The trusted roster, protected roles and effective permissions still apply.
  const parsed = selfRoleState.safeParse(state)
  if (!parsed.success) throw new SetupError('Invalid notification role history.')
  try {
    for (const event of parsed.data.events) apply(event, true)
  } catch {
    throw new SetupError('Invalid notification role history.')
  }

  function change(actor: string, roleId: string, type: SelfRoleAction, revision: number) {
    requireExtensionWrite(extensions, 'selfRoles')
    if (!Number.isSafeInteger(revision) || revision < 0 || !key.safeParse(roleId).success) {
      throw new SetupError('Check the notification role ID and revision.')
    }
    const at = now()
    if (!timestamp.safeParse(at).success) throw new SetupError('Check the notification clock.')
    const event = { actor, type, roleId, revision: revision + 1, at }
    apply(event, false)
    return { ...event }
  }

  const service: SelfRoles = {
    current(actor) {
      const { baseline, roleIds, selection, check } = prepare(actor)
      const panels = context.config.panels.map(panel => ({
        ...panel,
        roles: panel.roles.map(option => {
          const selected = roleIds.includes(option.roleId)
          const type: SelfRoleAction = selected ? 'remove' : 'add'
          return { ...option, selected, preExisting: baseline.has(option.roleId), action: type, ...check(option.roleId, type) }
        }),
      }))
      return { ...selection(roleIds), panels }
    },
    preview(actor, roleId, type) {
      if (!key.safeParse(roleId).success || !action.safeParse(type).success) {
        throw new SetupError('Choose a notification role and an add or remove action.')
      }
      const { roleIds, selection, check } = prepare(actor)
      const decision = check(roleId, type)
      const proposed = !decision.allowed ? roleIds
        : type === 'add' ? [...roleIds, roleId] : roleIds.filter(id => id !== roleId)
      return { ...selection(proposed), ...decision, roleId, action: type }
    },
    add: (actor, roleId, revision) => change(actor, roleId, 'add', revision),
    remove: (actor, roleId, revision) => change(actor, roleId, 'remove', revision),
    history(actor) {
      profile(actor)
      return structuredClone(accounts.get(actor)?.history ?? [])
    },
  }
  return { service, snapshot: (): SelfRoleState => structuredClone({ version: 1, events }) }
}

export function createSelfRoles(context: SelfRoleContext, muted: (actor: string) => boolean,
  now: () => number, extensions?: Extensions): SelfRoles {
  return restoreSelfRoles(context, muted, now, extensions, { version: 1, events: [] }).service
}
