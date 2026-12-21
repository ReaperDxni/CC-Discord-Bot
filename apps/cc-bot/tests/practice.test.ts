import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseExtensions, schema } from '@reaperdxni/discord-core'
import type { PermissionFixture } from '@reaperdxni/discord-core/permissions'
import { createPractice, practicePreview } from '../src/practice.ts'
import { checkDenied, exercises, managed } from './practice-actions.ts'

function example() {
  const config = schema.parse({
    version: 1, server: { name: 'Lab', description: '' },
    roles: [{ id: 'role-cc-moderator', name: 'Helper' }, { id: 'guest', name: 'CC Moderator' }],
    categories: [{ id: 'public', name: 'Open', access: 'standard', roles: [], channels: [
      { id: 'text', name: 'chat', type: 'text' }, { id: 'voice', name: 'meet', type: 'voice' },
    ] }],
  })
  const fixture: PermissionFixture = {
    version: 1, everyone: ['ViewChannel', 'Connect', 'SendMessages'], overwrites: [],
    roles: ['role-cc-moderator', '@bot', 'guest'].map(id => ({ id, permissions: [] })),
    members: [{ id: 'helper', roleIds: ['role-cc-moderator'] }, { id: 'sample', roleIds: ['guest'] }],
  }
  return { config, fixture }
}

test('timeout blocks replies, new requests and simulated posting and voice until expiry', () => {
  const { config, fixture } = example()
  const original = structuredClone(fixture)
  const { tickets, cases, access } = createPractice(config, fixture)
  const profile = () => access(config).find(member => member.id === 'sample')
  const baseline = { id: 'sample', posting: 1, voice: 1 }
  assert.deepEqual(profile(), baseline)
  const open = () => tickets.open('sample', { category: 'Bug report', subject: 'Issue', message: 'Details' })
  const id = open()
  const reply = () => tickets.act('sample', id, { type: 'reply', message: 'More details' })
  assert.throws(() => cases.history('sample'))
  cases.issue('helper', 'sample', { type: 'timeout', minutes: 10, reason: 'Sample' })
  assert.deepEqual(profile(), { ...baseline, posting: 0, voice: 0 })
  assert.throws(open)
  assert.throws(reply)
  assert.equal(tickets.transcript('sample', id).history.length, 1)
  cases.advance('helper', 10)
  reply()
  assert.deepEqual(profile(), baseline)
  assert.deepEqual(fixture, original)
  config.roles[0].id = 'replacement'
  assert.throws(profile, /role/)
})

test('practice runs without credentials, rejects options and requires a role ID match', () => {
  const { config, fixture } = example()
  assert.match(practicePreview(config, fixture, []), /1 → 0 → 1/)
  assert.throws(() => practicePreview(config, fixture, ['--live']))
  fixture.members[0].roleIds = []
  assert.throws(() => practicePreview(config, fixture, []), /moderator/)
})

test('legacy applications replay only during import, regardless of the V1 switch', () => {
  const { config, fixture } = example()
  const form = { availability: 'Friday', motivation: 'Testing' }
  const decision = { status: 'Approved' as const, reason: 'Welcome' }
  for (const bot of [undefined, managed(), managed('playtesting')]) {
    const source = createPractice(config, fixture, undefined, bot)
    const data = JSON.parse(source.progress.serialize())
    data.actions = [['application.submit', 'sample', form], ['application.review', 'helper', 1, decision]]
    const saved = JSON.stringify(data)
    const restored = createPractice(config, fixture, saved, bot)
    assert.equal(restored.applications.list('sample')[0].status, 'Approved')
    assert.throws(() => source.applications.submit('sample', form), /disabled/)
    assert.throws(() => restored.applications.submit('sample', form), /disabled/)
    assert.throws(() => restored.applications.review('helper', 1, decision), /disabled/)
    assert.throws(() => restored.applications.withdraw('sample', 1), /disabled/)
    assert.equal(restored.progress.serialize(), saved)
    data.actions[1][1] = 'sample'
    assert.throws(() => createPractice(config, fixture, JSON.stringify(data), bot), /Invalid offline/)
    data.actions = [['application.submit', 'sample', { ...form, status: 'Approved' }]]
    assert.throws(() => createPractice(config, fixture, JSON.stringify(data), bot), /Invalid offline/)
  }
})

