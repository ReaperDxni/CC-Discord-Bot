import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ModuleDisabled, parseExtensions } from '@reaperdxni/discord-core'
import type { PermissionFixture } from '@reaperdxni/discord-core/permissions'
import { practiceProfiles } from '@reaperdxni/discord-community'
import { practiceByteLimit, practiceSession } from '../src/practice-session.ts'

const staff = 'helper'
const players = ['apple', 'berry', 'cherry', 'date', 'elder']
const prize = {
  title: 'Harvest fair', prize: 'Fictional orchard badge', startsAt: 2, endsAt: 5, winnerCount: 2,
  requiredRoleIds: ['orchard'], excludedRoleIds: ['blocked'],
}
const reason = 'Badge recipients declined.'
const invalid = /Invalid offline simulation/

function roster() {
  const fixture: PermissionFixture = {
    version: 1, everyone: [], overwrites: [],
    roles: ['staff', 'member', 'orchard', 'blocked'].map(id => ({ id, permissions: [] })),
    members: [
      { id: staff, roleIds: ['staff'] }, ...players.map(id => ({ id, roleIds: ['member', 'orchard'] })),
      { id: 'guest', roleIds: ['member'] }, { id: 'excluded', roleIds: ['member', 'orchard', 'blocked'] },
    ],
  }
  const profiles = practiceProfiles(fixture, { staffRoleIds: ['staff'] }, new Set())
  fixture.members[1].roleIds.pop()
  return profiles
}

function session(source?: string, enabled = true, profiles = roster()) {
  return practiceSession('Orchard', profiles, source, undefined, { ...parseExtensions(), giveaways: enabled },
    undefined, new Set(['staff', 'member', 'orchard', 'blocked']))
}

function ended() {
  const exercise = session()
  const { giveaways, cases } = exercise
  giveaways.create(staff, prize)
  giveaways.schedule(staff, 1, 1)
  cases.advance(staff, 2)
  giveaways.activate(staff, 1, 2)
  for (const actor of players) giveaways.enter(actor, 1, 0)
  cases.issue(staff, 'elder', { type: 'timeout', minutes: 5, reason: 'Pause' })
  cases.advance(staff, 3)
  giveaways.end(staff, 1, 8)
  return exercise
}

test('trusted roles, independent entries, exact deadlines and cancellation survive practice replay', () => {
  const profiles = roster()
  assert.deepEqual(profiles[1].roleIds, ['member', 'orchard'])
  const { giveaways: view, giveawaysEnabled, cases, progress } = session(undefined, true, profiles)
  assert.equal(giveawaysEnabled, true)
  assert.throws(() => view.create('apple', prize), /staff/)
  const id = view.create(staff, prize)
  assert.deepEqual(view.list('apple'), [])
  view.schedule(staff, id, 1)
  cases.advance(staff, 1)
  assert.throws(() => view.activate(staff, id, 2), /window/)
  cases.advance(staff, 1)
  view.activate(staff, id, 2)
  for (const actor of ['guest', 'excluded']) {
    assert.equal(view.list(actor)[0].canEnter, false)
    assert.throws(() => view.enter(actor, id, 0), /roles/)
  }
  const a = view.list('apple')[0]
  const b = view.list('berry')[0]
  view.enter('apple', id, a.entryRevision)
  view.enter('berry', id, b.entryRevision)
  assert.throws(() => view.enter('apple', id, 0), /latest/)
  assert.throws(() => view.enter('apple', id, 1), /already/)
  view.withdraw('apple', id, 1)
  cases.issue(staff, 'apple', { type: 'timeout', minutes: 2, reason: 'Pause' })
  assert.throws(() => view.enter('apple', id, 2), /timeout/)
  const restored = session(progress.serialize())
  restored.cases.advance(staff, 2)
  const { giveaways } = restored
  assert.throws(() => giveaways.enter('apple', id, 0), /latest/)
  giveaways.enter('apple', id, 2)
  assert.throws(() => giveaways.end(staff, id, 7), /window/)
  restored.cases.advance(staff, 1)
  assert.throws(() => giveaways.enter('date', id, 0), /closed/)
  assert.throws(() => giveaways.withdraw('apple', id, 3), /closed/)
  assert.throws(() => giveaways.end(staff, id, 6), /latest/)
  giveaways.end(staff, id, 7)
  restored.cases.issue(staff, 'berry', { type: 'timeout', minutes: 1, reason: 'Pause' })
  assert.throws(() => giveaways.draw(staff, id, 8), /Need 2, found 1/)
  giveaways.cancel(staff, id, 8)
  const saved = restored.progress.serialize()
  const resumed = session(saved)
  assert.equal(resumed.giveaways.list('berry')[0].status, 'Cancelled')
  assert.deepEqual(resumed.giveaways.history(staff, id), giveaways.history(staff, id))
  assert.equal(resumed.progress.serialize(), saved)
})

