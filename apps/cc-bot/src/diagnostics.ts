import type { BotDiagnostic } from '@reaperdxni/discord-core'

// Keep V1 exchange data unchanged when adding operator guidance.
export function operatorAdvice(item: Pick<BotDiagnostic, 'code' | 'recommendation'>) {
  if (item.code === 'WELCOME_SEND_BLOCKED' || item.code === 'MESSAGE_SEND_BLOCKED') {
    return item.recommendation + ' Check simulated category and channel overwrites. Restricted posting can be intentional.'
  }
  return item.recommendation
}

export function bugAvailability(knowledge: boolean) {
  return 'Enabled · Offline triage · ' + (knowledge ? 'Article suggestions available' : 'Enable knowledgeBase for article suggestions')
}

export function knowledgeAvailability(tickets: boolean | undefined) {
  const management = 'Enabled · Offline article management'
  if (tickets === undefined) return management + ' · Ticket assistance unchecked'
  return management + (tickets ? ' and ticket assistance' : ' · Ticket assistance unavailable because tickets are disabled')
}

export function suggestionAvailability(diagnostics: readonly BotDiagnostic[]) {
  return profileAdvice(diagnostics) ?? 'Enabled · Offline moderation and voting'
}

export function giveawayAvailability(diagnostics: readonly BotDiagnostic[]) {
  return profileAdvice(diagnostics) ?? 'Enabled · Offline giveaways with staff activation and secure draws'
}

function profileAdvice(diagnostics: readonly BotDiagnostic[]) {
  const missing = diagnostics.filter(item => item.code === 'PRACTICE_STAFF_MISSING' || item.code === 'PRACTICE_MEMBER_MISSING')
  return missing.length ? 'Check sample profiles · ' + missing.map(item => item.recommendation).join(' ')
    : undefined
}
