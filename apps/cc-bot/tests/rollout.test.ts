import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { parseBotConfig, parseConfig, parseSnapshot, planChanges, rehearse, SetupError } from '@reaperdxni/discord-core'
import { parsePermissions } from '@reaperdxni/discord-core/permissions'
import { inspectBotDependencies } from '@reaperdxni/discord-community/bot'
import { loadBotRuntime } from '../src/bot.ts'
import { importSnapshot } from '../src/designer/readiness.ts'
import { createPractice } from '../src/practice.ts'
import { offlineCommand, offlineProject } from './offline-project.ts'

function orchard(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'orchard-rollout-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const files = offlineProject(dir)
  files.catalog()
  files.switches(true)
  files.write('config/threads.json', { version: 1, threads: [] })
  const read = (file: string) => readFileSync(join(dir, file), 'utf8')
  const layout = parseConfig(read('config/server.json'))
  function practice(saved?: string) {
    const bot = loadBotRuntime(pathToFileURL(dir + '/'))
    assert.ok(bot)
    return createPractice(layout, parsePermissions(read('config/permissions.json')), saved, bot)
  }
  function diagnostics() {
    const { administration } = JSON.parse(read('discord-designer.json'))
    const report = inspectBotDependencies(parseBotConfig(read('config/bot.json')), administration, {
      server: read('config/server.json'), permissions: read('config/permissions.json'),
      community: read('config/community.json'), messages: read('config/messages.json'), threads: read('config/threads.json'),
    })
    assert.doesNotMatch(JSON.stringify(report), /Private draft|missing-channel|Error:|stack/)
    return report.moduleStatuses
  }
  function review() {
    const output = offlineCommand(dir, 'cli', 0, 'bot', '--json')
    assert.doesNotMatch(output, /Private draft|missing-channel|Error:|stack/)
    const report = JSON.parse(output)
    assert.equal(report.offline, true)
    assert.deepEqual(report.modules, parseBotConfig(read('config/bot.json')).modules)
    return report
  }
  return { ...files, dir, read, layout, practice, review, diagnostics }
}

test('saved onboarding and message diagnostics remain independent until each file is repaired', t => {
  const project = orchard(t)
  const community = JSON.parse(project.read('config/community.json'))
  const catalog = JSON.parse(project.read('config/messages.json'))
  project.permissions(false)
  project.write('config/community.json', {
    ...community, welcome: { ...community.welcome, template: 'Private draft {channel:missing-channel}' },
  })
  const [welcome, verification] = project.diagnostics()
  assert.equal(welcome.readiness, 'blocked')
  assert.equal(welcome.diagnostics[0].code, 'WELCOME_REFERENCE_INVALID')
  assert.equal(verification.readiness, 'warning')
  assert.equal(verification.diagnostics[0].code, 'VERIFICATION_ASSIGNMENT_BLOCKED')

  catalog.templates[0].content = 'Private draft {channel:missing-channel}'
  project.write('config/messages.json', catalog)
  offlineCommand(project.dir, 'cli', 2, 'bot', '--json')
  const mixed = project.diagnostics()
  assert.deepEqual(mixed[0].diagnostics.map(item => item.code),
    ['WELCOME_REFERENCE_INVALID', 'MESSAGE_PREVIEW_INVALID'])
  project.write('config/community.json', community)
  project.permissions(true)
  assert.equal(project.diagnostics()[0].diagnostics[0].code, 'MESSAGE_PREVIEW_INVALID')
  assert.throws(() => project.practice(), /messages\.json/)
  project.catalog()
  assert.equal(project.review().status, 'ready')
})

test('Designer builds offline and the reviewed layout converges independently of Discord readiness', async t => {
  const { dir, layout, read, review } = orchard(t)
  const before = review()
  offlineCommand(dir, 'designer/build', 0)
  assert.match(read('.local/designer.html'), /Orchard Club/)
  const fixture = (name: string) => readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8')
  const snapshot = parseSnapshot(fixture('empty.snapshot.json'))
  const baseline = structuredClone(snapshot)
  const plan = await planChanges(layout, snapshot)
  assert.ok(plan.changes.length > 0)
  const result = await rehearse(layout, snapshot)
  assert.deepEqual(result.plan, plan)
  assert.equal(result.remaining, 0)
  assert.deepEqual(snapshot, baseline)

  const { report } = await importSnapshot(new File([fixture('orchard-readiness.json')], 'report.json'))
  assert.ok(report)
  assert.equal(report.name, layout.server.name)
  const verification = report.modules.find(item => item.id === 'verification')
  assert.equal(verification?.status, 'blocked')
  assert.ok(verification.checks.some(check => check.code === 'hierarchy'))
  verification.status = 'ready'
  const rejected = await importSnapshot(new File([JSON.stringify(report)], 'report.json'))
  assert.equal(rejected.report, undefined)
  assert.match(rejected.error!, /version 1/)
  assert.doesNotMatch(rejected.error!, /Orchard|player/)
  assert.deepEqual(review(), before)
})

