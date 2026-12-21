import {
  eligibleModerationTarget, practiceModuleIds, type BotAdministration, type BotDiagnostic,
} from '@reaperdxni/discord-core/bot'
import type { PermissionFixture, PermissionReport } from '@reaperdxni/discord-core/permissions'

type PracticeProfile = {
  id: string, enrolled: boolean, rank: number, protected: boolean, staff: boolean, timedOut: boolean,
  roleIds?: readonly string[],
}

export function practiceProfiles(fixture: PermissionFixture, administration: BotAdministration,
  protectedMembers: ReadonlySet<string>): PracticeProfile[] {
  const hierarchy = fixture.roles.map(role => role.id)
  return fixture.members.map(member => ({
    id: member.id,
    roleIds: member.roleIds.slice(),
    enrolled: member.roleIds.some(id => id === administration.testerRoleId),
    rank: Math.min(hierarchy.length, ...member.roleIds.map(id => hierarchy.indexOf(id))),
    protected: protectedMembers.has(member.id),
    staff: member.roleIds.some(id => administration.staffRoleIds.includes(id)),
    timedOut: !!member.timedOut,
  }))
}

// Match the initial state of the CLI rehearsal. Later casebook timeouts are session-local.
export function practiceParticipants(profiles: ReturnType<typeof practiceProfiles>) {
  const staff = profiles.find(person => person.staff && !person.timedOut)
  const members = profiles.filter(person => !person.staff && !person.timedOut)
  return {
    staff, member: members.at(0),
    target: staff && members.find(person => eligibleModerationTarget(staff, person)),
  }
}

export function practiceDiagnostics(fixture: PermissionFixture, administration: BotAdministration,
  access: { protectedMembers: ReadonlySet<string>, assignments: PermissionReport['assignments'] }) {
  const profiles = practiceProfiles(fixture, administration, access.protectedMembers)
  const { staff, member, target } = practiceParticipants(profiles)
  const diagnostics: BotDiagnostic[] = []
  function missing(code: string, message: string, recommendation: string, moduleIds: BotDiagnostic['moduleIds']) {
    diagnostics.push({ code, message, recommendation, moduleIds, severity: 'error', target: 'config/permissions.json' })
  }
  // A stale staff role already has a configuration error. Fix it before suggesting new profiles.
  if (!staff && administration.staffRoleIds.every(id => fixture.roles.some(role => role.id === id))) {
    missing('PRACTICE_STAFF_MISSING', 'No active sample staff profile is available.',
      'Add a member without a timeout who holds a role listed in administration.staffRoleIds.', practiceModuleIds)
  }
  if (!member) {
    missing('PRACTICE_MEMBER_MISSING', 'No active sample participant is available.',
      'Add a non-staff member without a timeout, for example a sample member with no roles.', practiceModuleIds)
  } else {
    if (staff && !target) {
      missing('MODERATION_TARGET_MISSING', 'The sample moderator has no eligible target.',
        'Add an active non-staff member below the moderator without owner or Administrator access.', ['moderation'])
    }
  }
  return diagnostics
}