test('timeouts suspend participation across all exercises until expiry', () => {
  const { config, fixture } = example()
  const { cases, activities, applications } = createPractice(config, fixture)
  const event = activities.schedule('helper', { title: 'Event', capacity: 2, startsIn: 15 })
  const poll = activities.ask('helper', { question: 'Play?', options: ['Yes', 'No'], closesIn: 5 })
  cases.issue('helper', 'sample', { type: 'timeout', minutes: 5, reason: 'Exercise' })
  assert.throws(() => activities.register('sample', event))
  assert.throws(() => activities.vote('sample', poll, 1))
  assert.throws(() => applications.submit('sample', { availability: 'Any', motivation: 'Test' }))
  cases.advance('helper', 5)
  activities.register('sample', event)
  assert.equal(activities.events('sample')[0].place, 'Going')
  assert.equal(activities.polls('sample')[0].closed, true)
})

test('simulation history restores all modules and continues IDs, deadlines and private visibility', () => {
  const { config, fixture } = example()
  fixture.members.push({ id: 'guest', roleIds: [] })
  const original = createPractice(config, fixture)
  const { tickets, activities, cases } = original
  const input = { category: 'Support' as const, subject: 'Map', message: 'Where?' }
  const id = tickets.open('sample', input)
  input.subject = 'Changed outside session'
  tickets.act('helper', id, { type: 'claim' })
  tickets.act('helper', id, { type: 'reply', message: 'Here' })
  const event = activities.schedule('helper', { title: 'Lab', startsIn: 30, capacity: 1 })
  activities.register('sample', event)
  activities.register('guest', event)
  const poll = activities.ask('helper', { question: 'Where?', options: ['A', 'B'], closesIn: 5 })
  activities.vote('sample', poll, 1)
  const warning = cases.issue('helper', 'sample', { type: 'warning', reason: 'Example' })
  cases.revoke('helper', warning, 'Resolved')
  cases.issue('helper', 'sample', { type: 'timeout', minutes: 5, reason: 'Test' })
  cases.advance('helper', 3)
  const legacy = JSON.parse(original.progress.serialize())
  legacy.actions.splice(8, 0,
    ['application.submit', 'sample', { availability: 'Friday', motivation: 'Testing' }],
    ['application.review', 'helper', 1, { status: 'Approved', reason: 'Welcome' }])
  const saved = JSON.stringify(legacy)
  const restored = createPractice(config, fixture, saved)
  assert.equal(restored.progress.serialize(), saved)
  assert.equal(restored.tickets.transcript('helper', id).subject, 'Map')
  assert.deepEqual(restored.tickets.list('guest'), [])
  assert.deepEqual(restored.applications.list('guest'), [])
  assert.equal(restored.applications.list('sample')[0].status, 'Approved')
  assert.deepEqual(restored.cases.history('helper'), cases.history('helper'))
  assert.throws(() => restored.activities.leave('sample', event))
  assert.equal(restored.progress.serialize(), saved)
  restored.cases.advance('helper', 2)
  assert.equal(restored.activities.polls('sample')[0].closed, true)
  assert.equal(restored.activities.polls('sample')[0].selected, 1)
  restored.activities.leave('sample', event)
  assert.equal(restored.activities.events('guest')[0].place, 'Going')
  assert.equal(restored.tickets.open('sample', input), 2)
  assert.equal(original.cases.minute, 3)
  assert.equal(createPractice(config, fixture, restored.progress.serialize()).cases.minute, 5)
})

