import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ModuleDisabled, parseExtensions, SetupError } from '@reaperdxni/discord-core'
import {
  createGiveaways, giveawayLabel, giveawayState, restoreGiveaways, type GiveawayInput, type RandomIndex,
} from '@reaperdxni/discord-community'

const enabled = { ...parseExtensions(), giveaways: true }
const prize: GiveawayInput = {
  title: 'Orchard fair', prize: 'Fictional pear badge', startsAt: 5, endsAt: 10, winnerCount: 2,
}
const actors = ['apple', 'berry', 'cherry', 'date', 'elderberry', 'fig']
const moderator = 'moderator'
const reason = 'Previous winners declined their badges.'

function setup(randomIndex: RandomIndex = () => 0) {
  const members = actors.map(id => ({ id, staff: false, roleIds: ['orchard', 'member'] }))
  const staff = { id: moderator, staff: true, roleIds: ['staff'] }
  const profiles = [staff, ...members]
  const muted = new Set<string>()
  const clock = { at: 1 }
  const settings = { ...enabled }
  const restore = (state: unknown) =>
    restoreGiveaways(profiles, actor => muted.has(actor), () => clock.at, settings, state, randomIndex)
  return { ...restore({ version: 1, events: [] }), restore, profiles, staff, members, clock, muted, settings }
}

function ended(randomIndex?: RandomIndex) {
  const session = setup(randomIndex)
  const { service, clock } = session
  const id = service.create(moderator, { ...prize, requiredRoleIds: ['orchard', 'member'], excludedRoleIds: ['blocked'] })
  clock.at = 5
  service.activate(moderator, id, 1)
  for (const actor of actors) service.enter(actor, id, 0)
  clock.at = 10
  service.end(moderator, id, 8)
  return { ...session, id }
}

test('staff schedule and activate at the exact start, close registration at the exact deadline and record the end', () => {
  const { service, snapshot, restore, clock } = setup()
  const id = service.create(moderator, prize)
  assert.equal(id, 1)
  assert.equal(service.manage(moderator)[0].status, 'Draft')
  assert.deepEqual(service.list('apple'), [])
  assert.throws(() => service.enter('apple', id, 0), /unavailable/)
  assert.throws(() => service.withdraw('apple', id, 0), /unavailable/)
  service.schedule(moderator, id, 1)
  assert.equal(service.list('apple')[0].status, 'Scheduled')
  assert.throws(() => service.schedule(moderator, id, 2), /status/)
  clock.at = 4
  assert.throws(() => service.activate(moderator, id, 2), /window/)
  assert.throws(() => service.enter('apple', id, 0), /closed/)
  clock.at = 5
  assert.equal(service.manage(moderator)[0].canActivate, true)
  assert.throws(() => service.activate(moderator, id, 1), /latest/)
  service.activate(moderator, id, 2)
  assert.equal(service.list('apple')[0].status, 'Active')
  assert.equal(service.list('apple')[0].canEnter, true)
  service.enter('apple', id, 0)
  clock.at = 9
  service.withdraw('apple', id, 1)
  service.enter('berry', id, 0)
  assert.throws(() => service.end(moderator, id, 6), /window/)
  assert.throws(() => service.draw(moderator, id, 6), /status/)
  clock.at = 10
  assert.equal(service.list('berry')[0].canWithdraw, false)
  assert.equal(service.list('cherry')[0].canEnter, false)
  assert.throws(() => service.withdraw('berry', id, 1), /closed/)
  assert.throws(() => service.enter('apple', id, 2), /closed/)
  assert.throws(() => service.end(moderator, id, 5), /latest/)
  service.end(moderator, id, 6)
  assert.equal(service.list('berry')[0].status, 'Ended')
  assert.equal(service.manage(moderator)[0].canDraw, false)
  assert.throws(() => service.end(moderator, id, 7), /status/)
  assert.throws(() => service.draw(moderator, id, 7), /Need 2, found 1/)
  assert.deepEqual(service.history(moderator, id).map(row => row.type),
    ['create', 'schedule', 'activate', 'enter', 'withdraw', 'enter', 'end'])
  assert.deepEqual(restore(snapshot()).service.manage(moderator), service.manage(moderator))
})

