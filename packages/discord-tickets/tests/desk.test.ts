import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDesk } from '../src/index.ts'

const people = ['a', 'b', 'one', 'two'].map(id => ({ id, staff: id.length > 1 }))
const request = { category: 'Support' as const, subject: 'Help', message: 'Where are events?' }
const reply = { type: 'reply' as const, message: 'On the calendar.' }

test('requester and staff only, including transcripts, writes and isolated snapshots', () => {
  const desk = createDesk(people, () => false)
  const id = desk.open('a', request)
  const other = desk.open('b', request)
  assert.deepEqual(desk.list('a').map(t => t.id), [id])
  assert.deepEqual(desk.list('one').map(t => t.id), [other, id])
  for (const actor of ['b', 'unknown']) {
    assert.throws(() => desk.transcript(actor, id), /unavailable/)
    assert.throws(() => desk.act(actor, id, reply), /unavailable/)
  }
  desk.transcript('a', id).history.length = 0
  assert.equal(desk.transcript('one', id).history.length, 1)
  assert.throws(() => desk.open('absent', request))
})

test('exclusive assignment, release, closure and reopening preserve the ticket history', () => {
  const desk = createDesk(people, () => false)
  const id = desk.open('a', request)
  assert.throws(() => desk.act('a', id, { type: 'claim' }))
  assert.throws(() => desk.act('one', id, reply))
  desk.act('one', id, { type: 'claim' })
  assert.throws(() => desk.act('two', id, { type: 'claim' }))
  assert.throws(() => desk.act('two', id, reply))
  desk.act('one', id, { type: 'release' })
  desk.act('two', id, { type: 'claim' })
  desk.act('two', id, reply)
  desk.act('a', id, reply)
  assert.throws(() => desk.act('two', id, { type: 'close', message: ' ' }))
  desk.act('two', id, { type: 'close', message: 'Resolved' })
  assert.throws(() => desk.act('a', id, reply))
  assert.throws(() => desk.act('a', id, { type: 'reopen' }))
  desk.act('one', id, { type: 'reopen' })
  const log = desk.transcript('a', id)
  assert.equal(log.closed, false)
  assert.equal(log.assigned, null)
  assert.deepEqual(log.history.map(event => event.type),
    ['open', 'claim', 'release', 'claim', 'reply', 'reply', 'close', 'reopen'])
})

test('invalid input cannot create a record or spoof an actor, even for staff', () => {
  const desk = createDesk(people, () => false)
  for (const patch of [{ subject: ' ' }, { subject: 'x'.repeat(101) }, { message: 'x'.repeat(1501) },
    { message: 'x\u0000' }, { assigned: 'two' }]) {
    assert.throws(() => desk.open('one', { ...request, ...patch }))
  }
  assert.equal(desk.list('one').length, 0)
  const id = desk.open('one', request)
  assert.throws(() => desk.act('one', id, { type: 'claim' }))
  const forged = { ...reply, actor: 'two' }
  assert.throws(() => desk.act('one', id, forged))
  assert.equal(desk.transcript('one', id).history.length, 1)
})
