import { bugInput } from '@reaperdxni/discord-community'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseExtensions, schema } from '@reaperdxni/discord-core'
import type { PermissionFixture } from '@reaperdxni/discord-core/permissions'
import { operationsSummary, type OperationsSummary } from '../src/operations.ts'
import { createPractice } from '../src/practice.ts'
import { exercises, managed } from './practice-actions.ts'

function example(source?: string, bot = managed()) {
  const config = schema.parse({
    version: 1, server: { name: 'Lab', description: '' },
    roles: ['senior', 'middle', 'role-cc-moderator', 'guest'].map(id => ({ id, name: id })),
    categories: [{ id: 'public', name: 'Open', access: 'standard', roles: [],
      channels: [{ id: 'text', name: 'chat', type: 'text' }] }],
  })
  const fixture: PermissionFixture = {
    version: 1, everyone: ['ViewChannel', 'ReadMessageHistory'], overwrites: [],
    roles: ['senior', 'middle', 'role-cc-moderator', '@bot', 'guest'].map(id => ({
      id, permissions: id === '@bot' ? ['SendMessages', 'EmbedLinks'] : [],
    })),
    members: [
      { id: 'leader', roleIds: ['senior'] }, { id: 'helper', roleIds: ['role-cc-moderator'] },
      { id: 'paused', roleIds: ['senior'], timedOut: true }, { id: 'peer', roleIds: ['middle'] },
      { id: 'sample', roleIds: ['guest'] }, { id: 'reporter', roleIds: ['guest'] },
    ],
  }
  bot.administration.staffRoleIds = ['senior', 'role-cc-moderator']
  const session = createPractice(config, fixture, source, bot)
  const summary = () => operationsSummary(session, 'helper', bot.config.modules)!
  return { session, summary }
}

const ticket = { category: 'Support', subject: 'Private subject', message: 'Private message' } as const

function withExtensions() {
  return { ...managed(), extensions: {
    ...parseExtensions(), bugs: true, suggestions: true, knowledgeBase: true, giveaways: true, updates: true,
  } }
}

function items(view: OperationsSummary, id: OperationsSummary['queues'][number]['id']) {
  return view.queues.find(queue => queue.id === id)!.items
}

const announcement = { kind: 'Announcement', title: 'Market day', body: 'Private draft', channelId: 'text' } as const
const giveaway = { title: 'Festival', prize: 'Private prize', startsAt: 0, endsAt: 10, winnerCount: 1 }

test('claims move tickets between queues and closures update outstanding work immediately', () => {
  const { session: { tickets }, summary } = example()
  const id = tickets.open('sample', ticket)
  const initial = summary()
  assert.equal(initial.workload.total, 1)
  assert.deepEqual(initial.queues.map(queue => queue.id), ['appeals', 'reports', 'unassignedTickets', 'assignedTickets'])
  assert.doesNotMatch(JSON.stringify(initial), /application|playtest/i)
  assert.deepEqual(initial.queues.flatMap(queue => queue.items.map(item => item.target)),
    [{ kind: 'ticket', id }])
  tickets.act('helper', id, { type: 'claim' })
  assert.equal(summary().workload.unassignedTickets, 0)
  assert.equal(summary().workload.assignedTickets, 1)
  assert.equal(initial.workload.unassignedTickets, 1)
  tickets.act('helper', id, { type: 'close', message: 'Done' })
  assert.equal(summary().workload.total, 0)
  assert.equal(summary().activity.closedTickets, 1)
  tickets.act('helper', id, { type: 'reopen' })
  assert.equal(summary().workload.unassignedTickets, 1)
})

test('reports remain pending through investigation and appeals take priority until reviewed', () => {
  const { session: { cases }, summary } = example()
  const id = cases.report('reporter', 'sample', 'Private report')
  const status = () => summary().queues.find(queue => queue.id === 'reports')!.items[0]?.status
  assert.equal(status(), 'open')
  cases.claim('leader', id)
  assert.equal(status(), 'claimed')
  cases.investigate('leader', id, 'Private note')
  assert.equal(status(), 'investigating')
  cases.resolve('leader', id, { type: 'timeout', minutes: 5, reason: 'Private decision' })
  assert.equal(summary().workload.reports, 0)
  assert.equal(summary().activity.resolvedReports, 1)
  cases.appeal('sample', id, 'Private appeal')
  const next = cases.report('reporter', 'sample', 'Another report')
  cases.advance('helper', 5)
  assert.deepEqual(summary().queues.flatMap(queue => queue.items.map(item => item.target)),
    [{ kind: 'case', id }, { kind: 'case', id: next }])
  cases.reviewAppeal('helper', id, { type: 'overturned', reason: 'Correction' })
  assert.equal(summary().workload.appeals, 0)
  assert.equal(summary().activity.reviewedAppeals, 1)
})

