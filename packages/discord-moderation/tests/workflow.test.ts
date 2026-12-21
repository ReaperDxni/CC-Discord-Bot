import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCasebook, type RecordEntry } from '../src/index.ts'

const roster = ['staff', 'second', 'reporter', 'member', 'owner', 'muted', 'senior'].map(id => ({
  id, staff: ['staff', 'second', 'muted'].includes(id), protected: id === 'owner', timedOut: id === 'muted',
  rank: ['staff', 'second', 'senior'].includes(id) ? 1 : 2,
}))
const warning = { type: 'warning', reason: 'Off topic' } as const
const timeout = { type: 'timeout', minutes: 5, reason: 'Spam' } as const
const overturned = { type: 'overturned', reason: 'Incorrect attribution' } as const

test('reports enforce current hierarchy, active staff and exclusive assignment without partial edits', () => {
  const rows: RecordEntry[] = []
  const book = createCasebook(roster, rows)
  assert.deepEqual(book.reportTargets('reporter'), ['member'])
  for (const target of ['staff', 'owner', 'reporter', 'senior', 'missing', 'muted'])
    assert.throws(() => book.report('reporter', target, 'Private'))
  for (const actor of ['missing', 'muted']) assert.throws(() => book.report(actor, 'member', 'Private'))
  assert.throws(() => book.report('reporter', 'member', ' '))
  const id = book.report('reporter', 'member', 'Private')
  assert.equal(id, 1)
  assert.equal(book.history('staff')[0].status, 'open')
  for (const actor of ['member', 'reporter', 'muted', 'missing']) {
    assert.throws(() => book.search(actor))
    assert.throws(() => book.claim(actor, id))
  }
  assert.throws(() => book.resolve('staff', id, warning))
  assert.throws(() => book.investigate('staff', id, 'Note'))
  book.claim('staff', id)
  const before = structuredClone(rows)
  assert.equal(book.history('staff')[0].status, 'claimed')
  for (const actor of ['staff', 'second']) assert.throws(() => book.claim(actor, id))
  assert.throws(() => book.investigate('second', id, 'Private'))
  assert.throws(() => book.resolve('second', id, warning))
  assert.throws(() => book.investigate('staff', id, 'x'.repeat(501)))
  assert.throws(() => book.resolve('staff', id, { ...timeout, minutes: 0 }))
  const forged = { ...warning, actor: 'second' }
  assert.throws(() => book.resolve('staff', id, forged))
  assert.throws(() => book.resolve('staff', id, { type: 'dismissal', reason: ' ' }))
  assert.deepEqual(rows, before)
  const changed = createCasebook(roster.map(p => ({ ...p, protected: p.id === 'member' })), rows)
  assert.deepEqual(changed.history('staff'), [])
  assert.throws(() => changed.resolve('staff', id, warning))
  book.resolve('staff', id, { type: 'dismissal', reason: 'Insufficient evidence' })
  assert.equal(book.history('staff')[0].status, 'dismissed')
  assert.deepEqual(book.ownDecisions('member'), [])
  assert.throws(() => book.appeal('member', id, 'Why?'))
  assert.throws(() => book.resolve('staff', id, warning))
  assert.throws(() => book.investigate('staff', id, 'Late'))
})

test('a final investigation note and resolution succeed together and stay separate', () => {
  const book = createCasebook(roster)
  const id = book.report('reporter', 'member', 'Private report')
  book.claim('staff', id)
  book.issue('second', 'member', timeout)
  const note = 'Private final note'
  assert.throws(() => book.resolve('staff', id, { ...warning, note: ' ' }))
  assert.throws(() => book.resolve('staff', id, { ...warning, note, reason: '' }))
  assert.throws(() => book.resolve('staff', id, { ...timeout, note }))
  assert.equal(book.search('staff', { status: 'claimed' })[0].report?.notes.length, 0)
  book.resolve('staff', id, { ...warning, note })
  const [entry] = book.search('staff', { type: 'warning' })
  assert.deepEqual(entry.events.slice(-2).map(e => [e.type, e.reason]), [['investigated', note], ['warning', warning.reason]])
  assert.doesNotMatch(JSON.stringify(book.ownDecisions('member')), /Private/)
})