test('draft, scheduled, active and ended cancellations are terminal and preserve each previous audience', () => {
  const { clock, service, snapshot, restore } = setup()
  for (const title of ['Private draft', 'Scheduled', 'Active', 'Ended', 'Missed']) service.create(moderator, { ...prize, title })
  service.cancel(moderator, 1, 1)
  service.schedule(moderator, 2, 1)
  service.cancel(moderator, 2, 2)
  service.schedule(moderator, 5, 1)
  clock.at = 5
  service.activate(moderator, 3, 1)
  service.enter('apple', 3, 0)
  service.cancel(moderator, 3, 3)
  service.activate(moderator, 4, 1)
  clock.at = 10
  service.end(moderator, 4, 2)
  service.cancel(moderator, 4, 3)
  assert.throws(() => service.activate(moderator, 5, 2), /window/)
  service.end(moderator, 5, 2)
  service.cancel(moderator, 5, 3)
  const restored = restore(snapshot()).service
  assert.deepEqual(restored.list('apple').map(row => row.id), [2, 3, 4, 5])
  assert.equal(restored.list('apple')[1].participantCount, 1)
  for (const { id, revision, status } of restored.manage(moderator)) {
    assert.equal(status, 'Cancelled')
    for (const method of ['schedule', 'activate', 'end', 'draw', 'cancel'] as const) {
      assert.throws(() => restored[method](moderator, id, revision), /status/)
    }
    assert.throws(() => restored.reroll(moderator, id, revision, reason), /status/)
    assert.throws(() => restored.enter('fig', id, 0), SetupError)
  }
})

test('member revisions isolate concurrent entries, stale retries fail and role loss still allows withdrawal', () => {
  const { service, members, clock, muted, snapshot, restore } = setup()
  const id = service.create(moderator, { ...prize, requiredRoleIds: ['orchard', 'member'], excludedRoleIds: ['blocked', 'other'] })
  clock.at = 5
  service.activate(moderator, id, 1)
  members[0].roleIds.pop()
  members[1].roleIds.push('other')
  muted.add('cherry')
  for (const actor of ['apple', 'berry', 'cherry']) {
    assert.equal(service.list(actor)[0].eligible, false)
    assert.throws(() => service.enter(actor, id, 0), SetupError)
  }
  members[0].roleIds.push('member')
  members[1].roleIds.pop()
  const a = service.list('apple')[0]
  const b = service.list('berry')[0]
  service.enter('apple', id, a.entryRevision)
  service.enter('berry', id, b.entryRevision)
  assert.equal(service.list('cherry')[0].participantCount, 2)
  assert.equal(service.list('cherry')[0].entryRevision, 0)
  assert.throws(() => service.enter('apple', id, 0), /latest/)
  assert.throws(() => service.enter('apple', id, 1), /already/)
  assert.throws(() => service.withdraw('fig', id, 0), /No giveaway/)
  muted.add('apple')
  assert.throws(() => service.withdraw('apple', id, 1), /timeout/)
  assert.equal(service.list('apple')[0].canWithdraw, false)
  muted.delete('apple')
  members[0].roleIds.pop()
  assert.equal(service.list('apple')[0].canWithdraw, true)
  service.withdraw('apple', id, 1)
  members[0].roleIds.push('member')
  const resumed = restore(snapshot()).service
  assert.throws(() => resumed.enter('apple', id, 0), /latest/)
  resumed.enter('apple', id, 2)
  assert.throws(() => resumed.withdraw('apple', id, 1), /latest/)
  assert.deepEqual(resumed.manage(moderator)[0].participants, ['berry', 'apple'])
})