test('deadlines follow the simulation clock, cancellation and early closure', () => {
  const { session: { cases, activities }, summary } = example()
  const event = activities.schedule('helper', { title: 'Session', capacity: 1, startsIn: 10 })
  const poll = activities.ask('helper', { question: 'Map?', options: ['A', 'B'], closesIn: 5 })
  activities.cancel('helper', activities.schedule('helper', { title: 'Extra', capacity: 1, startsIn: 15 }))
  activities.close('helper', activities.ask('helper', { question: 'Time?', options: ['A', 'B'], closesIn: 20 }))
  assert.deepEqual(summary().deadlines.map(item => [item.target, item.at]),
    [[{ kind: 'poll', id: poll }, 5], [{ kind: 'event', id: event }, 10]])
  cases.advance('helper', 5)
  assert.equal(summary().deadlines.length, 1)
  cases.advance('helper', 5)
  assert.equal(summary().deadlines.length, 0)
})

test('unknown, non-staff and muted actors see nothing and hierarchy also scopes totals', () => {
  const { session, summary } = example()
  session.cases.report('sample', 'peer', 'Details')
  session.cases.issue('leader', 'peer', { type: 'warning', reason: 'Decision' })
  for (const actor of ['unknown', 'sample', 'paused']) assert.equal(operationsSummary(session, actor), null)
  const senior = operationsSummary(session, 'leader')!
  assert.equal(senior.workload.reports, 1)
  assert.equal(senior.activity.warnings, 1)
  assert.equal(summary().workload.total, 0)
  assert.equal(summary().activity.warnings, 0)
})

test('replay preserves totals without exposing private fields or individual votes', () => {
  const { session, summary } = example()
  const { activities, cases, tickets, progress } = session
  tickets.open('sample', ticket)
  const report = cases.report('reporter', 'sample', 'Private report')
  cases.claim('helper', report)
  cases.investigate('helper', report, 'Private note')
  const decision = cases.issue('helper', 'sample', { type: 'warning', reason: 'Private reason' })
  cases.appeal('sample', decision, 'Private appeal')
  const event = activities.schedule('helper', { title: 'Session', capacity: 1, startsIn: 10 })
  activities.register('sample', event)
  activities.register('reporter', event)
  const poll = activities.ask('helper', { question: 'Map?', options: ['Private option', 'Other'], closesIn: 5 })
  activities.vote('helper', poll, 0)
  const saved = progress.serialize()
  const view = summary()
  assert.equal(progress.serialize(), saved)
  assert.deepEqual(example(saved).summary(), view)
  assert.doesNotMatch(JSON.stringify(view), /Private|sample|reporter|helper|selected|roster/)
  assert.deepEqual(view.activity, {
    closedTickets: 0, resolvedReports: 0, reviewedAppeals: 0,
    warnings: 1, timeouts: 0, registrations: 1, waitlisted: 1, votes: 1,
  })
  activities.vote('helper', poll, 1)
  assert.deepEqual(summary(), view)
})

test('disabled modules keep authorized records visible read-only and reject writes', () => {
  const bot = managed()
  const { session: { activities, tickets }, summary } = example(undefined, bot)
  const id = tickets.open('sample', ticket)
  const poll = activities.ask('helper', { question: 'Map?', options: ['A', 'B'], closesIn: 5 })
  activities.schedule('helper', { title: 'Session', capacity: 1, startsIn: 10 })
  const before = summary()
  for (const module of exercises) bot.config.modules[module] = false
  const after = summary()
  assert.deepEqual(after.workload, before.workload)
  assert.deepEqual(after.activity, before.activity)
  assert.deepEqual(after.queues.flatMap(queue => queue.items), before.queues.flatMap(queue => queue.items))
  assert.equal(after.deadlines.length, 2)
  assert.ok([...after.queues, ...after.deadlines].every(item => item.readOnly))
  assert.throws(() => tickets.act('helper', id, { type: 'claim' }), /disabled/)
  assert.throws(() => activities.close('helper', poll), /disabled/)
})