test('one sequence, combined search and chronological events survive a JSON storage round trip', () => {
  const rows: RecordEntry[] = [{ id: 1, actor: 'staff', target: 'member', at: 1, type: 'warning',
    reason: 'Previous warning', expires: null, reversal: { actor: 'second', at: 2, reason: 'Mistake' } }]
  const book = createCasebook(roster, rows, 3.5)
  const id = book.report('reporter', 'member', 'Confidential')
  assert.equal(id, 2)
  book.claim('staff', id)
  book.advance('staff', 1)
  book.investigate('staff', id, 'Private note')
  assert.equal(book.search('second', { status: 'investigating', type: 'report' })[0].assignee, 'staff')
  book.resolve('staff', id, warning)
  assert.equal(book.issue('second', 'reporter', warning), 3)
  book.issue('staff', 'member', timeout)
  const reopened = createCasebook(roster, JSON.parse(JSON.stringify(rows)), 6)
  assert.deepEqual(reopened.history('staff'), book.history('staff'))
  assert.deepEqual(reopened.history('staff').map(c => c.id), [4, 3, 2, 1])
  const matches = reopened.search('staff', { member: 'member', type: 'warning', status: 'active' })
  assert.deepEqual(matches.map(c => c.id), [2])
  assert.deepEqual(matches[0].events.map(e => [e.type, e.actor, e.at]), [
    ['reported', 'reporter', 3.5], ['claimed', 'staff', 3.5], ['investigated', 'staff', 4.5], ['warning', 'staff', 4.5],
  ])
  assert.deepEqual(reopened.history('staff')[3].events.map(e => e.type), ['warning', 'revoked'])
  const forged = { member: 'member', assignee: 'staff' }
  assert.throws(() => reopened.search('staff', forged))
  assert.throws(() => createCasebook(roster, rows.slice(1)))
  assert.doesNotMatch(JSON.stringify(reopened.ownDecisions('member')), /Confidential|Private note|reporter|claim|events/)
})

test('an affected member can appeal while muted and an overturn releases the timeout', () => {
  const rows: RecordEntry[] = []
  const book = createCasebook(roster, rows)
  const id = book.report('reporter', 'member', 'Private')
  book.claim('staff', id)
  book.resolve('staff', id, timeout)
  assert.deepEqual(book.reportTargets('member'), [])
  assert.throws(() => book.report('member', 'reporter', 'Private'))
  for (const number of [id, id + 1])
    assert.throws(() => book.appeal('reporter', number, 'Wrong'), /Decision unavailable for appeal/)
  assert.throws(() => book.appeal('member', id, ' '))
  assert.throws(() => book.reviewAppeal('staff', id, overturned))
  book.appeal('member', id, 'Wrong')
  const before = structuredClone(rows)
  assert.equal(book.muted('member'), true)
  assert.equal(book.ownDecisions('member')[0].status, 'appealed')
  assert.throws(() => book.appeal('member', id, 'Again'))
  assert.throws(() => book.revoke('staff', id, 'Bypass'))
  for (const actor of ['reporter', 'member', 'muted']) assert.throws(() => book.reviewAppeal(actor, id, overturned))
  const forged = { ...overturned, at: 23 }
  assert.throws(() => book.reviewAppeal('staff', id, forged))
  assert.throws(() => book.reviewAppeal('staff', id, { ...overturned, reason: ' ' }))
  assert.deepEqual(rows, before)
  book.reviewAppeal('second', id, overturned)
  assert.equal(book.muted('member'), false)
  const [entry] = book.ownDecisions('member')
  assert.equal(entry.reason, timeout.reason)
  assert.equal(entry.status, 'revoked')
  assert.equal(entry.appeal?.outcome?.reason, overturned.reason)
  entry.appeal!.reason = 'Changed'
  assert.equal(book.history('staff')[0].appeal?.reason, 'Wrong')
  assert.throws(() => book.reviewAppeal('second', id, overturned))
  assert.deepEqual(book.history('staff')[0].events.map(e => e.type),
    ['reported', 'claimed', 'timeout', 'appealed', 'overturned'])
})

test('pending appeals do not extend expiry or affect later timeouts, upheld warnings remain reversible', () => {
  const book = createCasebook(roster)
  const id = book.issue('staff', 'member', timeout)
  book.appeal('member', id, 'Review please')
  book.advance('staff', 5)
  assert.equal(book.muted('member'), false)
  const next = book.issue('staff', 'member', timeout)
  book.reviewAppeal('staff', id, overturned)
  assert.equal(book.muted('member'), true)
  book.advance('staff', 5)
  assert.throws(() => book.appeal('member', next, 'Late'))
  const last = book.issue('staff', 'member', warning)
  book.appeal('member', last, 'Review please')
  book.reviewAppeal('staff', last, { type: 'upheld', reason: 'Confirmed' })
  assert.equal(book.ownDecisions('member')[0].status, 'active')
  assert.throws(() => book.appeal('member', last, 'Again'))
  book.revoke('second', last, 'New evidence')
  assert.deepEqual(book.history('staff')[0].events.map(e => e.type), ['warning', 'appealed', 'upheld', 'revoked'])
})
