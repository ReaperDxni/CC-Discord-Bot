import { z } from 'zod'
import type { BotAdministration } from './bot.ts'
import { SetupError } from './errors.ts'
import { createPermissionModel, type Decision } from './permission-model.ts'
import type { PermissionFixture, ThreadScenario } from './permissions.ts'
import { id, readJson, resource, type Config } from './schema.ts'

// Each option explicitly allows one stable layout ID. Group IDs span panels.
const panel = z.strictObject({
  id,
  title: resource.name,
  maxSelections: z.int().min(1).max(249),
  roles: z.array(z.strictObject({
    roleId: id,
    description: z.string().trim().min(1).max(300).regex(/^[^\p{Cc}\p{Cs}]+$/u),
    exclusiveGroup: id.optional(),
  })).min(1).max(249),
})

export const selfRolesSchema = z.strictObject({
  version: z.literal(1),
  panels: z.array(panel).max(249),
}).superRefine(({ panels }, ctx) => {
  const ids = new Set<string>()
  const roles = new Set<string>()
  panels.forEach((item, i) => {
    const path = ['panels', i]
    if (ids.has(item.id)) ctx.addIssue({ code: 'custom', path: [...path, 'id'], message: 'Duplicate panel ID.' })
    ids.add(item.id)
    if (item.maxSelections > item.roles.length) {
      ctx.addIssue({ code: 'custom', path: [...path, 'maxSelections'], message: 'Limit exceeds the number of options.' })
    }
    item.roles.forEach(({ roleId }, j) => {
      if (roles.has(roleId)) ctx.addIssue({ code: 'custom', path: [...path, 'roles', j, 'roleId'],
        message: 'List each role ID only once across all panels.' })
      roles.add(roleId)
    })
  })
  if (roles.size > 249) ctx.addIssue({ code: 'custom', path: ['panels'], message: 'Use at most 249 roles in total.' })
})

export type SelfRolesConfig = z.infer<typeof selfRolesSchema>
export type SelfRolePanel = SelfRolesConfig['panels'][number]
export type SelfRoleOption = SelfRolePanel['roles'][number]
export type SelfRoleAction = 'add' | 'remove'
export type SelfRoleContext = {
  config: SelfRolesConfig
  layout: Config
  permissions: PermissionFixture
  threads?: ThreadScenario[]
  administration: BotAdministration
  verificationRoleId: string
}

function validate(input: unknown): SelfRolesConfig {
  const parsed = selfRolesSchema.safeParse(input)
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]
  const path = issue.path.join('.') || 'root'
  const reason = issue.code === 'custom' ? issue.message : 'Check version 1 fields, IDs, descriptions and selection limits.'
  throw new SetupError('Invalid notification panels at ' + path + '. ' + reason)
}

export function parseSelfRoles(source?: string): SelfRolesConfig {
  return validate(source === undefined ? { version: 1, panels: [] }
    : readJson(source, 131072, 'Notification panels exceed 128 KiB.'))
}

function deny(reason: string): Decision {
  return { allowed: false, reason }
}

type Access = ReturnType<ReturnType<typeof createPermissionModel>['evaluate']>

// Both profiles use the same validated channel and thread order. Compare
// decisions, not the reasons, since multiple roles can grant the same flag.
function changedAccess(before: Access, after: Access): Decision | undefined {
  type Flags = Record<string, Decision>
  function change(scope: string, previous: Flags, next: Flags) {
    const flag = Object.keys(previous).find(key => previous[key].allowed !== next[key].allowed)
    if (flag) return deny('This change would ' + (next[flag].allowed ? 'grant ' : 'remove ') + flag +
      ' at the ' + scope + ' level. Choose a notification role without access rules.')
  }
  const guild = change('server', before.guild, after.guild)
  if (guild) return guild
  for (const [i, channel] of before.channels.entries()) {
    const proposed = after.channels[i]
    for (const [j, thread] of channel.threads.entries()) {
      const difference = change('thread', thread.permissions, proposed.threads[j].permissions)
      if (difference) return difference
    }
    const difference = change('channel', channel.permissions, proposed.permissions)
    if (difference) return difference
  }
}