function denied(session: ReturnType<typeof createPractice>, action: () => unknown, reason?: RegExp) {
  const { progress, tickets, cases, activities, applications } = session
  const state = () => structuredClone({
    saved: progress.serialize(), tickets: tickets.list('moderator'), cases: cases.history('moderator'),
    events: activities.events('player'), polls: activities.polls('player'), applications: applications.list('moderator'),
  })
  const before = state()
  assert.throws(action, error => error instanceof SetupError && (!reason || reason.test(error.message)))
  assert.deepEqual(state(), before)
}

test('disabled exercises reject changes and restored switches allow staff to resolve private work', t => {
  const { switches, review, practice, layout } = orchard(t)
  const enabled = review()
  switches(false)
  assert.ok(review().moduleStatuses.every((row: { readiness: string }) => row.readiness === 'disabled'))
  const off = practice()
  const ticket = { category: 'Support', subject: 'Map', message: 'Where is the orchard?' } as const
  const application = { availability: 'Friday', motivation: 'Test the orchard map' }
  const event = { title: 'Apple harvest', startsIn: 10, capacity: 1 }
  const poll = { question: 'Which fruit?', options: ['Pears', 'Apples'], closesIn: 5 }
  denied(off, () => off.tickets.open('player', ticket), /tickets module is disabled/)
  denied(off, () => off.cases.report('newcomer', 'player', 'Repeated posts'), /moderation module is disabled/)
  denied(off, () => off.activities.schedule('moderator', event), /events module is disabled/)
  denied(off, () => off.activities.ask('moderator', poll), /polls module is disabled/)
  denied(off, () => off.applications.submit('player', application), /playtesting module is disabled/)
  switches(true)
  assert.deepEqual(review(), enabled)

  const session = practice()
  const { cases, tickets, applications, activities } = session
  const request = tickets.open('player', ticket)
  denied(session, () => applications.submit('player', application), /disabled/)
  const signup = activities.schedule('moderator', event)
  activities.register('player', signup)
  const ballot = activities.ask('moderator', poll)
  activities.vote('player', ballot, 1)
  const id = cases.report('newcomer', 'player', 'Private report')
  assert.deepEqual(tickets.list('tester'), [])
  assert.deepEqual(applications.list('tester'), [])
  denied(session, () => cases.history('tester'), /active staff/)
  denied(session, () => tickets.act('tester', request, { type: 'claim' }))
  denied(session, () => cases.claim('player', id))
  cases.claim('moderator', id)
  cases.investigate('moderator', id, 'Private note')
  cases.resolve('moderator', id, { type: 'timeout', minutes: 15, reason: 'Duplicate posts' })
  assert.equal(cases.muted('player'), true)
  denied(session, () => activities.vote('player', ballot, 0))
  cases.appeal('player', id, 'Different events')
  assert.doesNotMatch(JSON.stringify(cases.ownDecisions('player')), /Private|newcomer/)
  const decision = { type: 'overturned', reason: 'Confirmed different dates' } as const
  denied(session, () => cases.reviewAppeal('player', id, decision))
  cases.reviewAppeal('moderator', id, decision)
  assert.equal(cases.muted('player'), false)

  tickets.act('moderator', request, { type: 'claim' })
  assert.equal(tickets.list('player')[0].assigned, 'moderator')
  tickets.act('moderator', request, { type: 'close', message: 'Map shared' })
  assert.equal(tickets.list('player')[0].closed, true)
  const approval = { status: 'Approved', reason: 'Friday group' } as const
  denied(session, () => applications.review('player', 1, approval))
  const access = session.access(layout)
  denied(session, () => applications.review('moderator', 1, approval))
  assert.deepEqual(session.access(layout), access)

  denied(session, () => activities.close('player', ballot))
  cases.advance('moderator', 5)
  const [closed] = activities.polls('player')
  assert.equal(closed.closed, true)
  assert.equal(closed.selected, 1)
  assert.equal(closed.total, 1)
  denied(session, () => activities.vote('player', ballot, 0))
  assert.equal(activities.events('player')[0].place, 'Going')
  cases.advance('moderator', 5)
  assert.equal(activities.events('player')[0].status, 'Started')
  denied(session, () => activities.register('tester', signup))
  denied(session, () => activities.leave('player', signup))
  const saved = session.progress.serialize()
  const restored = practice(saved)
  assert.equal(restored.progress.serialize(), saved)
  assert.deepEqual(restored.cases.history('moderator'), cases.history('moderator'))
  assert.equal(restored.activities.polls('player')[0].closed, true)
  assert.deepEqual(restored.tickets.list('tester'), [])
})