test('replay consumes no randomness and preserves distinct draws, private reasons and personal announcements', t => {
  const samples = [1, 1, 0, 0]
  const source = t.mock.method(globalThis.crypto, 'getRandomValues', (buffer: Uint32Array) => {
    buffer[0] = samples.shift()!
    return buffer
  })
  const { giveaways, progress } = ended()
  assert.throws(() => Reflect.apply(giveaways.draw, null, [staff, 1, 9, ['apple', 'berry']]), invalid)
  const first = giveaways.draw(staff, 1, 9)
  assert.deepEqual(first, ['berry', 'date'])
  first.pop()
  const saved = progress.serialize()
  const resumed = session(saved)
  const view = resumed.giveaways
  assert.equal(source.mock.callCount(), 2)
  assert.deepEqual(view.history(staff, 1), giveaways.history(staff, 1))
  assert.match(view.list('date')[0].announcement!, /Simulated draw.*You won!/)
  assert.throws(() => view.draw(staff, 1, 10), /status/)
  assert.throws(() => view.reroll('apple', 1, 10, reason), /staff/)
  assert.throws(() => view.reroll(staff, 1, 9, reason), /latest/)
  assert.throws(() => view.reroll(staff, 1, 10, '  '), /reason/)
  assert.throws(() => Reflect.apply(view.reroll, null, [staff, 1, 10, reason, ['elder']]), invalid)
  assert.equal(resumed.progress.serialize(), saved)
  assert.deepEqual(view.reroll(staff, 1, 10, reason), ['apple', 'cherry'])
  const rerolled = resumed.progress.serialize()
  const disabled = session(rerolled, false)
  const restored = disabled.giveaways
  assert.equal(source.mock.callCount(), 4)
  assert.deepEqual(restored.history(staff, 1), view.history(staff, 1))
  assert.deepEqual(restored.history(staff, 1).slice(-2), [
    { type: 'draw', id: 1, actor: staff, at: 5, revision: 10, eligible: players.slice(0, 4), winners: ['berry', 'date'] },
    { type: 'reroll', id: 1, actor: staff, at: 5, revision: 11, eligible: ['apple', 'cherry'], winners: ['apple', 'cherry'], reason },
  ])
  assert.match(restored.list('apple')[0].announcement!, /Simulated reroll.*You won!/)
  assert.match(restored.list('date')[0].announcement!, /not selected/)
  assert.doesNotMatch(JSON.stringify(restored.list('date')), /declined|apple|cherry|helper|participants/)
  assert.throws(() => restored.history('date', 1), /staff/)
  assert.equal(disabled.progress.serialize(), rerolled)
})

test('V1 exercises with no role lists keep mixed history readable with giveaways switched off', () => {
  const legacy = practiceSession('Orchard', roster().map(({ roleIds, ...profile }) => profile))
  assert.equal(legacy.giveawaysEnabled, false)
  assert.throws(() => legacy.giveaways.create(staff, prize), ModuleDisabled)
  legacy.tickets.open('guest', { category: 'Support', subject: 'Map', message: 'Where?' })
  const old = legacy.progress.serialize()
  assert.equal(session(old).progress.serialize(), old)
  const exercise = session(old)
  const id = exercise.giveaways.create(staff, prize)
  exercise.giveaways.schedule(staff, id, 1)
  exercise.cases.advance(staff, 2)
  exercise.giveaways.activate(staff, id, 2)
  exercise.giveaways.enter('apple', id, 0)
  exercise.giveaways.create(staff, { ...prize, title: 'Private draft' })
  const saved = exercise.progress.serialize()
  const disabled = session(saved, false)
  const view = disabled.giveaways
  assert.equal(disabled.giveawaysEnabled, false)
  assert.equal(view.list('apple').length, 1)
  assert.equal(view.list('apple')[0].entered, true)
  assert.equal(view.list('apple')[0].canWithdraw, false)
  assert.equal(view.list('berry')[0].canEnter, false)
  assert.equal(view.manage(staff, 2)[0].canCancel, false)
  assert.throws(() => view.manage('guest'), /staff/)
  for (const action of [
    () => view.create(staff, prize), () => view.schedule(staff, 2, 1), () => view.activate(staff, 2, 1),
    () => view.enter('berry', id, 0), () => view.withdraw('apple', id, 1), () => view.end(staff, id, 4),
    () => view.cancel(staff, id, 4), () => view.draw(staff, id, 4), () => view.reroll(staff, id, 4, reason),
  ]) assert.throws(action, ModuleDisabled)
  assert.equal(disabled.progress.serialize(), saved)
  disabled.tickets.act(staff, 1, { type: 'claim' })
  const resumed = session(disabled.progress.serialize())
  assert.equal(resumed.tickets.transcript('guest', 1).assigned, staff)
  resumed.giveaways.withdraw('apple', id, 1)
  assert.equal(resumed.giveaways.create(staff, { ...prize, title: 'Second round' }), 3)
})