test('draws recheck all roles, active timeouts and departures before sampling without partial results', () => {
  const calls: number[] = []
  const { service, snapshot, id, members, profiles, muted } = ended(limit => {
    calls.push(limit)
    return limit - 1
  })
  members[0].roleIds.pop()
  members[1].roleIds.push('blocked')
  profiles.pop()
  muted.add('date')
  muted.add('cherry')
  const before = snapshot()
  assert.equal(service.manage(moderator)[0].eligibleCount, 1)
  assert.throws(() => service.draw(moderator, id, 9), /Need 2, found 1/)
  assert.deepEqual(snapshot(), before)
  assert.deepEqual(calls, [])
  muted.delete('date')
  assert.deepEqual(service.draw(moderator, id, 9), ['elderberry', 'date'])
  assert.deepEqual(calls, [2, 1])
  assert.equal(service.manage(moderator)[0].participantCount, 6)
  assert.equal(service.manage(moderator)[0].eligibleCount, 0)
  members[0].roleIds.push('member')
  muted.delete('cherry')
  assert.deepEqual(service.reroll(moderator, id, 10, reason), ['cherry', 'apple'])
})

test('draw and reasoned reroll preserve private history and simulate personal announcements across restarts', () => {
  let calls = 0
  const { service, id, snapshot, restore, profiles, members } = ended(() => {
    calls++
    return 0
  })
  assert.equal(service.list('apple')[0].announcement, null)
  assert.throws(() => service.reroll(moderator, id, 9, reason), /status/)
  assert.deepEqual(service.draw(moderator, id, 9), ['apple', 'fig'])
  assert.equal(service.list('apple')[0].status, 'Drawn')
  assert.match(service.list('apple')[0].announcement!, /You won!/)
  assert.match(service.list('berry')[0].announcement!, /not selected/)
  assert.equal(service.manage(moderator)[0].canReroll, true)
  const before = snapshot()
  for (const text of ['', ' ', '\u200b', 'x'.repeat(501), 'line\nbreak']) {
    assert.throws(() => service.reroll(moderator, id, 10, text), /reason/)
  }
  assert.throws(() => service.draw(moderator, id, 9), /latest/)
  assert.throws(() => service.draw(moderator, id, 10), /status/)
  assert.throws(() => service.cancel(moderator, id, 10), /status/)
  assert.throws(() => service.reroll('apple', id, 10, reason), /staff/)
  assert.throws(() => service.reroll(moderator, id, 9, reason), /latest/)
  assert.equal(calls, 2)
  assert.deepEqual(snapshot(), before)
  assert.deepEqual(service.reroll(moderator, id, 10, reason), ['berry', 'elderberry'])
  const memberView = service.list('apple')[0]
  assert.equal(memberView.won, false)
  assert.match(memberView.announcement!, /Simulated reroll/)
  assert.equal(service.list('berry')[0].won, true)
  assert.doesNotMatch(JSON.stringify(memberView), /apple|fig|berry|moderator|declined|participants|winners/)
  assert.deepEqual(service.manage(moderator)[0].winners, ['berry', 'elderberry'])
  members[0].roleIds.pop()
  profiles.pop()
  const saved = JSON.parse(JSON.stringify(snapshot()))
  const resumed = restore(saved)
  assert.deepEqual(resumed.snapshot(), snapshot())
  assert.deepEqual(resumed.service.history(moderator, id).slice(-2), [
    { type: 'draw', id, at: 10, actor: moderator, revision: 10, eligible: actors, winners: ['apple', 'fig'] },
    { type: 'reroll', id, at: 10, actor: moderator, revision: 11,
      eligible: ['berry', 'cherry', 'date', 'elderberry'], winners: ['berry', 'elderberry'], reason },
  ])
  assert.equal(calls, 4)
  assert.throws(() => resumed.service.draw(moderator, id, 11), /status/)
  assert.deepEqual(resumed.service.reroll(moderator, id, 11, reason), ['cherry', 'date'])
  assert.throws(() => resumed.service.reroll(moderator, id, 12, reason), /Need 2, found 0/)
  assert.equal(calls, 6)
})