// Bind a snapshot of the trusted roster. Rebuild with current memberships before
// committing a change. The caller enforces the extension switch and actor identity.
export function createSelfRolePolicy(context: SelfRoleContext) {
  const { layout, permissions, threads = [], administration, verificationRoleId } = context
  const { panels } = validate(context.config)
  const { fixture, assignments, evaluate } = createPermissionModel(layout, permissions, threads)
  const roles = new Set(layout.roles.map(role => role.id))
  if (!roles.has(verificationRoleId)) throw new SetupError('Check the verification role ID against the layout.')
  if (!Array.isArray(administration?.staffRoleIds) || !administration.staffRoleIds.length
    || administration.staffRoleIds.some(roleId => !roles.has(roleId))) {
    throw new SetupError('Check the staff role IDs against the layout.')
  }
  const protectedIds = new Set([...administration.staffRoleIds, administration.testerRoleId, verificationRoleId])
  const restricted = new Set(layout.categories.filter(category => category.access !== 'standard').flatMap(c => c.roles))
  const options = new Set<string>()
  const groups = new Map<string, string[]>()
  for (const panel of panels) {
    for (const { roleId, exclusiveGroup } of panel.roles) {
      options.add(roleId)
      if (!exclusiveGroup) continue
      const ids = groups.get(exclusiveGroup) ?? []
      ids.push(roleId)
      groups.set(exclusiveGroup, ids)
    }
  }

  function inspect(roleId: string): Decision {
    if (!options.has(roleId)) return deny('Choose a role explicitly listed on a notification panel.')
    if (!roles.has(roleId)) return deny('Unknown notification role. Check its ID against the layout.')
    if (protectedIds.has(roleId)) return deny('Choose a role separate from staff, tester and verification roles.')
    const assignment = assignments.find(item => item.roleId === roleId)!
    if (!assignment.allowed) return deny(assignment.reason + '. Check the simulated bot hierarchy and ManageRoles.')

    // A matching grant, individual override, timeout or owner bypass can mask
    // an unsafe rule even when the effective permissions do not change.
    const role = fixture.roles.find(item => item.id === roleId)!
    if (role.permissions.length) return deny('Choose a role without server grants such as ' + role.permissions[0] + '.')
    if (restricted.has(roleId)) return deny('Choose a role outside private and restricted posting rules.')
    if (fixture.overwrites.some(row => row.roleId === roleId && (row.allow.length || row.deny.length))) {
      return deny('Choose a role without channel permission overrides, including thread permissions.')
    }
    return { allowed: true, reason: 'Listed notification role with no access rules.' }
  }

  // The service supplies the member's external grants separately from their
  // combined membership. Only a self-managed choice can free a slot.
  function check(memberId: string, roleId: string, action: SelfRoleAction, external?: ReadonlySet<string>): Decision {
    const member = fixture.members.find(item => item.id === memberId)
    if (!member) return deny('Select a known member profile other than the bot.')
    if (action !== 'add' && action !== 'remove') return deny('Choose add or remove.')
    if (!options.has(roleId) || !roles.has(roleId)) return inspect(roleId)
    const current = new Set(member.roleIds)
    if (action === 'add' && current.has(roleId)) return deny('This role is already selected. Refresh your selections.')
    if (action === 'remove' && !current.has(roleId)) return deny('This role is not selected. Refresh your selections.')
    if (action === 'add') current.add(roleId)
    else current.delete(roleId)
    const impact = changedAccess(evaluate(member), evaluate({ ...member, roleIds: [...current] }))
    if (impact) return impact
    const safety = inspect(roleId)
    if (!safety.allowed) return safety
    if (action === 'remove' && external?.has(roleId)) {
      return deny('This role was assigned outside notification preferences. Ask staff for help.')
    }

    // Test the whole proposed membership, including conflicts caused by a
    // changed panel or roster. Only suggest removals that can resolve them.
    if (action === 'add') {
      const fixed = (id: string) => id === roleId || external?.has(id)
      for (const group of groups.values()) {
        const selected = group.filter(id => current.has(id))
        if (selected.length <= 1) continue
        if (selected.filter(fixed).length > 1) {
          return deny('This exclusive group includes a role assigned elsewhere. Ask staff for help.')
        }
        return deny(selected.includes(roleId) ? 'Remove the other selection in this exclusive group first.'
          : 'Remove a selection you added to resolve the existing exclusive group conflict.')
      }
      for (const panel of panels) {
        const selected = panel.roles.filter(item => current.has(item.roleId))
        if (selected.length <= panel.maxSelections) continue
        const limit = 'Selection limit reached (' + panel.maxSelections + '). '
        if (selected.filter(item => fixed(item.roleId)).length > panel.maxSelections) {
          return deny(limit + 'Roles assigned elsewhere fill the panel. Ask staff for help.')
        }
        return deny(limit + (selected.some(item => item.roleId === roleId)
          ? 'Remove a selection you added to this panel first.'
          : 'Remove a selection you added to the panel above its limit.'))
      }
    }
    return { allowed: true, reason: 'Notification selection can change without affecting access.' }
  }
  return { inspect, check }
}

export type SelfRolePolicy = ReturnType<typeof createSelfRolePolicy>
