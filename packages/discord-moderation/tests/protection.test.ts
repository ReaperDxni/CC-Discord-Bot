import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  defaultProtectionConfig as defaults, parseProtectionConfig, simulateProtection,
  type ProtectionEvent, type ProtectionConfig, type ProtectionReport,
} from '../src/index.ts'

function message(at: number, content = 'Hello', memberId = 'a'): ProtectionEvent {
  return { type: 'message', at, memberId, content }
}
function join(at: number, memberId: string): ProtectionEvent {
  return { type: 'join', at, memberId }
}
function hits(report: ProtectionReport) {
  return report.findings.map(f => [f.eventIndex, f.ruleId, f.observed])
}

test('normal conversation, isolated members and an empty replay produce no findings', () => {
  assert.deepEqual(simulateProtection(defaults, []), { outcomes: [], findings: [] })
  const events = [message(0), message(1, 'Hello', 'b'), message(2), message(2, 'Hello', 'b'),
    message(3, 'Welcome <@1>'), message(3, 'https://safe.example'), join(4, 'c')]
  const report = simulateProtection(defaults, events)
  assert.deepEqual(report.findings, [])
  assert.deepEqual(report.outcomes.map(o => o.status), events.map(() => 'permitted'))
})

test('flood includes equal timestamps, excludes the oldest second and fires at and above threshold', () => {
  const events = [0, 1, 2, 3, 10, 10, 10, 20].map((at, i) => message(at, String(i)))
  const report = simulateProtection(defaults, events)
  assert.deepEqual(hits(report), [[5, 'flood', 5], [6, 'flood', 6]])
  assert.deepEqual(report.findings[0], {
    eventIndex: 5, at: 10, ruleId: 'flood', observed: 5, threshold: 5, windowSeconds: 10,
    explanation: 'Messages from one member: 5 in 10s (threshold 5).',
  })
})

test('repeat groups Unicode, case and whitespace variants per member, including nonadjacent messages', () => {
  const events = [message(0, 'Ａ test'), message(1, 'a TEST', 'b'), message(2, 'other'),
    message(5, ' A\t test '), message(29, 'a\ntest'), message(30, 'A Test'), message(60, 'a test')]
  assert.deepEqual(hits(simulateProtection(defaults, events)), [[4, 'repeat', 3], [5, 'repeat', 3]])
})

test('mentions accumulate Discord tokens per member, ignore channel references and expire exactly', () => {
  const events = [message(0, '<@1><@!2> <@&3> @here'), message(1, '@everyone', 'b'),
    message(2, '<#4> @name @hereafter <@x>'), message(9, '@everyone'), message(9, 'ordinary'), message(10, '<@4>')]
  assert.deepEqual(hits(simulateProtection(defaults, events)), [[3, 'mentions', 5]])
})

test('link matching uses parsed HTTP(S) hosts and DNS label boundaries, ignoring credentials and paths', () => {
  const events = [
    message(0, 'https://notblocked.example https://blocked.example.safe.example ftp://blocked.example'),
    message(1, 'https://blocked.example@safe.example/blocked.example https://safe.example/?q=blocked.example'),
    message(2, 'https://%zz https:// https://safe.example'),
    message(3, 'See [one](HTTP://BLOCKED.EXAMPLE) and <https://x.y.blocked.example.:8443/a>'),
    message(15, 'ordinary'),
    message(63, 'https://blocked.example.'),
  ]
  assert.deepEqual(hits(simulateProtection(defaults, events)), [[3, 'links', 2], [5, 'links', 1]])
})

test('join burst counts distinct members across the server with last-seen expiry', () => {
  const events = [join(0, 'a'), join(1, 'b'), join(2, 'a'), join(3, 'c'), join(4, 'd'),
    join(30, 'e'), join(31, 'e'), join(32, 'f'), join(62, 'g')]
  assert.deepEqual(hits(simulateProtection(defaults, events)), [[5, 'joins', 5]])
})