test('historical applications are preserved without entering staff counts, queues or activity', () => {
  const { session, summary } = example()
  const file = JSON.parse(session.progress.serialize())
  file.actions.push(
    ['application.submit', 'sample', { availability: 'Friday', motivation: 'Try the orchard' }],
    ['application.review', 'helper', 1, { status: 'Approved', reason: 'Welcome' }],
    ['application.submit', 'reporter', { availability: 'Monday', motivation: 'Try the orchard' }],
  )
  const restored = example(JSON.stringify(file))
  assert.equal(restored.session.applications.list('helper').length, 2)
  assert.deepEqual(restored.summary(), summary())
})

test('article maintenance follows publication and disabled replay preserves private history', () => {
  const bot = managed()
  bot.extensions = { ...parseExtensions(), knowledgeBase: true }
  const { session, summary } = example(undefined, bot)
  const input = { kind: 'FAQ' as const, title: 'Map', category: 'Help', body: 'Open journal', tags: [], affectedVersions: [] }
  const kb = session.knowledge
  const id = kb.create('helper', input)
  assert.equal(summary().workload.total, 1)
  kb.publish('helper', id, 1)
  assert.equal(summary().workload.total, 0)
  kb.rate('sample', id, 1, 'helpful')
  kb.revise('helper', id, 1, { ...input, body: 'Private draft' })
  kb.recover('helper', id, 2, 1)
  const source = session.progress.serialize()
  const restored = example(source)
  const queue = restored.summary().queues.at(-1)!
  assert.equal(queue.readOnly, true)
  assert.deepEqual(queue.items[0].target, { kind: 'article', id })
  assert.equal(operationsSummary(restored.session, 'sample'), null)
  const readOnly = restored.session.knowledge
  assert.deepEqual(readOnly.published('sample'), kb.published('sample'))
  assert.deepEqual(readOnly.history('helper', id), kb.history('helper', id))
  assert.throws(() => readOnly.publish('helper', id, 3), /disabled/)
  assert.throws(() => readOnly.rate('sample', id, 1, 'unhelpful'), /disabled/)
  assert.throws(() => example(source.replace('"knowledge.create","helper"', '"knowledge.create","sample"')), /Invalid offline/)
  assert.equal(restored.session.progress.serialize(), source)
})

test('draft queue uses the open revision time and breaks ties by article ID', () => {
  const bot = managed()
  bot.extensions = { ...parseExtensions(), knowledgeBase: true }
  const { session: { knowledge, cases }, summary } = example(undefined, bot)
  const input = { kind: 'FAQ' as const, title: 'Map', category: 'Help', body: 'Open journal', tags: [], affectedVersions: [] }
  const first = knowledge.create('helper', input)
  knowledge.publish('helper', first, 1)
  cases.advance('helper', 1)
  const second = knowledge.create('helper', { ...input, title: 'Compass' })
  cases.advance('helper', 5)
  const third = knowledge.create('helper', { ...input, title: 'Journal' })
  knowledge.revise('helper', first, 1, { ...input, body: 'Choose Map' })
  const drafts = summary().queues.find(queue => queue.id === 'articles')!
  assert.deepEqual(drafts.items.map(item => item.target.id), [second, first, third])
})

test('urgent reports count once, stay private and survive read-only replay', () => {
  const bot = managed()
  bot.extensions = { ...parseExtensions(), bugs: true }
  const { session: { bugs, progress }, summary } = example(undefined, bot)
  const id = bugs.submit('sample', bugInput.parse({ title: 'Save file damaged' }))
  bugs.submit('reporter', bugInput.parse({ title: 'Map blank' }))
  bugs.note('helper', id, 1, 'Internal details')
  assert.equal(summary().workload.total, 2)
  assert.deepEqual(summary().queues[0].items[0].target, { kind: 'bug', id })
  assert.equal(summary().queues.find(q => q.id === 'bugReview')?.items.length, 1)
  const saved = progress.serialize()
  const restored = example(saved)
  assert.equal(restored.summary().queues[0].readOnly, true)
  assert.equal(operationsSummary(restored.session, 'sample'), null)
  assert.doesNotMatch(JSON.stringify(restored.session.bugs.mine('sample')), /Internal details|Map blank/)
  assert.throws(() => restored.session.bugs.note('helper', id, 2, 'More'), /disabled/)
  assert.throws(() => example(saved.replace('"bug.note","helper"', '"bug.note","sample"')), /Invalid offline/)
})

