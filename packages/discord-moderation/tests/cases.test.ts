import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCasebook } from '../src/index.ts'

const roster = ['staff','member','owner','peer','muted','senior','another'].map((id, i) => ({
  id, staff: [0,4,6].includes(i), protected: i === 2, rank: i === 5 ? 0 : [0,3,4].includes(i) ? 1 : 2,
  timedOut: i === 4,
}))
const warn = { type: 'warning' as const, reason: 'Off topic' }
const timeout = { type: 'timeout' as const, minutes: 5, reason: 'Spam' }

test('protect staff, peers, owners and higher ranks and reject unauthorized operators', () => {
  const cases = createCasebook(roster)
  for (const actor of ['member', 'muted', 'missing']) {
    assert.throws(() => cases.issue(actor, 'member', warn))
    assert.throws(() => cases.history(actor))
    assert.throws(() => cases.advance(actor, 10))
  }
  for (const target of ['staff', 'owner', 'senior', 'peer', 'another', 'unknown']) {
    assert.throws(() => cases.issue('staff', target, timeout))
  }
  assert.deepEqual(cases.targets('staff'), ['member'])
  assert.deepEqual(cases.history('staff'), [])
})

test('a warning has no timeout effect and reversal keeps both reasons', () => {
  const cases = createCasebook(roster)
  const id = cases.issue('staff', 'member', warn)
  assert.equal(cases.muted('member'), false)
  assert.throws(() => cases.revoke('member', id, 'Invalid'))
  assert.throws(() => cases.revoke('staff', id, ' '))
  cases.revoke('staff', id, 'Mistake')
  assert.throws(() => cases.revoke('staff', id, 'Again'))
  const [entry] = cases.history('staff')
  assert.equal(entry.reason, warn.reason)
  assert.equal(entry.status, 'revoked')
  assert.deepEqual(entry.reversal, { actor: 'staff', reason: 'Mistake', at: 0 })
  entry.reversal.reason = 'Changed'
  assert.equal(cases.history('staff')[0].reversal?.reason, 'Mistake')
})

test('timeouts expire at the exact simulated minute, or end on explicit reversal', () => {
  const cases = createCasebook(roster)
  const id = cases.issue('staff', 'member', timeout)
  assert.throws(() => cases.issue('staff', 'member', timeout))
  cases.advance('staff', 4)
  assert.equal(cases.muted('member'), true)
  cases.advance('staff', 1)
  assert.equal(cases.muted('member'), false)
  assert.equal(cases.history('staff')[0].status, 'expired')
  assert.throws(() => cases.revoke('staff', id, 'Late'))
  const next = cases.issue('staff', 'member', timeout)
  cases.revoke('staff', next, 'Resolved')
  assert.equal(cases.muted('member'), false)
  assert.equal(cases.muted('muted'), true)
})

test('malformed durations, reasons and extra fields never create cases', () => {
  const cases = createCasebook(roster)
  for (const minutes of [0, -1, 0.1, NaN, 1441]) {
    assert.throws(() => cases.issue('staff', 'member', { ...timeout, minutes }))
    assert.throws(() => cases.advance('staff', minutes))
  }
  for (const reason of [' ', 'x'.repeat(501), 'invalid\nreason']) {
    assert.throws(() => cases.issue('staff', 'member', { ...warn, reason }))
  }
  const forged = { ...warn, actor: 'another' }
  assert.throws(() => cases.issue('staff', 'member', forged))
  assert.equal(cases.minute, 0)
  assert.equal(cases.history('staff').length, 0)
})
