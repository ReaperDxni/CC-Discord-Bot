import type { BotDiagnostic, BotModuleId } from '@reaperdxni/discord-core/bot'
import { onboardingChannels, type Community } from './index.ts'

type DeliveryWarning = Pick<BotDiagnostic, 'code' | 'target' | 'message' | 'recommendation'>

export function botPermissionDiagnostics(community: Community, warnings: readonly DeliveryWarning[]) {
  // Resolve welcome separately so a rules channel may belong to either or both modules.
  const welcome = new Set(onboardingChannels({ version: community.version, welcome: community.welcome }))
  return warnings.map(({ code, target, message, recommendation }) => {
    const moduleIds: BotModuleId[] = []
    if (code.startsWith('WELCOME_')) moduleIds.push('welcome')
    else if (code.startsWith('VERIFICATION_')) moduleIds.push('verification')
    else if (code.startsWith('ONBOARDING_')) {
      if (welcome.has(target)) moduleIds.push('welcome')
      if (community.verification?.rulesChannelId === target) moduleIds.push('verification')
    }
    return { code, target, message, recommendation, severity: 'warning' as const, moduleIds }
  })
}