test('malformed and forged draws, staff claims, pools, roles and revisions fail even on disabled import', t => {
  t.mock.method(globalThis.crypto, 'getRandomValues', (buffer: Uint32Array) => buffer.fill(0))
  const { giveaways, progress } = ended()
  giveaways.draw(staff, 1, 9)
  giveaways.reroll(staff, 1, 10, reason)
  const saved = progress.serialize()
  const data = JSON.parse(saved)
  const rows = data.actions.slice(0, -2)
  const [draw, reroll] = data.actions.slice(-2)
  const rejected = (actions: unknown[]) => {
    const source = JSON.stringify({ ...data, actions })
    for (const enabled of [true, false]) assert.throws(() => session(source, enabled), invalid)
  }
  for (const patch of [
    { actor: 'apple' }, { actor: 'missing' }, { staff: true }, { roleIds: ['staff'] }, { revision: 9 }, { at: 6 },
    { type: 'reroll', reason }, { winners: ['guest', 'apple'] }, { winners: ['elder', 'berry'] },
    { winners: ['apple', 'berry'] },
    { winners: ['apple', 'apple'] }, { winners: ['apple'] }, { winners: [] }, { eligible: players },
    { eligible: ['apple', 'guest', 'cherry', 'date'] }, { eligible: ['apple', 'cherry', 'berry', 'date'] },
  ]) rejected([...rows, [draw[0], { ...draw[1], ...patch }, draw[2]]])
  for (const patch of [{ reason: '' }, { actor: 'berry' }, { winners: draw[1].winners }, { revision: 10 }]) {
    rejected([...rows, draw, [reroll[0], { ...reroll[1], ...patch }, reroll[2]]])
  }
  for (const positions of [null, [], [0], [0, 0, 0], [1, 0], [0, 3], [0, '0'], [0, 1.5]]) {
    rejected([...rows, [draw[0], draw[1], positions]])
  }
  for (const extra of [[draw[0]], [...draw, 'extra'], [draw[0], staff, 1, 9], ['giveaway.history', staff, 1]]) {
    rejected([...rows, extra])
  }
  rejected([...rows, draw, draw])
  rejected([['giveaway.create', 'guest', prize]])
  rejected([['giveaway.create', staff, { ...prize, staff: true }]])
  rejected([...rows.slice(0, 4), ['giveaway.enter', 'guest', 1, 0, ['orchard']]])
  rejected([...rows.slice(0, 4), ['giveaway.enter', 'excluded', 1, 0]])
  const profiles = roster()
  profiles[1].roleIds = ['member'] // Same V1 rank and staff flag, different trusted eligibility.
  assert.throws(() => session(saved, false, profiles), invalid)
  data.roster[1][1] = true
  assert.throws(() => session(JSON.stringify(data)), /profile setup/)
  assert.equal(progress.serialize(), saved)
})

test('a full exercise cannot commit an unrecorded draw', t => {
  t.mock.method(globalThis.crypto, 'getRandomValues', (buffer: Uint32Array) => buffer.fill(0))
  const { giveaways, progress } = ended()
  const input = { ...prize, title: 'Later', startsAt: 6, endsAt: 10 }
  const row = JSON.stringify(['giveaway.create', staff, input])
  const room = practiceByteLimit - Buffer.byteLength(progress.serialize()) - Buffer.byteLength(row) - 10
  giveaways.create(staff, { ...input, title: input.title + ' '.repeat(room) })
  const saved = progress.serialize()
  assert.throws(() => giveaways.draw(staff, 1, 9), /Simulation full/)
  assert.equal(progress.serialize(), saved)
  assert.equal(giveaways.manage(staff, 1)[0].status, 'Ended')
  assert.deepEqual(session(saved).giveaways.history(staff, 1), giveaways.history(staff, 1))
})

test('import validates required and excluded roles against the trusted fixture even when disabled', () => {
  const { giveaways, progress } = session()
  giveaways.create(staff, prize)
  const saved = progress.serialize()
  for (const field of ['requiredRoleIds', 'excludedRoleIds']) {
    const input = { ...prize, [field]: ['unknown'] }
    assert.throws(() => giveaways.create(staff, { ...input, title: 'Unknown role' }), /existing giveaway roles/)
    const source = JSON.stringify({ ...JSON.parse(saved), actions: [['giveaway.create', staff, input]] })
    for (const enabled of [true, false]) {
      assert.throws(() => session(source, enabled), invalid)
      assert.equal(session(saved, enabled).giveaways.manage(staff).length, 1)
    }
  }
})
