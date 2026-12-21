import { z } from 'zod'
import { SetupError } from '@reaperdxni/discord-core'

const memberId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const rule = z.strictObject({
  enabled: z.boolean(),
  threshold: z.int().min(1).max(1000),
  windowSeconds: z.int().min(1).max(86400),
})
const hostname = z.string().max(253).toLowerCase().refine(host => {
  const labels = host.split('.')
  return labels.length >= 2 && labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    && !/^\d+$/.test(labels.at(-1)!)
})
const unique = (values: string[]) => new Set(values).size === values.length
const configSchema = z.strictObject({
  flood: rule,
  repeat: rule,
  mentions: rule,
  links: rule.extend({ blockedHostnames: z.array(hostname).max(100).refine(unique) }),
  joins: rule,
  exemptMemberIds: z.array(memberId).max(1000).refine(unique),
})
const stamp = { at: z.int().nonnegative(), memberId }
const eventSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...stamp, type: z.literal('join') }),
  z.strictObject({ ...stamp, type: z.literal('message'), content: z.string().max(2000).refine(text => !!text.trim()) }),
])
const eventsSchema = z.array(eventSchema).max(1000)
  .refine(events => events.every(({ at }, i) => !i || at >= events[i - 1].at))

export type ProtectionConfig = z.infer<typeof configSchema>
export type ProtectionEvent = z.infer<typeof eventSchema>
type RuleId = Exclude<keyof ProtectionConfig, 'exemptMemberIds'>
type Outcome = {
  eventIndex: number, at: number, status: 'permitted' | 'exempt' | 'detected', explanation: string,
}
export type ProtectionFinding = Pick<Outcome, 'eventIndex' | 'at' | 'explanation'> & {
  ruleId: RuleId, observed: number, threshold: number, windowSeconds: number,
}
export type ProtectionReport = { outcomes: Outcome[], findings: ProtectionFinding[] }

export const defaultProtectionConfig: ProtectionConfig = {
  flood: { enabled: true, threshold: 5, windowSeconds: 10 },
  repeat: { enabled: true, threshold: 3, windowSeconds: 30 },
  mentions: { enabled: true, threshold: 5, windowSeconds: 10 },
  links: { enabled: true, threshold: 1, windowSeconds: 60, blockedHostnames: ['blocked.example'] },
  joins: { enabled: true, threshold: 5, windowSeconds: 30 },
  exemptMemberIds: [],
}

export function parseProtectionConfig(input: unknown): ProtectionConfig {
  const result = configSchema.safeParse(input)
  if (!result.success) throw new SetupError('Invalid protection configuration.')
  return result.data
}

const labels = {
  flood: 'Messages from one member',
  repeat: 'Matching messages from one member',
  mentions: 'Mentions from one member',
  links: 'Blocked links from one member',
  joins: 'Distinct members joining the server',
}

function blockedLinks(content: string, hosts: string[]) {
  let count = 0
  for (const [link] of content.matchAll(/\bhttps?:\/\/[^\s<>"']+/gi)) {
    let url: URL
    try { url = new URL(link.replace(/[),.!?;:\]}]+$/, '')) }
    catch { continue }
    const host = url.hostname.replace(/\.$/, '')
    if (hosts.some(domain => host === domain || host.endsWith('.' + domain))) count++
  }
  return count
}

// Each key has its own rolling counter. The window is (at - windowSeconds, at].
function rollingCount() {
  const counters = new Map<string, { entries: { at: number, count: number }[], total: number }>()
  return (key: string, at: number, seconds: number, count: number) => {
    const counter = counters.get(key) ?? { entries: [], total: 0 }
    while (counter.entries.length && counter.entries[0].at <= at - seconds)
      counter.total -= counter.entries.shift()!.count
    counter.entries.push({ at, count })
    counter.total += count
    counters.set(key, counter)
    return counter.total
  }
}

export function simulateProtection(config: ProtectionConfig, events: readonly ProtectionEvent[]): ProtectionReport {
  const rules = parseProtectionConfig(config)
  const result = eventsSchema.safeParse(events)
  if (!result.success) throw new SetupError('Invalid protection events. Use chronological synthetic events.')
  const exempt = new Set(rules.exemptMemberIds)
  const counters = { flood: rollingCount(), repeat: rollingCount(), mentions: rollingCount(), links: rollingCount() }
  const joins = new Map<string, number>()
  const findings: ProtectionFinding[] = []
  const outcomes: Outcome[] = result.data.map((event, eventIndex) => {
    const { at, memberId } = event
    if (exempt.has(memberId))
      return { eventIndex, at, status: 'exempt', explanation: 'Exempt member. This event was excluded from all counts.' }

    const before = findings.length
    function inspect(ruleId: RuleId, observed: number) {
      const { threshold, windowSeconds } = rules[ruleId]
      if (observed >= threshold) findings.push({
        eventIndex, at, ruleId, observed, threshold, windowSeconds,
        explanation: `${labels[ruleId]}: ${observed} in ${windowSeconds}s (threshold ${threshold}).`,
      })
    }
    function count(id: keyof typeof counters, amount: number, key = memberId) {
      if (rules[id].enabled && amount)
        inspect(id, counters[id](key, at, rules[id].windowSeconds, amount))
    }
    if (event.type === 'join') {
      if (rules.joins.enabled) {
        for (const [id, last] of joins) {
          if (last <= at - rules.joins.windowSeconds) joins.delete(id)
          else break
        }
        // Reinsert to keep last-seen order without counting the same member twice.
        joins.delete(memberId)
        joins.set(memberId, at)
        inspect('joins', joins.size)
      }
    } else {
      const { content } = event
      count('flood', 1)
      const normalized = content.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
      count('repeat', 1, memberId + ':' + normalized)
      count('mentions', content.match(/<@(?:!|&)?\d{1,20}>|@(?:everyone|here)\b/g)?.length ?? 0)
      if (rules.links.enabled) count('links', blockedLinks(content, rules.links.blockedHostnames))
    }
    return findings.length > before
      ? { eventIndex, at, status: 'detected', explanation: 'Review the triggered rules for this event.' }
      : { eventIndex, at, status: 'permitted', explanation: 'This event triggered no enabled rules.' }
  })
  return { outcomes, findings }
}