test('suggestion queue counts actionable reviews without showing private text', () => {
  const { session, summary } = example(undefined, { ...managed(), extensions: { ...parseExtensions(), suggestions: true } })
  const idea = { title: 'Private idea', description: 'Show crops', problem: 'Easy to miss', improvement: 'Use icons' }
  const id = session.suggestions.submit('sample', idea)
  assert.equal(operationsSummary(session, 'sample'), null)
  assert.equal(summary().workload.total, 1)
  assert.doesNotMatch(JSON.stringify(summary()), /Private idea/)
  assert.deepEqual(summary().queues.find(q => q.id === 'pendingSuggestions')?.items[0].target, { kind: 'suggestion', id })
  session.suggestions.clarify('helper', id, 1, 'Which crops?')
  assert.equal(summary().workload.total, 0)
  session.suggestions.revise('sample', id, 2, { ...idea, description: 'Show carrots' })
  assert.equal(summary().workload.total, 1)
  session.suggestions.transition('helper', id, 3, 'Published', 'Approved')
  assert.equal(summary().workload.total, 0)
})

test('mixed queues count distinct targets within the active staff hierarchy across replay and disabling', () => {
  const { session, summary } = example(undefined, withExtensions())
  const { activities, bugs, cases, giveaways, knowledge, suggestions, tickets, updates } = session
  assert.ok(updates)
  const urgent = bugs.submit('sample', bugInput.parse({ title: 'Private save file damaged' }))
  const review = bugs.submit('reporter', bugInput.parse({ title: 'Private map missing' }))
  const appeal = cases.issue('helper', 'sample', { type: 'warning', reason: 'Private warning' })
  cases.appeal('sample', appeal, 'Private appeal')
  const report = cases.report('reporter', 'sample', 'Private report')
  cases.report('reporter', 'peer', 'Higher rank')
  const restricted = cases.issue('leader', 'peer', { type: 'warning', reason: 'Higher rank' })
  cases.appeal('peer', restricted, 'Higher rank')
  const assigned = tickets.open('sample', ticket)
  tickets.act('leader', assigned, { type: 'claim' })
  const unassigned = tickets.open('reporter', ticket)
  const suggestion = suggestions.submit('reporter', {
    title: 'Private idea', description: 'Map fog', problem: 'Low visibility', improvement: 'Add contrast',
  })
  const draft = knowledge.create('leader', {
    kind: 'FAQ', title: 'Private article', category: 'Help', body: 'Open journal', tags: [], affectedVersions: [],
  })
  const active = giveaways.create('helper', giveaway)
  giveaways.activate('helper', active, 1)
  giveaways.enter('sample', active, 0)
  const scheduled = giveaways.create('leader', { ...giveaway, title: 'Market', startsAt: 12, endsAt: 15 })
  giveaways.schedule('leader', scheduled, 1)
  const update = updates.create('helper', announcement)
  updates.review('helper', update, 1)
  updates.schedule('helper', update, 2, 5)
  activities.schedule('helper', { title: 'Meetup', capacity: 2, startsIn: 4 })
  activities.ask('leader', { question: 'Where?', options: ['A', 'B'], closesIn: 4 })

  const view = summary()
  assert.deepEqual(view.queues.map(queue => [queue.id, queue.items.map(item => item.target)]), [
    ['urgentBugs', [{ kind: 'bug', id: urgent }]],
    ['appeals', [{ kind: 'case', id: appeal }]],
    ['reports', [{ kind: 'case', id: report }]],
    ['unassignedTickets', [{ kind: 'ticket', id: unassigned }]],
    ['assignedTickets', [{ kind: 'ticket', id: assigned }]],
    ['bugReview', [{ kind: 'bug', id: review }]],
    ['giveaways', [{ kind: 'giveaway', id: active }, { kind: 'giveaway', id: scheduled }]],
    ['updates', [{ kind: 'update', id: update }]],
    ['pendingSuggestions', [{ kind: 'suggestion', id: suggestion }]],
    ['articles', [{ kind: 'article', id: draft }]],
  ])
  assert.equal(view.workload.total, 11)
  assert.equal(view.activity.warnings, 1)
  assert.deepEqual(view.deadlines.map(item => item.target.kind), ['event', 'poll'])
  assert.doesNotMatch(JSON.stringify(view), /Private|sample|reporter|helper|leader|peer|rank|application|playtest/i)
  const senior = operationsSummary(session, 'leader')!
  assert.equal(senior.workload.total, 13)
  assert.equal(senior.workload.reports, 2)
  assert.equal(senior.workload.appeals, 2)
  assert.equal(senior.activity.warnings, 2)

  const file = JSON.parse(session.progress.serialize())
  file.actions.push(['application.submit', 'sample', { availability: 'Friday', motivation: 'Try the orchard' }])
  const source = JSON.stringify(file)
  assert.deepEqual(example(source, withExtensions()).summary(), view)
  const restored = example(source, managed(...exercises, 'playtesting'))
  assert.equal(restored.session.applications.list('helper').length, 1)
  assert.deepEqual(restored.summary(), {
    ...view,
    queues: view.queues.map(queue => ({ ...queue, readOnly: true })),
    deadlines: view.deadlines.map(deadline => ({ ...deadline, readOnly: true })),
  })
  for (const actor of ['unknown', 'sample', 'reporter', 'peer', 'paused']) {
    assert.equal(operationsSummary(session, actor), null)
    assert.equal(operationsSummary(restored.session, actor), null)
  }
  assert.throws(() => restored.session.giveaways.cancel('helper', scheduled, 2), /disabled/)
  assert.throws(() => restored.session.updates!.cancel('helper', update, 3), /disabled/)
  assert.equal(restored.session.progress.serialize(), source)
})

