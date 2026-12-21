import { SetupError } from './errors.ts'
import type { Permission, PermissionFixture } from './permission-fixture.ts'
import { createPermissionModel, type Decision } from './permission-model.ts'
import type { Config } from './schema.ts'
import type { ThreadScenario } from './thread-permissions.ts'

export type { ChannelDecisions, Decision } from './permission-model.ts'
export { parseThreads, type ThreadScenario } from './thread-permissions.ts'
export { parsePermissions, type PermissionFixture, type ChannelFlag, type Permission } from './permission-fixture.ts'

type Member = PermissionFixture['members'][number]

export function auditPermissions(layout: Config, input: PermissionFixture, threads: ThreadScenario[] = []) {
  const { fixture, bot, manage, assignments, evaluate } = createPermissionModel(layout, input, threads)
  const members = [bot.member, ...fixture.members].map(evaluate)
  return { hierarchy: fixture.roles.map(role => role.id), manageRoles: manage, assignments, members }
}

export type PermissionReport = ReturnType<typeof auditPermissions>

type AccessChange = {
  scope: 'guild' | 'channel' | 'thread'
  id: string
  permission: Permission | 'ViewThread'
  before: Decision
  after: Decision
  review: boolean
}

// Evaluate the same sample twice. The hypothetical effect remains useful when the
// bot cannot grant the role, for example when reviewing a manual staff assignment.
export function compareRoleAccess(layout: Config, input: PermissionFixture, memberId: string | null, roleId: string,
  threads: ThreadScenario[] = []) {
  const { fixture, targets, assignments, evaluate } = createPermissionModel(layout, input, threads)
  // A null ID represents an unassigned newcomer. Fixture IDs cannot start with @,
  // so this profile never inherits a sample account's exceptions or invitations.
  const member: Member | undefined = memberId === null
    ? { id: '@newcomer', roleIds: [] }
    : fixture.members.find(person => person.id === memberId)
  if (!member) throw new SetupError('Select a sample member other than the bot.')
  const assignment = assignments.find(role => role.roleId === roleId)
  if (!assignment) throw new SetupError('Unknown assignment role ID.')
  const alreadyAssigned = member.roleIds.includes(roleId)
  const before = evaluate(member)
  const after = alreadyAssigned ? before : evaluate({ ...member, roleIds: [...member.roleIds, roleId] })
  const changes: AccessChange[] = []
  function compare(scope: AccessChange['scope'], id: string, old: Partial<Record<AccessChange['permission'], Decision>>,
    next: typeof old, sensitive: boolean) {
    for (const flag of Object.keys(old) as AccessChange['permission'][]) {
      const previous = old[flag]!
      const current = next[flag]!
      if (previous.allowed === current.allowed) continue
      changes.push({ scope, id, permission: flag, before: previous, after: current,
        review: current.allowed && (sensitive || flag === 'ManageThreads') })
    }
  }
  compare('guild', 'server', before.guild, after.guild, true)
  // Both evaluations use the exact same ordered targets and thread lists.
  before.channels.forEach((channel, i) => {
    const next = after.channels[i]
    const restricted = targets[i].category.access !== 'standard'
    compare('channel', channel.channelId, channel.permissions, next.permissions, restricted)
    channel.threads.forEach((thread, j) => {
      compare('thread', thread.id, thread.permissions, next.threads[j].permissions, restricted || thread.visibility === 'private')
    })
  })
  return { memberId, roleId, alreadyAssigned, assignment, changes }
}
