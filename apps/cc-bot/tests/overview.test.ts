import assert from 'node:assert/strict'
import test from 'node:test'
import { buildBotModuleStatuses, type BotDiagnostic } from '@reaperdxni/discord-core/bot'
import { overviewSummary, projectCheck } from '../src/designer/overview.ts'

const warning: BotDiagnostic = {
  code: 'DELIVERY', target: 'lobby', severity: 'warning', moduleIds: ['welcome'],
  message: 'Delivery blocked.', recommendation: 'Review posting permissions.',
}
const error: BotDiagnostic = {
  ...warning, code: 'MISSING', severity: 'error', moduleIds: ['tickets', 'verification'],
}
const statuses = buildBotModuleStatuses({ version: 1, modules: {
  welcome: true, verification: true, tickets: false, moderation: true, events: true, polls: true, playtesting: true,
} }, [warning, error])

test('duplicate project and module findings preserve related destinations and distinct targets', () => {
  const report = overviewSummary({
    moduleStatuses: statuses, changes: ['+ Lobby'],
    diagnostics: [warning, { ...warning, moduleIds: ['events'] }, { ...warning, target: 'news' }, error],
  })
  assert.equal(report.findings, '1 error · 2 warnings')
  assert.equal(report.diagnostics[0].severity, 'error')
  assert.deepEqual(report.diagnostics[1].moduleIds, ['welcome', 'events'])
  assert.equal(report.changes, '1 pending change')
})

test('enabled blocked and disabled modules retain their distinct states and shared diagnostics', () => {
  const report = overviewSummary({ moduleStatuses: statuses, diagnostics: [], changes: [] })
  assert.equal(report.ready, '3 / 6')
  assert.equal(report.modules[0].readiness, 'Warning')
  assert.equal(report.modules[1].readiness, 'Blocked')
  assert.equal(report.modules[1].setting, 'Enabled')
  assert.equal(report.modules[2].readiness, 'Disabled')
  assert.equal(report.modules[2].setting, 'Off')
  assert.equal(report.findings, '1 error · 1 warning')
  assert.equal(report.changes, 'No pending changes')
})

test('identical advice groups affected targets without hiding warnings', () => {
  const report = overviewSummary({
    moduleStatuses: null, changes: [], diagnostics: [warning, { ...warning, target: 'news' }],
  })
  assert.equal(report.findings, '0 errors · 2 warnings')
  assert.deepEqual(report.groups.map(group => group.targets), [['lobby', 'news']])
})

test('unmanaged and incomplete reports do not infer readiness or switch values', () => {
  for (const moduleStatuses of [null, statuses.slice(1)]) {
    const report = overviewSummary({ moduleStatuses, diagnostics: [], changes: [] })
    assert.equal(report.ready, 'Unavailable')
    assert.equal(report.modules.length, 6)
    assert.equal(report.modules[0].setting, 'Switch unknown')
    assert.equal(report.modules[0].readiness, 'Unchecked')
  }
})

test('grouped message warnings share the offline preview command and retain every draft ID', () => {
  const targets = ['announcement', 'development', 'patch-notes', 'rules']
  const diagnostics = targets.map(target => ({ ...warning, moduleIds: [], code: 'MESSAGE_SEND_BLOCKED', target }))
  const report = overviewSummary({ moduleStatuses: null, changes: [], diagnostics })
  assert.equal(report.findings, '0 errors · 4 warnings')
  assert.equal(report.groups.length, 1)
  assert.deepEqual(report.groups[0].targets, targets)
  const check = projectCheck(report.groups[0].item)!
  assert.equal(check.target, 'Draft ID')
  assert.equal(check.command, 'npm run messages')
  assert.match(check.guidance, /generated \.local\/messages\.html.*label.*config\/messages\.json.*Delivery check/)
})

test('thread warnings use the bot profile without passing a thread ID as a channel argument', () => {
  for (const code of ['BOT_THREAD_REOPENS', 'BOT_THREAD_REPLY_BLOCKED']) {
    const check = projectCheck({ ...warning, code, target: 'older-question', moduleIds: [] })!
    assert.equal(check.target, 'Thread ID')
    assert.equal(check.command, 'npm run permissions -- bot')
    assert.match(check.guidance, /thread ID.*SendMessagesInThreads.*reopen/)
  }
})

test('unsupported project findings and module links have no extra command', () => {
  assert.equal(projectCheck({ ...warning, moduleIds: [] }), undefined)
  assert.equal(projectCheck({ ...warning, code: 'MESSAGE_SEND_BLOCKED' }), undefined)
})