test('custom blocked hosts, thresholds and windows are independent and inputs survive deterministic replay', () => {
  const config = parseProtectionConfig({
    ...defaults, links: { enabled: true, threshold: 2, windowSeconds: 3, blockedHostnames: ['BAD.example'] },
    mentions: { enabled: true, threshold: 2, windowSeconds: 2 },
  })
  assert.deepEqual(config.links.blockedHostnames, ['bad.example'])
  const events = [message(0, 'https://blocked.example'), message(1, 'http://bad.example @here'),
    message(2, 'http://bad.example @here', 'b'), message(3, 'https://sub.bad.example @here')]
  const before = structuredClone({ config, events })
  const report = simulateProtection(config, events)
  assert.deepEqual(hits(report), [[3, 'links', 2]])
  assert.deepEqual(simulateProtection(config, events), report)
  assert.deepEqual({ config, events }, before)
})

test('exempt events are omitted before counting and all enabled rules can fire together', () => {
  const config = parseProtectionConfig(defaults)
  config.exemptMemberIds.push('skip')
  config.joins.threshold = 2
  const content = 'https://blocked.example @here'
  const events = [join(0, 'skip'), join(0, 'a'), message(0, content, 'skip'),
    ...Array.from({ length: 5 }, () => message(1, content)), join(2, 'b')]
  const report = simulateProtection(config, events)
  assert.deepEqual(report.outcomes.map(o => o.status), ['exempt', 'permitted', 'exempt', ...Array(6).fill('detected')])
  assert.deepEqual(hits(report).slice(-5), [[7, 'flood', 5], [7, 'repeat', 5], [7, 'mentions', 5],
    [7, 'links', 5], [8, 'joins', 2]])
  for (const id of ['flood', 'repeat', 'mentions', 'links', 'joins'] as const) {
    const changed = simulateProtection({ ...config, [id]: { ...config[id], enabled: false } }, events)
    assert.deepEqual(changed.findings, report.findings.filter(f => f.ruleId !== id))
  }
})

test('reports omit input strings on every outcome and configuration errors never echo raw data', () => {
  const config = { ...defaults, exemptMemberIds: ['private'] }
  const events = [message(0, 'private', 'private'), message(1, 'private'),
    message(2, 'https://private:password@blocked.example/path?token=private', 'private2')]
  assert.doesNotMatch(JSON.stringify(simulateProtection(config, events)), /private|password|blocked\.example|token|https/i)
  for (const bad of [null, {}, { ...defaults, private: true }, { ...defaults, exemptMemberIds: ['a', 'a'] },
    ...[0, -1, 1.5, 1001, 'private', NaN].map(threshold => ({ ...defaults, flood: { ...defaults.flood, threshold } })),
    ...[0, 86401, Infinity].map(windowSeconds => ({ ...defaults, joins: { ...defaults.joins, windowSeconds } })),
    { ...defaults, mentions: { ...defaults.mentions, enabled: 1 } },
    ...['https://private.example', 'user:private@host.example', '*.example', 'bad..example', '-bad.example']
      .map(host => ({ ...defaults, links: { ...defaults.links, blockedHostnames: [host] } }))]) {
    assert.throws(() => parseProtectionConfig(bad), { message: 'Invalid protection configuration.' })
    assert.throws(() => simulateProtection(bad as ProtectionConfig, []), { message: 'Invalid protection configuration.' })
  }
})

test('events must be bounded, strict and chronological with safe validation errors', () => {
  for (const invalid of [null, [null], [message(2), join(1, 'b')], Array(1001).fill(message(0)),
    [message(-1)], [message(1.5)], [message(2 ** 53)], [join(1, '')], [join(1, 'private@example')],
    [message(1, '  ')], [message(1, 'a'.repeat(2001))], [{ ...join(1, 'a'), content: 'private' }],
    [{ ...message(1), type: 'private' }], [{ ...message(1), private: true }]]) {
    assert.throws(() => simulateProtection(defaults, invalid as ProtectionEvent[]),
      { message: 'Invalid protection events. Use chronological synthetic events.' })
  }
})