test('bug review orders by priority then age and moves escalations without double counting', () => {
  const { session: { bugs, cases }, summary } = example(undefined, withExtensions())
  const critical = bugs.submit('reporter', bugInput.parse({ title: 'Save file damaged' }))
  const low = bugs.submit('sample', bugInput.parse({ title: 'Map lines' }))
  bugs.prioritize('helper', low, 1, 'Low')
  cases.advance('helper', 1)
  const first = bugs.submit('sample', bugInput.parse({ title: 'Compass hidden' }))
  const second = bugs.submit('sample', bugInput.parse({ title: 'Missing seeds' }))
  const high = bugs.submit('reporter', bugInput.parse({ title: 'Blank menu' }))
  bugs.prioritize('helper', high, 1, 'High')
  const order = (id: 'urgentBugs' | 'bugReview') => items(summary(), id).map(row => row.target.id)
  assert.deepEqual(order('bugReview'), [high, first, second, low])
  bugs.prioritize('helper', low, 2, 'Urgent')
  assert.deepEqual(order('urgentBugs'), [low, critical])
  assert.deepEqual(order('bugReview'), [high, first, second])
  assert.equal(summary().workload.total, 5)
  bugs.transition('leader', critical, 1, 'Confirmed', 'Reproduced.')
  bugs.transition('leader', high, 2, 'Needs Information', 'Which menu?')
  assert.equal(summary().workload.total, 4)
  bugs.transition('leader', critical, 2, 'Fixed', 'Patched.')
  assert.deepEqual(order('urgentBugs'), [low])
  assert.equal(summary().workload.total, 3)
})

test('giveaways follow the next start or end, retain pending draws and leave on draw or cancellation', () => {
  const { session: { giveaways, cases }, summary } = example(undefined, withExtensions())
  const active = giveaways.create('helper', giveaway)
  giveaways.activate('helper', active, 1)
  const upcoming = giveaways.create('helper', { ...giveaway, title: 'Fair', startsAt: 2, endsAt: 12 })
  giveaways.schedule('helper', upcoming, 1)
  const tied = giveaways.create('helper', { ...giveaway, title: 'Market', startsAt: 2 })
  giveaways.schedule('helper', tied, 1)
  const missed = giveaways.create('helper', { ...giveaway, title: 'Feast', startsAt: 3, endsAt: 10 })
  giveaways.schedule('helper', missed, 1)
  const rows = () => items(summary(), 'giveaways')
  assert.deepEqual(rows().map(row => row.target.id), [upcoming, tied, missed, active])
  cases.advance('helper', 2)
  giveaways.activate('helper', upcoming, 2)
  giveaways.cancel('helper', tied, 2)
  giveaways.enter('reporter', active, 0)
  assert.deepEqual(rows().map(row => row.target.id), [missed, active, upcoming])
  assert.match(rows()[1].status, /Active.*Entries 1/)
  cases.advance('leader', 8)
  assert.deepEqual(rows().map(row => row.target.id), [active, missed, upcoming])
  assert.match(rows()[0].status, /Entries closed/)
  assert.match(rows()[1].status, /Entries closed/)
  giveaways.cancel('helper', missed, 2)
  giveaways.end('helper', active, 3)
  assert.match(rows()[0].status, /Ended/)
  assert.equal(summary().workload.total, 2)
  giveaways.draw('leader', active, 4)
  assert.deepEqual(rows().map(row => row.target.id), [upcoming])
  assert.equal(summary().workload.total, 1)
})

