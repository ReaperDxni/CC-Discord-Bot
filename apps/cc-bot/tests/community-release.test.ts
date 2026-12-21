import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { ModuleDisabled, parseExtensions, type SelfRoleContext } from '@reaperdxni/discord-core'
import type { BugInput, KnowledgeInput, UpdateInput } from '@reaperdxni/discord-community'
import { localCommunity } from '../src/database/community.ts'
import { checkDatabase, openDatabase, requiredTables, schemaV1, schemaVersion, transaction } from '../src/database/schema.ts'
import { operationsSummary } from '../src/operations.ts'
import { createPractice } from '../src/practice.ts'
import { managed } from './practice-actions.ts'

const start = 1_800_000_000_000
const ticket = { category: 'Support' as const, subject: 'Map', message: 'Where is the orchard?' }
const form = { availability: 'Friday', motivation: 'Testing orchard maps' }
const idea = { title: 'Map markers', description: 'Label trees', problem: 'Trees are hard to find', improvement: 'Add icons' }
const article: KnowledgeInput = {
  kind: 'Known bug', title: 'Blank map', body: 'Open the journal.', category: 'Exploration',
  tags: [], affectedVersions: ['1.2'],
}
const report: BugInput = {
  title: 'Blank map', description: 'Map blank at dawn', version: '1.2', platform: 'PC',
  steps: 'Press M', expected: 'Map', actual: 'Blank', frequency: 'Always',
}
const draft: UpdateInput = { kind: 'Announcement', title: 'Festival', body: 'Harvest starts soon.', channelId: 'news' }

function setup() {
  const ids = ['role-cc-moderator', 'verified', 'alerts']
  const config: SelfRoleContext['layout'] = {
    version: 1, server: { name: 'Orchard', description: '' },
    roles: ids.map(id => ({ id, name: id })),
    categories: [{ id: 'public', name: 'Public', access: 'standard', roles: [],
      channels: [{ id: 'news', name: 'news', type: 'text' }] }],
  }
  const fixture: SelfRoleContext['permissions'] = {
    version: 1, everyone: ['ViewChannel', 'ReadMessageHistory', 'SendMessages'], overwrites: [],
    roles: [{ id: '@bot', permissions: ['ManageRoles', 'EmbedLinks'] }, ...ids.map(id => ({ id, permissions: [] }))],
    members: [{ id: 'helper', roleIds: ['role-cc-moderator'] }, { id: 'guest', roleIds: [] }, { id: 'other', roleIds: [] }],
  }
  const settings = { version: 1 as const, welcome: { channelId: 'news', template: 'Welcome' },
    verification: { rulesChannelId: 'news', roleId: 'verified' } }
  const bot = managed()
  bot.extensions = { ...parseExtensions(), knowledgeBase: true, bugs: true, suggestions: true,
    giveaways: true, selfRoles: true, updates: true }
  bot.notificationRoles = { verificationRoleId: 'verified', config: { version: 1, panels: [
    { id: 'news', title: 'News', maxSelections: 1, roles: [{ roleId: 'alerts', description: 'Patch notes' }] },
  ] } }
  return { config, fixture, settings, threads: [], bot }
}