test('staff actions and participant details use the current trusted identity, staff role and timeout', () => {
  const { service, id, muted, staff, snapshot } = ended()
  const before = snapshot()
  muted.add(moderator)
  for (const actor of [moderator, 'unknown', 'berry']) {
    assert.throws(() => service.create(actor, prize), SetupError)
    assert.throws(() => service.history(actor, id), SetupError)
    assert.throws(() => service.manage(actor), SetupError)
    for (const method of ['schedule', 'activate', 'end', 'draw', 'cancel'] as const) {
      assert.throws(() => service[method](actor, id, 9), /staff|timeout|Unknown/)
    }
    assert.throws(() => service.reroll(actor, id, 9, reason), /staff|timeout|Unknown/)
  }
  assert.throws(() => service.list('unknown'), /Unknown/)
  assert.throws(() => service.enter('unknown', id, 0), /Unknown/)
  assert.throws(() => service.withdraw('unknown', id, 0), /Unknown/)
  muted.clear()
  staff.staff = false
  assert.throws(() => service.manage(moderator, id), /staff/)
  assert.throws(() => service.draw(moderator, id, 9), /staff/)
  assert.deepEqual(snapshot(), before)
})

test('the extension defaults off, disabled replay retains authorized reads and every mutation fails closed', () => {
  const { service, id, settings, profiles, restore, snapshot } = ended()
  service.draw(moderator, id, 9)
  const before = snapshot()
  settings.giveaways = false
  const disabled = restore(before)
  for (const current of [service, disabled.service]) {
    assert.deepEqual(current.history(moderator, id), before.events)
    assert.throws(() => current.history('apple', id), /staff/)
    assert.equal(current.manage(moderator)[0].canReroll, false)
    assert.equal(current.list('apple')[0].won, true)
    assert.throws(() => current.create(moderator, prize), ModuleDisabled)
    for (const method of ['schedule', 'activate', 'end', 'draw', 'cancel'] as const) {
      assert.throws(() => current[method](moderator, id, 10), ModuleDisabled)
    }
    assert.throws(() => current.reroll(moderator, id, 10, reason), ModuleDisabled)
    assert.throws(() => current.enter('apple', id, 0), ModuleDisabled)
    assert.throws(() => current.withdraw('apple', id, 1), ModuleDisabled)
  }
  assert.deepEqual(disabled.snapshot(), before)
  assert.deepEqual(snapshot(), before)
  assert.throws(() => createGiveaways(profiles, () => false, () => 1).create(moderator, prize), ModuleDisabled)
})

test('bad drafts, profiles, IDs, retries and invalid clocks leave the event stream untouched', () => {
  const { service, profiles, clock, snapshot } = setup()
  assert.throws(() => createGiveaways([...profiles, profiles[0]], () => false, () => 1), /duplicate/)
  for (const patch of [{ id: ' ' }, { roleIds: ['a', 'a'] }, { roleIds: ['bad id'] }]) {
    assert.throws(() => createGiveaways([{ ...profiles[0], ...patch }], () => false, () => 1), SetupError)
  }
  for (const patch of [
    { title: '' }, { title: 'x'.repeat(101) }, { title: 'two\nlines' }, { prize: '\u202eabc' },
    { prize: ' ' }, { prize: 'x'.repeat(501) }, { winnerCount: 0 }, { winnerCount: 101 }, { winnerCount: 1.5 },
    { startsAt: 0 }, { startsAt: 10 }, { startsAt: NaN }, { endsAt: 4 }, { endsAt: Infinity },
    { requiredRoleIds: ['bad id'] }, { excludedRoleIds: ['a', 'a'] }, { requiredRoleIds: ['a'], excludedRoleIds: ['a'] },
    { staff: true }, { prizeKey: 'not-accepted' },
  ]) assert.throws(() => service.create(moderator, { ...prize, ...patch }), SetupError)
  const id = service.create(moderator, prize)
  assert.equal(id, 1)
  assert.equal(giveawayLabel(id), 'GIVE-0001')
  assert.throws(() => giveawayLabel(0), SetupError)
  assert.throws(() => service.create(moderator, { ...prize, title: ' ORCHARD FAIR ' }), /already exists/)
  assert.throws(() => service.manage(moderator, -1), /unavailable/)
  const before = snapshot()
  for (const at of [0, -1, 1.5, NaN, Infinity]) {
    clock.at = at
    assert.throws(() => service.schedule(moderator, id, 1), /clock/)
    assert.throws(() => service.create(moderator, prize), /clock/)
  }
  assert.deepEqual(snapshot(), before)
})