test('a disabled poll restores alongside a usable ticket and a private historical application', () => {
  const { config, fixture } = example()
  fixture.members.push({ id: 'guest', roleIds: [] })
  const source = createPractice(config, fixture, undefined, managed())
  const ticket = source.tickets.open('sample', { category: 'Support', subject: 'Map', message: 'Where?' })
  const poll = source.activities.ask('helper', { question: 'Where?', options: ['Forest', 'Coast'], closesIn: 5 })
  source.activities.vote('sample', poll, 1)
  const data = JSON.parse(source.progress.serialize())
  data.actions.push(['application.submit', 'sample', { availability: 'Friday', motivation: 'Testing' }])
  const saved = JSON.stringify(data)
  const bot = managed('polls', 'playtesting')
  const { activities, applications, progress, tickets } = createPractice(config, fixture, saved, bot)
  assert.equal(progress.serialize(), saved)
  assert.deepEqual(activities.polls('sample'), source.activities.polls('sample'))
  assert.equal(activities.polls('guest')[0].selected, null)
  assert.equal(applications.list('sample')[0].status, 'Pending')
  assert.deepEqual(applications.list('helper'), applications.list('sample'))
  assert.deepEqual(applications.list('guest'), [])
  assert.throws(() => applications.withdraw('sample', 1), /disabled/)
  assert.throws(() => tickets.transcript('guest', ticket), /unavailable/)
  assert.throws(() => activities.vote('sample', poll, null), /polls module is disabled/)
  assert.throws(() => activities.close('helper', poll), /polls module is disabled/)
  assert.equal(progress.serialize(), saved)
  assert.deepEqual(activities.polls('sample'), source.activities.polls('sample'))
  tickets.act('helper', ticket, { type: 'claim' })
  const next = createPractice(config, fixture, progress.serialize(), bot)
  assert.equal(next.tickets.transcript('sample', ticket).assigned, 'helper')
  assert.equal(next.progress.count, data.actions.length + 1)
})

test('disabled history still validates actors, timeouts, inputs and transitions in order', () => {
  const { config, fixture } = example()
  const bot = managed('moderation', 'polls')
  const active = createPractice(config, fixture, undefined, bot)
  active.tickets.open('sample', { category: 'Support', subject: 'Map', message: 'Where?' })
  const before = active.progress.serialize()
  const data = JSON.parse(before)
  const ask = ['poll.ask', 'helper', { question: 'Where?', options: ['Forest', 'Coast'], closesIn: 5 }]
  const vote = ['poll.vote', 'sample', 1, 0]
  const timeout = ['case.issue', 'helper', 'sample', { type: 'timeout', minutes: 1, reason: 'Pause' }]
  const restore = (...rows: unknown[][]) => createPractice(config, fixture,
    JSON.stringify({ ...data, actions: [...data.actions, ask, ...rows] }), bot)
  for (const rows of [
    [['poll.close', 'sample', 1]], [['poll.vote', 'unknown', 1, 0]], [['poll.vote', 'sample', 1, 2]],
    [[...vote, true]], [timeout, vote], [['poll.close', 'helper', 1], vote], [['clock.advance', 'helper', 5], vote],
  ]) {
    assert.throws(() => restore(...rows), /Invalid offline simulation/)
  }
  assert.equal(restore(timeout, ['clock.advance', 'helper', 1], vote).activities.polls('sample')[0].selected, 0)
  assert.equal(active.progress.serialize(), before)
})