function sandbox(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cc-release-'))
  const path = join(dir, 'community.sqlite')
  const connections: DatabaseSync[] = []
  function connect(initialize = false) {
    const db = openDatabase(path, initialize)
    connections.push(db)
    return db
  }
  t.after(() => {
    for (const db of connections) if (db.isOpen) db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { path, connect }
}

function snapshot(db: DatabaseSync) {
  return requiredTables.map(table => db.prepare('SELECT * FROM ' + table).all())
}

test('a populated V1 upgrade retains private decisions alongside new records and repeat initialization', t => {
  const { path, connect } = sandbox(t)
  const old = new DatabaseSync(path)
  const approved = { id: 1, applicant: 'guest', ...form, status: 'Approved', reviewer: 'helper', reason: 'Welcome' }
  const pending = { id: 2, applicant: 'other', ...form, status: 'Pending' }
  const project = setup()
  try {
    old.exec(schemaV1 + 'PRAGMA application_id=0x43434254; PRAGMA user_version=1;')
    const legacy = localCommunity(old, 'orchard', project, () => start)
    legacy.acceptRules('guest')
    legacy.open('guest', ticket)
    const insert = old.prepare('INSERT INTO applications(scope,id,body) VALUES (?,?,?)')
    for (const entry of [approved, pending]) insert.run('orchard', entry.id, JSON.stringify(entry))
    old.prepare("INSERT INTO audit(scope,at,actor,action,resource) VALUES ('orchard',?,'helper','application.review',1)").run(start)
  } finally { old.close() }

  assert.throws(() => connect(), /unsupported/)
  const db = connect(true)
  assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, schemaVersion)
  const current = localCommunity(db, 'orchard', project, () => start + 1)
  assert.equal(current.view('guest').verifiedAt, start)
  assert.deepEqual(current.view('guest').applications, [approved])
  assert.deepEqual(current.view('other').applications, [pending])
  assert.deepEqual(current.transcript('helper', 1).history[0], { type: 'open', actor: 'guest', message: ticket.message })
  assert.equal(current.suggestions.submit('guest', idea), 1)
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit WHERE action='application.review'").get()!.n, 1)
  const before = snapshot(db)
  db.close()

  project.bot.config.modules.playtesting = false
  const next = connect(true)
  const restored = localCommunity(next, 'orchard', project, () => start + 2)
  assert.deepEqual(restored.view('helper').applications.map(item => item.id).sort(), [1, 2])
  assert.deepEqual(restored.view('guest').applications, [approved])
  assert.equal(restored.suggestions.track('guest', 1).status, 'Pending Review')
  assert.equal(restored.acceptRules('guest'), false)
  assert.throws(() => restored.withdraw('other', 2), /disabled/)
  assert.throws(() => restored.review('helper', 2, { status: 'Approved', reason: 'Welcome' }), /disabled/)
  assert.throws(() => restored.suggestions.submit('guest', idea), /already/)
  assert.deepEqual(snapshot(next), before)
  checkDatabase(next)
})

test('mixed switches retain scoped history, timeouts and grants across restart without allowing disabled writes', t => {
  const { connect } = sandbox(t)
  const db = connect(true)
  const project = setup()
  const active = localCommunity(db, 'orchard', project, () => start)
  active.acceptRules('guest')
  active.selfRoles.add('guest', 'alerts', 0)
  active.knowledge.create('helper', article)
  active.knowledge.publish('helper', 1, 1)
  active.bugs.submit('guest', report)
  active.bugs.note('helper', 1, 1, 'Staff investigation')
  active.suggestions.submit('guest', idea)
  active.updates.create('helper', draft)
  active.giveaways.create('helper', {
    title: 'Festival', prize: 'Fictional badge', startsAt: start, endsAt: start + 120_000,
    winnerCount: 1, requiredRoleIds: ['verified'],
  })
  active.giveaways.activate('helper', 1, 1)
  active.issue('helper', 'guest', { type: 'timeout', minutes: 1, reason: 'Pause' })
  const second = localCommunity(db, 'lake', project, () => start)
  assert.equal(second.suggestions.submit('other', { ...idea, title: 'Lake markers' }), 1)
  const before = snapshot(db)
  db.close()

  project.bot.config.modules = managed('moderation', 'verification').config.modules
  project.bot.extensions = { ...parseExtensions(), giveaways: true }
  const next = connect()
  let now = start + 59_999
  const mixed = localCommunity(next, 'orchard', project, () => now)
  const lake = localCommunity(next, 'lake', project, () => now)
  assert.deepEqual(lake.bugs.queue('helper'), [])
  assert.deepEqual(lake.selfRoles.history('guest'), [])
  assert.equal(lake.view('guest').muted, false)
  assert.equal(lake.view('guest').verifiedAt, null)
  assert.throws(() => lake.suggestions.track('guest', 1), /unavailable/)
  assert.equal(lake.suggestions.track('other', 1).input.title, 'Lake markers')
  assert.equal(mixed.suggestions.track('guest', 1).input.title, idea.title)
  assert.throws(() => mixed.suggestions.track('other', 1), /unavailable/)
  assert.deepEqual(mixed.suggestions.published('other'), [])
  assert.equal(mixed.bugs.history('helper', 1).length, 2)
  assert.doesNotMatch(JSON.stringify(mixed.bugs.track('guest', 1)), /Staff investigation/)
  assert.throws(() => mixed.bugs.track('other', 1), /unavailable/)
  assert.equal(mixed.knowledge.published('guest')[0].body, article.body)
  assert.equal(mixed.updates.manage('helper')[0].status, 'Draft')
  assert.throws(() => mixed.updates.manage('guest'), /staff/)
  assert.throws(() => mixed.giveaways.enter('guest', 1, 0), /timeout/)
  now++
  assert.deepEqual(mixed.selfRoles.current('guest').selectedRoleIds, ['alerts'])
  assert.throws(() => mixed.selfRoles.remove('guest', 'alerts', 1), ModuleDisabled)
  assert.throws(() => mixed.bugs.note('helper', 1, 2, 'Follow-up'), ModuleDisabled)
  assert.throws(() => mixed.knowledge.rate('guest', 1, 1, 'helpful'), ModuleDisabled)
  assert.throws(() => mixed.suggestions.transition('helper', 1, 1, 'Published', 'Approved'), ModuleDisabled)
  assert.throws(() => mixed.updates.review('helper', 1, 1), ModuleDisabled)
  assert.deepEqual(snapshot(next), before)
  mixed.giveaways.enter('guest', 1, 0)
  assert.equal(mixed.giveaways.history('helper', 1).length, 3)
  assert.deepEqual(lake.giveaways.list('guest'), [])
  checkDatabase(next)
})

test('stale reviews and invalid links roll back a batch across modules including its audit and IDs', t => {
  const { connect } = sandbox(t)
  const db = connect(true)
  const project = setup()
  const a = localCommunity(db, 'orchard', project, () => start)
  const b = localCommunity(connect(), 'orchard', project, () => start)
  a.bugs.submit('guest', report)
  a.bugs.transition('helper', 1, 1, 'Confirmed', 'Reproduced.')
  a.suggestions.submit('guest', idea)
  const revision = a.suggestions.queue('helper')[0].revision
  b.suggestions.note('helper', 1, revision, 'Check accessibility')
  const before = snapshot(db)
  assert.throws(() => transaction(db, true, () => {
    a.open('guest', ticket)
    a.knowledge.create('helper', article)
    a.bugs.linkArticle('helper', 1, 2, 1, 1)
  }), /unavailable/)
  assert.deepEqual(snapshot(db), before)
  assert.throws(() => transaction(db, true, () => {
    a.knowledge.create('helper', article)
    a.knowledge.publish('helper', 1, 1)
    a.bugs.linkArticle('helper', 1, 2, 1, 1)
    a.suggestions.transition('helper', 1, revision, 'Published', 'Approved')
  }), /latest/)
  assert.deepEqual(snapshot(db), before)
  assert.equal(b.open('guest', ticket), 1)
  assert.equal(b.knowledge.create('helper', article), 1)
  b.knowledge.publish('helper', 1, 1)
  b.bugs.linkArticle('helper', 1, 2, 1, 1)
  assert.deepEqual(a.bugs.manage('helper', 1)[0].articles, [{ id: 1, revision: 1 }])
  checkDatabase(db)
})

test('browser replay keeps legacy decisions out of staff tasks and never shares records with SQLite', t => {
  const { connect } = sandbox(t)
  const db = connect(true)
  const project = setup()
  const { config, fixture, bot } = project
  const stored = localCommunity(db, 'orchard', project, () => start)
  stored.open('other', ticket)
  stored.suggestions.submit('other', idea)
  const before = snapshot(db)

  const browser = createPractice(config, fixture, undefined, bot)
  assert.deepEqual(browser.tickets.list('helper'), [])
  assert.deepEqual(browser.suggestions.queue('helper'), [])
  browser.tickets.open('guest', { ...ticket, message: 'Browser question' })
  browser.knowledge.create('helper', article)
  browser.knowledge.publish('helper', 1, 1)
  browser.bugs.submit('guest', report)
  browser.bugs.transition('helper', 1, 1, 'Confirmed', 'Reproduced.')
  browser.bugs.linkArticle('helper', 1, 2, 1, 1)
  browser.suggestions.submit('guest', { ...idea, title: 'Browser markers' })
  browser.giveaways.create('helper', {
    title: 'Harvest', prize: 'Fictional badge', startsAt: 1, endsAt: 5, winnerCount: 1,
  })
  browser.giveaways.schedule('helper', 1, 1)
  browser.selfRoles!.add('guest', 'alerts', 0)
  browser.updates!.create('helper', draft)
  const source = browser.progress.serialize()
  const saved = JSON.parse(source)
  saved.actions.unshift(['application.submit', 'guest', form])
  const review = ['application.review', 'helper', 1, { status: 'Approved', reason: 'Welcome' }]
  saved.actions.push(review, ['application.submit', 'other', form])
  const history = JSON.stringify(saved)
  const disabled = { ...bot, config: managed('playtesting').config, extensions: parseExtensions() }
  const replay = (text: string) => createPractice(config, fixture, text, disabled)
  const restored = replay(history)
  const summary = operationsSummary(restored, 'helper', disabled.config.modules)
  assert.ok(summary && summary.workload.unassignedTickets === 1)
  assert.deepEqual(summary, operationsSummary(replay(source), 'helper', disabled.config.modules))
  assert.equal(restored.applications.list('guest')[0].status, 'Approved')
  assert.equal(restored.applications.list('other')[0].status, 'Pending')
  assert.equal(restored.applications.list('helper').length, 2)
  assert.deepEqual(restored.bugs.manage('helper', 1)[0].articles, [{ id: 1, revision: 1 }])
  assert.equal(restored.suggestions.track('guest', 1).input.title, 'Browser markers')
  assert.throws(() => restored.suggestions.track('other', 1), /unavailable/)
  assert.equal(restored.giveaways.manage('helper')[0].status, 'Scheduled')
  assert.deepEqual(restored.selfRoles!.current('guest').selectedRoleIds, ['alerts'])
  assert.equal(restored.updates!.manage('helper')[0].status, 'Draft')
  assert.throws(() => restored.applications.withdraw('other', 2), /disabled/)
  assert.throws(() => restored.applications.submit('guest', form), /disabled/)
  assert.throws(() => restored.applications.review('helper', 2, { status: 'Approved', reason: 'Welcome' }), /disabled/)
  assert.throws(() => restored.bugs.note('helper', 1, 3, 'Internal'), ModuleDisabled)
  assert.throws(() => restored.knowledge.rate('guest', 1, 1, 'helpful'), ModuleDisabled)
  assert.throws(() => restored.suggestions.transition('helper', 1, 1, 'Published', 'Approved'), ModuleDisabled)
  assert.throws(() => restored.giveaways.cancel('helper', 1, 2), ModuleDisabled)
  assert.throws(() => restored.selfRoles!.remove('guest', 'alerts', 1), ModuleDisabled)
  assert.throws(() => restored.updates!.review('helper', 1, 1), ModuleDisabled)
  assert.equal(restored.progress.serialize(), history)
  review[1] = 'other'
  assert.throws(() => replay(JSON.stringify(saved)), /Invalid offline/)
  restored.tickets.act('helper', 1, { type: 'claim' })
  const resumed = replay(restored.progress.serialize())
  assert.equal(resumed.tickets.transcript('guest', 1).assigned, 'helper')
  assert.deepEqual(resumed.applications.list('helper'), restored.applications.list('helper'))
  assert.deepEqual(snapshot(db), before)
  assert.equal(stored.transcript('other', 1).assigned, null)
  assert.deepEqual(stored.view('helper').applications, [])
  assert.equal(stored.suggestions.track('other', 1).input.title, idea.title)
})