test('giveaway activation becomes due at the start without opening entries or changing history', () => {
  const { session, summary } = example(undefined, withExtensions())
  const { giveaways, cases, progress } = session
  const id = giveaways.create('helper', { ...giveaway, startsAt: 5, endsAt: 20 })
  giveaways.schedule('helper', id, 1)
  const detail = 'Festival · Entries 0'
  const row = () => items(summary(), 'giveaways')[0]
  assert.deepEqual(row().schedule, { kind: 'start', state: 'Scheduled', at: 5, detail })
  cases.advance('helper', 5)
  assert.deepEqual(row().schedule, { kind: 'start', state: 'Activation due', at: 5, detail })
  cases.advance('helper', 5)
  const saved = progress.serialize()
  const overdue = row()
  assert.equal(summary().minute, 10)
  assert.deepEqual(overdue.schedule, { kind: 'start', state: 'Activation due', at: 5, detail })
  assert.equal(overdue.status, 'Scheduled · ' + detail)
  assert.equal(giveaways.list('sample')[0].canEnter, false)
  assert.equal(progress.serialize(), saved)

  const disabled = example(saved)
  assert.ok(disabled.summary().queues.find(queue => queue.id === 'giveaways')!.readOnly)
  assert.deepEqual(items(disabled.summary(), 'giveaways'), [overdue])
  assert.throws(() => disabled.session.giveaways.activate('helper', id, 2), /disabled/)
  assert.equal(operationsSummary(disabled.session, 'sample'), null)
  disabled.session.cases.advance('helper', 10)
  const closed = 'Entries closed · Awaiting staff confirmation'
  assert.deepEqual(items(disabled.summary(), 'giveaways')[0].schedule, { kind: 'end', state: closed, at: 20, detail })

  giveaways.activate('helper', id, 2)
  assert.deepEqual(row().schedule, { kind: 'end', state: 'Active', at: 20, detail })
  assert.equal(giveaways.list('sample')[0].canEnter, true)
  cases.advance('helper', 10)
  assert.deepEqual(row().schedule, { kind: 'end', state: closed, at: 20, detail })
  assert.equal(row().status, closed + ' · ' + detail)
  cases.advance('helper', 3)
  giveaways.end('helper', id, 3)
  assert.deepEqual(row().schedule, { kind: 'end', state: 'Ended', at: 20, detail })
  assert.deepEqual(row().target, { kind: 'giveaway', id })
})

test('updates sort tied deadlines by ID and leave immediately on edit, cancellation or publication', () => {
  const { session: { updates, cases }, summary } = example(undefined, withExtensions())
  assert.ok(updates)
  const schedule = (title: string, at: number) => {
    const id = updates.create('helper', { ...announcement, title })
    updates.review('helper', id, 1)
    updates.schedule('helper', id, 2, at)
    return id
  }
  const last = schedule('Festival', 10)
  const first = schedule('Fair', 4)
  const second = schedule('Market', 4)
  const rows = () => items(summary(), 'updates')
  assert.deepEqual(rows().map(row => row.target.id), [first, second, last])
  updates.edit('leader', last, 3, announcement)
  updates.cancel('leader', first, 3)
  assert.deepEqual(rows().map(row => row.target.id), [second])
  assert.match(rows()[0].status, /^Scheduled/)
  cases.advance('helper', 4)
  assert.match(rows()[0].status, /^Due now/)
  updates.publish('helper', second, 3)
  assert.equal(summary().workload.total, 0)
})