test('moderation replay checks authority, preserves private history and restores appeal effects', () => {
  const { config, fixture } = example()
  fixture.members.push({ id: 'guest', roleIds: [] })
  const { cases, progress } = createPractice(config, fixture, undefined, managed())
  const id = cases.report('guest', 'sample', 'Private report')
  cases.claim('helper', id)
  cases.investigate('helper', id, 'Private note')
  cases.resolve('helper', id, { type: 'timeout', minutes: 5, reason: 'Duplicate posts' })
  assert.throws(() => cases.appeal('guest', id, 'Wrong person'))
  cases.appeal('sample', id, 'Please review')
  const pending = progress.serialize()
  const restored = createPractice(config, fixture, pending, managed())
  assert.equal(restored.progress.count, 5)
  assert.equal(restored.cases.muted('sample'), true)
  assert.deepEqual(restored.cases.history('helper'), cases.history('helper'))
  restored.cases.reviewAppeal('helper', id, { type: 'overturned', reason: 'Different posts' })
  const saved = restored.progress.serialize()
  const reopened = createPractice(config, fixture, saved, managed())
  assert.equal(reopened.progress.count, 6)
  assert.equal(reopened.cases.muted('sample'), false)
  assert.deepEqual(reopened.cases.search('helper'), restored.cases.search('helper'))
  assert.doesNotMatch(JSON.stringify(reopened.cases.ownDecisions('sample')), /Private|guest/)
  const disabled = managed('moderation')
  const readOnly = createPractice(config, fixture, saved, disabled)
  assert.deepEqual(readOnly.cases.history('helper'), reopened.cases.history('helper'))
  assert.doesNotMatch(JSON.stringify(readOnly.cases.ownDecisions('sample')), /Private|guest/)
  for (const [index, actor] of ['sample', 'guest', 'sample', 'guest', 'guest', 'sample'].entries()) {
    const forged = JSON.parse(saved)
    forged.actions[index][1] = actor
    assert.throws(() => createPractice(config, fixture, JSON.stringify(forged), managed()), /Invalid offline simulation/)
    assert.throws(() => createPractice(config, fixture, JSON.stringify(forged), disabled), /Invalid offline simulation/)
  }
  assert.equal(progress.serialize(), pending)
})

test('incompatible profiles, unauthorized actions and invalid archives cannot replace an exercise', () => {
  const { config, fixture } = example()
  const original = createPractice(config, fixture)
  original.cases.advance('helper', 1)
  const saved = original.progress.serialize()
  const data = JSON.parse(saved)
  const restore = (input: unknown) => createPractice(config, fixture, JSON.stringify(input))
  for (const change of [{ offline: false }, { version: 2 }, { server: 'Other' }, { roster: [] },
    { extra: 'unexpected' }, { actions: [['constructor']] }, { actions: [['ticket.open', 'sample', {}]] },
    { actions: [['clock.advance', 'helper', 5, 1]] }, { actions: Array(2001).fill(['clock.advance', 'helper', 1]) },
    { actions: [...data.actions, ['clock.advance', 'sample', 2]] }]) {
    assert.throws(() => restore({ ...data, ...change }))
  }
  assert.throws(() => createPractice(config, fixture, '{"version":1,' + saved.slice(1)), /Duplicate/)
  assert.throws(() => createPractice(config, fixture, saved + ' '.repeat(800_000)), /800 KB/)
  fixture.members[0].roleIds = []
  assert.throws(() => restore(data), /profile setup/)
  assert.equal(original.progress.serialize(), saved)
})

for (const id of exercises) {
  test(id + ' switch permits validated replay and blocks new actions before and after import', () => {
    const { config, fixture } = example()
    fixture.members.push({ id: 'guest', roleIds: [] })
    const session = createPractice(config, fixture, undefined, managed(id))
    const { tickets, activities, cases, applications, progress } = session
    const before = progress.serialize()
    checkDenied({ ...tickets, ...activities, ...cases, ...applications }, id)
    assert.equal(progress.serialize(), before)
    assert.throws(() => cases.advance('guest', 1))
    cases.advance('helper', 1)
    assert.equal(cases.minute, 1)
    assert.equal(progress.count, 1)
    const source = createPractice(config, fixture, progress.serialize(), managed())
    const actions = {
      tickets: () => source.tickets.open('guest', { category: 'Support', subject: 'Map', message: 'Where?' }),
      moderation: () => source.cases.issue('helper', 'guest', { type: 'warning', reason: 'Example' }),
      events: () => source.activities.schedule('helper', { title: 'Weekend', startsIn: 10, capacity: 1 }),
      polls: () => source.activities.ask('helper', { question: 'Choose', options: ['A', 'B'], closesIn: 5 }),
    }
    assert.equal(actions[id](), 1)
    const saved = source.progress.serialize()
    const restored = createPractice(config, fixture, saved, managed(id))
    checkDenied({ ...restored.tickets, ...restored.activities, ...restored.cases, ...restored.applications }, id)
    assert.equal(restored.progress.serialize(), saved)
    assert.equal(createPractice(config, fixture, saved, managed()).progress.serialize(), saved)
    const output = practicePreview(config, fixture, [], managed(id))
    assert.ok(output.includes(id + ' · Disabled'))
    assert.equal(output.includes('Event started'), id !== 'events')
    assert.equal(output.includes('Poll closed'), id !== 'polls')
    assert.equal(output.includes('Ticket #'), id !== 'tickets')
    assert.equal(output.includes('Cases ·'), id !== 'moderation')
    assert.doesNotMatch(output, /playtest/i)
  })
}