test('a selection failure rolls back the full draw or reroll, including every tentative winner', () => {
  let fail = true
  const { service, snapshot, id } = ended(limit => fail && limit % 2 === 1 ? limit : 0)
  const before = snapshot()
  assert.throws(() => service.draw(moderator, id, 9), /selection/)
  assert.deepEqual(snapshot(), before)
  fail = false
  assert.deepEqual(service.draw(moderator, id, 9), ['apple', 'fig'])
  const after = snapshot()
  fail = true
  assert.throws(() => service.reroll(moderator, id, 10, reason), /selection/)
  assert.deepEqual(snapshot(), after)
  assert.equal(service.list('apple')[0].won, true)
  fail = false
  assert.deepEqual(service.reroll(moderator, id, 10, reason), ['berry', 'elderberry'])
})

test('replay rejects out-of-order or forged transitions, duplicate entries, altered pools and invalid winners', () => {
  const { service, snapshot, restore, id } = ended()
  service.draw(moderator, id, 9)
  service.reroll(moderator, id, 10, reason)
  assert.ok(giveawayState.safeParse(snapshot()).success)
  const invalid = { message: 'Invalid giveaway history.' }
  const rejected = (index: number, patch: object) => {
    const copy = snapshot()
    Object.assign(copy.events[index], patch)
    assert.throws(() => restore(copy), invalid)
  }
  rejected(0, { id: 2 })
  rejected(0, { input: { ...prize, endsAt: 5 } })
  rejected(0, { extra: 'private' })
  rejected(1, { at: 4 })
  rejected(1, { type: 'cancel' })
  rejected(2, { at: 10 })
  rejected(2, { entryRevision: 2 })
  rejected(3, { actor: 'apple' })
  rejected(3, { type: 'withdraw' })
  rejected(3, { at: 4 })
  rejected(8, { at: 9 })
  rejected(8, { revision: 10 })
  rejected(9, { type: 'reroll', reason })
  rejected(9, { winners: ['fig'] })
  rejected(9, { winners: ['fig', 'fig'] })
  rejected(9, { winners: ['fig', 'missing'] })
  rejected(9, { eligible: ['fig', 'missing', 'apple'] })
  rejected(9, { eligible: ['fig', 'apple', 'apple'] })
  rejected(9, { eligible: ['fig', 'berry'] })
  rejected(10, { eligible: actors })
  const secondDraw = snapshot()
  const reroll = secondDraw.events.pop()!
  assert.ok(reroll.type === 'reroll')
  const { reason: _reason, ...details } = reroll
  secondDraw.events.push({ ...details, type: 'draw' })
  assert.throws(() => restore(secondDraw), invalid)
  rejected(10, { reason: ' ' })
  rejected(10, { winners: ['apple', 'cherry'] })
  assert.throws(() => restore({ ...snapshot(), version: 2 }), invalid)
  assert.throws(() => restore({ ...snapshot(), private: true }), invalid)
})

test('callers cannot change history through returned winners, inputs, member or staff views or snapshots', () => {
  const { service, snapshot, restore, id } = ended()
  const winners = service.draw(moderator, id, 9)
  const original = snapshot()
  winners.pop()
  const saved = snapshot()
  const resumed = restore(saved)
  saved.events.pop()
  resumed.snapshot().events.pop()
  resumed.service.list('apple')[0].input.requiredRoleIds.pop()
  resumed.service.manage(moderator)[0].participants.pop()
  resumed.service.manage(moderator)[0].winners.pop()
  resumed.service.history(moderator, id)[0].revision = 88
  assert.deepEqual(resumed.snapshot(), original)
  assert.deepEqual(resumed.service.manage(moderator), service.manage(moderator))
  assert.deepEqual(service.manage(moderator)[0].winners, ['apple', 'fig'])
})
