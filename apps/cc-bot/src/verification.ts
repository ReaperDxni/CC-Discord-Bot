import { auditServer } from '@reaperdxni/discord-community/bot'
import type { Community } from '@reaperdxni/discord-community'
import type { Config } from '@reaperdxni/discord-core'
import type { PermissionFixture, ThreadScenario } from '@reaperdxni/discord-core/permissions'

export type VerificationAccess = { fixture: PermissionFixture, threads: ThreadScenario[] }

// Only the rules channel and verification role affect this simulation.
// A draft may have different IDs from the saved permission and thread samples.
export function verificationBlocker(layout: Config, settings: Community, access: VerificationAccess) {
  const rule = settings.verification
  if (!rule) return
  const { findings } = auditServer(layout, settings, access.fixture, access.threads)
  const issue = findings.find(row => row.code.startsWith('VERIFICATION_') && row.target === rule.roleId)
    ?? findings.find(row => row.code === 'ONBOARDING_CHANNEL_UNAVAILABLE' && row.target === rule.rulesChannelId)
  if (issue) return issue.message.replace(/\.?$/, '.') + ' ' + issue.recommendation
}
