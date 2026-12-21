import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createActivities, createApplications, restoreApplications } from '../src/index.ts'

const people = ['host', 'one', 'two', 'three', 'tester'].map(id => ({
  id, staff: id === 'host', enrolled: id === 'tester',
}))
const event = { title: 'Weekend', startsIn: 10, capacity: 1 }
const poll = { question: 'Where?', options: ['Forest', 'City'], closesIn: 30 }
const form = { availability: 'Saturday', motivation: 'Testing' }
const approve = { status: 'Approved' as const, reason: 'Welcome' }
const setup = () => {
  const muted = new Set<string>()
  const clock = { minute: 5 }
  return {
    muted, clock,
    board: createActivities(people, id => muted.has(id), () => clock.minute),
    applications: createApplications(people, id => muted.has(id)),
  }
}

test('limited events promote in registration order and hide other members from the public', () => {
  const { board, clock } = setup()
  const id = board.schedule('host', event)
  for (const actor of ['one', 'two', 'three']) board.register(actor, id)
  assert.throws(() => board.register('two', id))
  assert.equal(board.events('one')[0].roster, undefined)
  assert.equal(board.events('three')[0].place, 'Waitlist #2')
  board.leave('one', id)
  assert.equal(board.events('two')[0].place, 'Going')
  assert.equal(board.events('three')[0].place, 'Waitlist #1')
  board.events('host')[0].roster!.pop()
  assert.deepEqual(board.events('host')[0].roster, ['two', 'three'])
  clock.minute = 15
  assert.equal(board.events('host')[0].status, 'Started')
  assert.throws(() => board.leave('two', id))
  assert.throws(() => board.register('one', id))
  assert.throws(() => board.cancel('host', id))
})

test('staff-only scheduling, validation, cancellation and timeout restrictions', () => {
  const { board, muted } = setup()
  assert.throws(() => board.schedule('one', event))
  for (const patch of [{ title: ' ' }, { capacity: 0 }, { startsIn: 0 }, { capacity: 1.5 }, { startsIn: 1441 }]) {
    assert.throws(() => board.schedule('host', { ...event, ...patch }))
  }
  const id = board.schedule('host', event)
  assert.throws(() => board.register('unknown', id))
  assert.throws(() => board.cancel('one', id))
  muted.add('two')
  assert.throws(() => board.register('two', id))
  board.cancel('host', id)
  assert.equal(board.events('one')[0].status, 'Cancelled')
  assert.throws(() => board.register('one', id))
  assert.throws(() => board.cancel('host', id))
})

test('one replaceable and retractable vote per voter, aggregate results and exact deadline', () => {
  const { board, clock, muted } = setup()
  const id = board.ask('host', poll)
  board.vote('one', id, 0)
  board.vote('one', id, 1)
  board.vote('one', id, 1)
  board.vote('two', id, 1)
  const [results] = board.polls('three')
  assert.equal(results.selected, null)
  assert.equal(results.total, 2)
  assert.deepEqual(results.options.map(item => item.count), [0, 2])
  assert.ok(!JSON.stringify(results).includes('two'))
  board.vote('two', id, null)
  assert.equal(board.polls('one')[0].total, 1)
  muted.add('two')
  assert.throws(() => board.vote('two', id, 0))
  clock.minute = 35
  assert.ok(board.polls('host')[0].closed)
  assert.throws(() => board.vote('one', id, null))
  assert.throws(() => board.vote('three', id, 1))
})

test('reject invalid polls, votes and unauthorized closure', () => {
  const { board } = setup()
  for (const options of [['A'], ['', 'b'], ['A', ' a '], ['Ｂ', 'b'], Array.from('abcdefghi')]) {
    assert.throws(() => board.ask('host', { ...poll, options }))
  }
  assert.throws(() => board.ask('one', poll))
  const id = board.ask('host', poll)
  for (const choice of [-1, 0.1, 2, NaN]) assert.throws(() => board.vote('one', id, choice))
  assert.throws(() => board.close('two', id))
  board.close('host', id)
  assert.throws(() => board.vote('one', id, 1))
})

test('retired applications are read-only and preserve private historical decisions', () => {
  const { applications, muted } = setup()
  assert.throws(() => applications.submit('one', form), /disabled/)
  const history = restoreApplications(people, id => muted.has(id), commands => {
    const id = commands.submit('one', form)
    assert.throws(() => commands.submit('one', form))
    assert.throws(() => commands.withdraw('two', id))
    assert.throws(() => commands.review('one', id, approve))
    commands.review('host', id, approve)
  })
  assert.deepEqual(history.list('two'), [])
  assert.throws(() => history.list('unknown'))
  history.list('one')[0].status = 'Withdrawn'
  assert.equal(history.list('host')[0].status, 'Approved')
  muted.add('host')
  assert.deepEqual(history.list('host'), [])
  assert.throws(() => history.submit('two', form), /disabled/)
  assert.throws(() => history.withdraw('one', 1), /disabled/)
  assert.throws(() => history.review('host', 1, approve), /disabled/)
})

test('old withdrawals and declines survive restoration without exposing a mutable collection', () => {
  let late = () => {}
  const history = restoreApplications(people, () => false, commands => {
    commands.withdraw('one', commands.submit('one', form))
    commands.review('host', commands.submit('one', form), { status: 'Declined', reason: 'Next round' })
    const pending = commands.submit('one', form)
    late = () => commands.withdraw('one', pending)
  })
  assert.throws(late, /disabled/)
  assert.deepEqual(history.list('one').map(item => item.status), ['Pending', 'Declined', 'Withdrawn'])
})
