import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { importSnapshot } from '../src/designer/readiness.ts'

const fixture = readFileSync(new URL('./fixtures/orchard-readiness.json', import.meta.url), 'utf8')

test('a historical report preserves module states, targets and next steps', async () => {
  const { report } = await importSnapshot(new File([fixture], 'sample.json'))
  assert.ok(report)
  assert.equal(report.name, 'Orchard Club')
  assert.equal(report.bot.username, 'Orchard Helper')
  assert.deepEqual(report.modules.map(module => module.status),
    ['ready', 'blocked', 'unverified', 'blocked', 'disabled', 'unverified'])
  assert.ok(report.modules.every(item => item.id !== 'playtesting'))
  assert.equal(report.drafts[0].status, 'ready')
  const issue = report.modules[1].checks.find(check => check.code === 'hierarchy')
  assert.equal(issue?.target, 'player')
  assert.match(issue!.remediation, /strictly above/)
})

test('oversized local reports are rejected before reading any contents', async () => {
  let read = false
  const result = await importSnapshot({ size: 6_000_001, async text() { read = true; return fixture } })
  assert.equal(read, false)
  assert.match(result.error!, /6 MB/)
})

test('read failures, unrelated JSON and unknown report versions use safe feedback', async () => {
  for (const file of [
    new File(['private content'], 'private.json'),
    new File(['{"private":true}'], 'private.json'),
    new File([fixture.replace('"version": 1', '"version": 2')], 'private.json'),
    { size: 10, async text(): Promise<string> { throw new Error('private data') } },
  ]) {
    const result = await importSnapshot(file)
    assert.equal(result.report, undefined)
    assert.match(result.error!, /version 1/)
    assert.doesNotMatch(result.error!, /private/)
  }
})

test('safe import rejects contradictory welcome bindings and incomplete verification checks', async () => {
  const { report } = await importSnapshot(new File([fixture], 'orchard.json'))
  assert.ok(report)
  const stale = structuredClone(report)
  stale.bindingBlockers.push({
    target: 'welcome', requirement: 'Binding', code: 'staleBinding',
    remediation: 'Refresh the capture and review the missing resource on both sides.',
  })
  const incomplete = structuredClone(report)
  const verification = incomplete.modules[1]
  verification.checks = verification.checks.filter(row => row.requirement !== 'RoleHierarchy')
  verification.status = 'ready'
  const channelOnly = structuredClone(incomplete)
  channelOnly.modules[1].checks = verification.checks.filter(row => row.requirement !== 'ManageRoles')
  const noWelcomeSend = structuredClone(report)
  noWelcomeSend.modules[0].checks.pop()
  const noDraftSend = structuredClone(report)
  noDraftSend.drafts[0].checks.pop()
  for (const invalid of [stale, incomplete, channelOnly, noWelcomeSend, noDraftSend]) {
    const result = await importSnapshot(new File([JSON.stringify(invalid)], 'private.json'))
    assert.equal(result.report, undefined)
    assert.match(result.error!, /version 1/)
    assert.doesNotMatch(result.error!, /private|Orchard|player|welcome/)
  }
})

test('successful verification requires complete, consistently bound channel checks', async () => {
  const { report } = await importSnapshot(new File([fixture], 'orchard.json'))
  assert.ok(report)
  const verification = report.modules[1]
  assert.equal(verification.id, 'verification')
  const hierarchy = verification.checks.find(row => row.requirement === 'RoleHierarchy')!
  hierarchy.code = 'passed'
  hierarchy.remediation = ''
  verification.status = 'ready'

  const load = (checks: typeof verification.checks, status: 'ready' | 'blocked') =>
    importSnapshot(new File([JSON.stringify({
      ...report, modules: report.modules.map(item => item === verification ? { ...item, checks, status } : item),
    })], 'orchard.json'))
  const { checks } = verification
  assert.deepEqual((await load(checks, 'ready')).report, report)
  const sameTarget = await load(checks.map(row => ({ ...row, target: 'rules' })), 'ready')
  assert.equal(sameTarget.report, undefined)
  assert.match(sameTarget.error!, /version 1/)
  const roleOnly = checks.filter(row => row.target === 'player')
  assert.deepEqual(roleOnly.map(row => row.requirement), ['ManageRoles', 'RoleHierarchy'])
  const noChannel = await load(roleOnly, 'ready')
  assert.equal(noChannel.report, undefined)
  assert.match(noChannel.error!, /rules channel/)
  for (const requirement of ['ReadMessageHistory', 'SendMessages']) {
    const partial = checks.filter(row => row.requirement !== requirement)
    assert.equal(partial.length, checks.length - 1)
    const result = await load(partial, 'ready')
    assert.equal(result.report, undefined, requirement)
    assert.match(result.error!, /version 1/)
  }

  const contradictory = structuredClone(checks)
  const historyCheck = contradictory.find(row => row.requirement === 'ReadMessageHistory')!
  historyCheck.code = 'missingBinding'
  historyCheck.remediation = 'Review and bind this resource to a Discord ID.'
  const result = await load(contradictory, 'blocked')
  assert.equal(result.report, undefined)
  assert.match(result.error!, /version 1/)
})
