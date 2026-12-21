import { SetupError, type BotConfig } from '@reaperdxni/discord-core'
import {
  defaultProtectionConfig, parseProtectionConfig, simulateProtection,
  type ProtectionConfig, type ProtectionEvent, type ProtectionFinding, type ProtectionReport,
} from '@reaperdxni/discord-moderation'
import type { createPractice } from './practice.ts'
import { requireModule } from './practice-session.ts'

export const protectionScenarios = [
  { id: 'normal', name: 'Normal conversation' },
  { id: 'flood', name: 'Message flood' },
  { id: 'repeat', name: 'Repeated content' },
  { id: 'mentions', name: 'Excessive mentions' },
  { id: 'links', name: 'Suspicious link' },
  { id: 'joins', name: 'Sudden joins' },
  { id: 'expired', name: 'Expired repeat window' },
  { id: 'exempt', name: 'Exempt member activity' },
] as const

export type ProtectionScenario = typeof protectionScenarios[number]['id']
export type ProtectionPreview = {
  scenario: ProtectionScenario
  activity: Pick<ProtectionEvent, 'type' | 'memberId'>[]
  baseline: ProtectionReport
  edited: ProtectionReport
  // Indexed by edited finding. Join reviews always require a deliberate choice.
  reviewTargets: string[][]
}

type Practice = Pick<ReturnType<typeof createPractice>, 'cases' | 'profiles' | 'progress'>

function sequence(scenario: ProtectionScenario, participants: string[]): ProtectionEvent[] {
  const [first, second = first] = participants
  const message = (at: number, content: string, memberId = first): ProtectionEvent =>
    ({ type: 'message', at, memberId, content })
  switch (scenario) {
    case 'normal': return [message(0, 'Anyone playing today?'), message(5, 'After lunch!', second), message(10, 'See you then.')]
    case 'flood':
    case 'exempt': return ['Ready', 'Set', 'Go', 'Almost', 'Done'].map((text, i) => message(i, text))
    case 'repeat': return [message(0, 'Try again'), message(7, 'TRY   AGAIN'), message(14, 'try again')]
    case 'mentions': return [message(0, '<@1> <@2> <@3>'), message(4, '<@4> <@5>')]
    case 'links': return [message(0, 'https://offer.blocked.example/sample')]
    case 'joins': return participants.slice(0, 5).map((memberId, at) => ({ type: 'join', memberId, at }))
    case 'expired': return [0, 15, 30].map(at => message(at, 'Next round'))
    default: throw new SetupError('Choose a protection scenario.')
  }
}

function reviewReason(finding: ProtectionFinding) {
  const context = finding.ruleId === 'joins'
    ? 'Server-wide join activity. Review participation only. No individual fault established.'
    : 'Review simulated activity.'
  return context + ' At +' + finding.at + 's · ' + finding.explanation
}

export function createProtectionExercise(practice: Practice, modules: BotConfig['modules'] | undefined) {
  const { cases, profiles, progress } = practice
  function evaluate(actor: string, scenario: ProtectionScenario, draft: ProtectionConfig): ProtectionPreview {
    requireModule(modules, 'moderation')
    const eligible = cases.targets(actor)
    if (!eligible.length) throw new SetupError('Choose staff with an eligible sample member.')
    // Other profiles can contribute to the server count but cannot become review targets.
    const participants = [...eligible, ...profiles.map(p => p.id).filter(id => id !== actor && !eligible.includes(id))]
    const events = sequence(scenario, scenario === 'joins' ? participants : eligible)
    function rules(input: ProtectionConfig) {
      const config = parseProtectionConfig(input)
      if (scenario === 'exempt' && !config.exemptMemberIds.includes(eligible[0]))
        config.exemptMemberIds.push(eligible[0])
      return config
    }
    const config = rules(draft)
    const baseline = simulateProtection(rules(defaultProtectionConfig), events)
    const edited = simulateProtection(config, events)
    const reviewTargets = edited.findings.map(finding => {
      if (finding.ruleId !== 'joins') return [events[finding.eventIndex].memberId]
      return events.slice(0, finding.eventIndex + 1)
        .filter(e => e.at > finding.at - finding.windowSeconds && eligible.includes(e.memberId)
          && !config.exemptMemberIds.includes(e.memberId))
        .map(e => e.memberId)
    })
    const activity = events.map(({ type, memberId }) => ({ type, memberId }))
    return { scenario, activity, baseline, edited, reviewTargets }
  }

  type Selection = {
    actor: string, scenario: ProtectionScenario, draft: ProtectionConfig, snapshot: string,
    count: number, preview: ProtectionPreview, findings: ProtectionFinding[],
  }
  let current: Selection | undefined

  function preview(actor: string, scenario: ProtectionScenario, draft = defaultProtectionConfig) {
    current = undefined
    const result = evaluate(actor, scenario, draft)
    current = {
      actor, scenario, draft, snapshot: JSON.stringify(parseProtectionConfig(draft)),
      count: progress.count, preview: result, findings: [...result.edited.findings],
    }
    return result
  }

  function openReview(actor: string, finding: ProtectionFinding, target?: string) {
    const stale = 'Run a new preview and select a current finding.'
    if (!current || current.actor !== actor || current.count !== progress.count) throw new SetupError(stale)
    const index = current.findings.indexOf(finding)
    if (index < 0 || current.snapshot !== JSON.stringify(parseProtectionConfig(current.draft)))
      throw new SetupError(stale)
    const verified = evaluate(actor, current.scenario, current.draft)
    const match = verified.edited.findings[index]
    if (!match || JSON.stringify(current.preview) !== JSON.stringify(verified)) throw new SetupError(stale)
    const options = verified.reviewTargets[index]
    const member = target === undefined && match.ruleId !== 'joins' ? options[0] : target
    if (!member || !options.includes(member)) throw new SetupError('Choose an eligible participant for review.')
    // Keep the reference in the existing replayable report, independent of rule settings and wording.
    const reference = `[Protection ${verified.scenario}/${match.ruleId}/${match.eventIndex + 1}]`
    if (cases.search(actor, { member, type: 'report' }).some(entry =>
      entry.reason.endsWith(reference) && profiles.some(p => p.staff && p.id === entry.actor)))
      throw new SetupError('This activity already has a review case.')
    const id = cases.report(actor, member, reviewReason(match) + ' ' + reference)
    current = undefined
    return id
  }
  return { preview, openReview }
}