test('managed roles replace legacy staff and optional tester IDs without changing permissions', () => {
  const { config, fixture } = example()
  config.roles.push({ id: 'role-cc-tester', name: 'Old tester' })
  fixture.roles.push({ id: 'role-cc-tester', permissions: [] })
  fixture.members.push({ id: 'old', roleIds: ['role-cc-tester'] })
  const bot = managed()
  bot.administration.staffRoleIds = ['guest']
  const session = createPractice(config, fixture, undefined, bot)
  assert.throws(() => session.cases.history('helper'), /staff/)
  assert.deepEqual(session.cases.history('sample'), [])
  assert.equal(session.profiles.find(p => p.id === 'old')!.enrolled, false)
  bot.administration.testerRoleId = 'role-cc-moderator'
  const updated = createPractice(config, fixture, undefined, bot)
  assert.equal(updated.profiles.find(p => p.id === 'helper')!.enrolled, true)
  assert.doesNotMatch(practicePreview(config, fixture, [], bot), /playtest/i)
})

test('practice reports disabled exercises without requiring profiles or inventing successes', () => {
  const { config, fixture } = example()
  fixture.members = []
  const output = practicePreview(config, fixture, [], managed(...exercises))
  assert.equal(output.split('\n').length, exercises.length + 1)
  for (const id of exercises) assert.ok(output.includes(id + ' · Disabled'))
})

test('existing tickets remain readable and timeouts expire on the shared clock with moderation disabled', () => {
  const { config, fixture } = example()
  fixture.members.push({ id: 'guest', roleIds: [] })
  const bot = managed()
  const { tickets, cases, activities, progress } = createPractice(config, fixture, undefined, bot)
  const ticket = tickets.open('sample', { category: 'Support', subject: 'Map', message: 'Where?' })
  const poll = activities.ask('helper', { question: 'Choose', options: ['A', 'B'], closesIn: 5 })
  cases.issue('helper', 'sample', { type: 'timeout', minutes: 1, reason: 'Break' })
  const before = progress.serialize()
  bot.config.modules.moderation = false
  bot.config.modules.tickets = false
  assert.throws(() => cases.revoke('helper', 1, 'Revoke'), /moderation module is disabled/)
  assert.throws(() => tickets.act('helper', ticket, { type: 'claim' }), /tickets module is disabled/)
  assert.equal(tickets.transcript('sample', ticket).history.length, 1)
  assert.throws(() => tickets.transcript('guest', ticket), /unavailable/)
  assert.throws(() => activities.vote('sample', poll, 1), /timeout/)
  assert.equal(progress.serialize(), before)
  cases.advance('helper', 1)
  assert.equal(cases.history('helper')[0].status, 'expired')
  activities.vote('sample', poll, 1)
  bot.config.modules.tickets = true
  tickets.act('helper', ticket, { type: 'claim' })
  assert.equal(tickets.transcript('sample', ticket).assigned, 'helper')
})

test('suggestion rehearsal is independent of other practice switches', () => {
  const { config, fixture } = example()
  const bot = managed(...exercises)
  bot.extensions = { ...parseExtensions(), suggestions: true }
  assert.match(practicePreview(config, fixture, [], bot), /SUG-0001 · Private review → Published · 1 changed vote/)
})
