import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { parseExtensions, schema } from '@reaperdxni/discord-core'
import type { PermissionFixture } from '@reaperdxni/discord-core/permissions'
import { localCommunity } from '../src/database/community.ts'
import { offlineCommand } from './offline-project.ts'
import { checkDenied, exercises, managed } from './practice-actions.ts'
import {
  checkDatabase, openDatabase, requiredTables, saveBackup, schemaVersion, schemaV1, transaction,
} from '../src/database/schema.ts'

function example() {
  const config = schema.parse({
    version: 1, server: { name: 'Lab', description: '' },
    roles: [{ id: 'role-cc-moderator', name: 'Operator' }, { id: 'member', name: 'Verified' }],
    categories: [{ id: 'public', name: 'Public', access: 'standard', roles: [], channels: [
      { id: 'rules', name: 'rules', type: 'text' },
    ] }],
  })
  const fixture: PermissionFixture = {
    version: 1, everyone: ['ViewChannel', 'ReadMessageHistory'], overwrites: [],
    roles: [{ id: 'role-cc-moderator', permissions: [] }, { id: '@bot', permissions: ['ManageRoles'] },
      { id: 'member', permissions: [] }],
    members: [{ id: 'helper', roleIds: ['role-cc-moderator'] }, { id: 'guest', roleIds: [] }, { id: 'other', roleIds: [] }],
  }
  const settings = { version: 1 as const, welcome: { channelId: 'rules', template: 'Welcome' },
    verification: { rulesChannelId: 'rules', roleId: 'member' } }
  return { config, fixture, settings, threads: [] }
}

function sandbox(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cc-database-'))
  const path = join(dir, 'community.sqlite')
  const connections: DatabaseSync[] = []
  function connect(initialize = false, file = path) {
    const db = openDatabase(file, initialize)
    connections.push(db)
    return db
  }
  t.after(() => {
    for (const db of connections) if (db.isOpen) db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { connect, path }
}
const request = { category: 'Support' as const, subject: 'Map', message: "What's next? 🎲" }
const form = { availability: 'Friday', motivation: 'Testing' }
const start = 1_800_000_002_312

test('a separate process commits every domain and a new connection resumes without replay', t => {
  const { path, connect } = sandbox(t)
  const source = new URL('../src/database/', import.meta.url)
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { openDatabase } from '${source}schema.ts'
    import { localCommunity } from '${source}community.ts'
    const db = openDatabase(process.argv[1], true)
    const bot = localCommunity(db, 'alpha', JSON.parse(process.argv[2]), () => ${start})
    bot.acceptRules('guest')
    const ticket = bot.open('guest', ${JSON.stringify(request)})
    bot.act('helper', ticket, { type: 'claim' })
    bot.act('helper', ticket, { type: 'reply', message: 'Here' })
    const event = bot.schedule('helper', { title: 'Weekend', startsIn: 10, capacity: 1 })
    bot.register('guest', event)
    bot.register('other', event)
    const poll = bot.ask('helper', { question: 'Choose', options: ['A', 'B'], closesIn: 5 })
    bot.vote('guest', poll, 1)
    bot.issue('helper', 'guest', { type: 'warning', reason: 'Reminder' })
    bot.issue('helper', 'guest', { type: 'timeout', minutes: 3, reason: 'Timeout' })
    db.close()
  `, path, JSON.stringify(example())], { encoding: 'utf8' })
  assert.equal(child.status, 0, child.stderr)
  const db = connect()
  let now = start + 179_999
  const bot = localCommunity(db, 'alpha', example(), () => now)
  const guest = bot.view('guest')
  assert.equal(guest.verifiedAt, start)
  assert.deepEqual(guest.roleIds, ['member'])
  assert.equal(guest.muted, true)
  assert.throws(() => bot.act('guest', 1, { type: 'reply', message: 'Reply' }))
  assert.throws(() => bot.vote('guest', 1, 0))
  assert.equal(bot.view('other').events[0].place, 'Waitlist #1')
  assert.equal(bot.view('other').events[0].roster, undefined)
  assert.deepEqual(bot.view('other').tickets, [])
  assert.deepEqual(bot.view('other').applications, [])
  assert.deepEqual(bot.view('other').cases, [])
  assert.throws(() => bot.transcript('other', 1))
  assert.deepEqual(bot.transcript('guest', 1).history.map(item => item.type), ['open', 'claim', 'reply'])
  assert.deepEqual(bot.transcript('guest', 1).history[0], { actor: 'guest', type: 'open', message: request.message })
  now++
  assert.equal(bot.view('guest').muted, false)
  assert.equal(bot.acceptRules('guest'), false)
  assert.equal(db.prepare('SELECT count(*) AS n FROM audit').get()!.n, 11)
  bot.leave('guest', 1)
  assert.equal(bot.view('other').events[0].place, 'Going')
  bot.vote('guest', 1, 0)
  assert.equal(bot.view('guest').polls[0].total, 1)
  bot.revoke('helper', 1, 'Resolved')
  bot.act('helper', 1, { type: 'close', message: 'Done' })
  db.close()
  const restored = localCommunity(connect(true), 'alpha', example(), () => start + 600_000)
  const helper = restored.view('helper')
  assert.equal(helper.events[0].status, 'Started')
  assert.deepEqual(helper.applications, [])
  assert.deepEqual(helper.cases.map(item => item.status), ['expired', 'revoked'])
  assert.equal(helper.tickets[0].closed, true)
  assert.equal(helper.polls[0].closed, true)
  assert.equal(restored.view('guest').polls[0].selected, 0)
  assert.throws(() => restored.vote('guest', 1, 1))
  assert.equal(restored.open('guest', request), 2)
})

test('interleaved writers keep IDs, claims, scoped history, vote changes and application state consistent', t => {
  const { connect } = sandbox(t)
  const db = connect(true)
  const a = localCommunity(db, 'first', example())
  const b = localCommunity(connect(), 'first', example())
  const other = localCommunity(db, 'second', example())
  assert.equal(a.open('guest', request), 1)
  assert.equal(b.open('other', request), 2)
  assert.equal(other.open('other', request), 1)
  assert.throws(() => other.transcript('guest', 1))
  a.act('helper', 1, { type: 'claim' })
  assert.throws(() => b.act('helper', 1, { type: 'claim' }))
  b.act('helper', 1, { type: 'release' })
  assert.equal(a.transcript('guest', 1).assigned, null)
  const event = b.schedule('helper', { title: 'Weekend', startsIn: 10, capacity: 1 })
  a.register('guest', event)
  assert.throws(() => b.register('guest', event))
  b.cancel('helper', event)
  assert.throws(() => a.register('other', event))
  const poll = a.ask('helper', { question: 'Choose', options: ['A', 'B'], closesIn: 5 })
  b.vote('guest', poll, 1)
  a.vote('guest', poll, null)
  assert.equal(b.view('helper').polls[0].total, 0)
  a.close('helper', poll)
  assert.throws(() => b.vote('guest', poll, 0))
  assert.throws(() => a.submit('guest', form), /disabled/)
  assert.throws(() => b.withdraw('guest', 1), /disabled/)
  assert.deepEqual(a.view('guest').applications, [])
  assert.deepEqual(other.view('helper').applications, [])
  assert.deepEqual(other.view('guest').polls, [])
  checkDatabase(db)
})

test('audit failure rolls back the full operation and audit data excludes user text', t => {
  const db = sandbox(t).connect(true)
  const bot = localCommunity(db, 'test', example())
  db.exec("CREATE TEMP TRIGGER fail BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'test'); END")
  assert.throws(() => bot.open('guest', request))
  assert.throws(() => bot.acceptRules('guest'))
  assert.deepEqual(bot.view('guest').tickets, [])
  assert.equal(bot.view('guest').verifiedAt, null)
  assert.equal(db.prepare('SELECT count(*) AS n FROM ticket_history').get()!.n, 0)
  db.exec('DROP TRIGGER fail')
  assert.equal(bot.open('guest', request), 1)
  assert.throws(() => transaction(db, true, () => {
    bot.acceptRules('guest')
    bot.submit('guest', form)
  }))
  assert.deepEqual(bot.view('guest').applications, [])
  assert.equal(bot.view('guest').verifiedAt, null)
  const audit = db.prepare('SELECT * FROM audit').all()
  assert.equal(audit.length, 1)
  assert.equal(audit[0].action, 'ticket.open')
  assert.ok(!JSON.stringify(audit).includes(request.subject))
})

test('verification follows current permission checks and stored IDs cannot authorize staff', t => {
  const db = sandbox(t).connect(true)
  const setup = example()
  const bot = localCommunity(db, 'test', setup)
  assert.throws(() => bot.acceptRules('bot'))
  assert.equal(bot.acceptRules('guest'), true)
  setup.fixture.roles[2].permissions.push('Administrator')
  const blocked = localCommunity(db, 'test', setup)
  assert.equal(blocked.view('guest').verifiedAt, null)
  assert.deepEqual(blocked.view('guest').roleIds, [])
  assert.throws(() => blocked.acceptRules('other'))
  setup.fixture.roles[2].permissions = []
  setup.settings.verification.roleId = 'role-cc-moderator'
  setup.fixture.roles.reverse()
  assert.throws(() => localCommunity(db, 'test', setup).acceptRules('other'))
  assert.deepEqual(bot.view('guest').roleIds, ['member'])
})

test('verified backups restore data independently and never replace an existing file', async t => {
  const { path, connect } = sandbox(t)
  const db = connect(true)
  const bot = localCommunity(db, 'first', example())
  bot.open('guest', request)
  const copy = path + '.backup'
  await saveBackup(db, copy)
  bot.open('guest', request)
  await assert.rejects(saveBackup(db, copy))
  const restored = connect(false, copy)
  checkDatabase(restored)
  assert.equal(localCommunity(restored, 'first', example()).view('guest').tickets.length, 1)
  assert.equal(bot.view('guest').tickets.length, 2)
})

test('missing files, unrelated databases, newer schemas and corrupt files fail closed', t => {
  const { path, connect } = sandbox(t)
  assert.throws(() => connect(), /missing/)
  const unrelated = new DatabaseSync(path)
  unrelated.exec('CREATE TABLE unrelated(id INTEGER)')
  unrelated.close()
  assert.throws(() => connect(true), /unrelated/)
  for (const table of ['audit', 'giveaway_history']) {
    const file = path + '.missing-' + table
    const incomplete = connect(true, file)
    incomplete.exec('DROP TABLE ' + table)
    incomplete.close()
    assert.throws(() => connect(false, file), /unsupported/)
  }
  const newer = connect(true, path + '.newer')
  newer.exec('PRAGMA user_version=999')
  newer.close()
  assert.throws(() => connect(false, path + '.newer'), /unsupported/)
  assert.throws(() => connect(true, path + '.newer'), /unsupported/)
  writeFileSync(path + '.broken', 'broken')
  assert.throws(() => connect(true, path + '.broken'))
  assert.equal(readFileSync(path + '.broken', 'utf8'), 'broken')
})

test('disabled modules protect all records and audit rows across reopen and reactivation', t => {
  const { connect } = sandbox(t)
  const original = connect(true)
  const setup = example()
  const enabled = localCommunity(original, 'lab', { ...setup, bot: managed() }, () => start)
  enabled.acceptRules('guest')
  enabled.open('guest', request)
  enabled.act('helper', 1, { type: 'claim' })
  enabled.schedule('helper', { title: 'Weekend', startsIn: 10, capacity: 1 })
  enabled.register('guest', 1)
  enabled.ask('helper', { question: 'Choose', options: ['A', 'B'], closesIn: 5 })
  enabled.vote('guest', 1, 1)
  assert.throws(() => enabled.submit('guest', form), /disabled/)
  enabled.issue('helper', 'other', { type: 'timeout', minutes: 1, reason: 'Break' })
  const snapshot = (db: DatabaseSync) => requiredTables.map(table => db.prepare('SELECT * FROM ' + table).all())
  const rows = snapshot(original)
  const guest = enabled.view('guest')
  const transcript = enabled.transcript('helper', 1)
  original.close()

  const db = connect()
  let now = start
  const off = localCommunity(db, 'lab', { ...setup, bot: managed(...exercises, 'verification') }, () => now)
  for (const id of exercises) checkDenied(off, id)
  for (const actor of ['guest', 'other']) assert.throws(() => off.acceptRules(actor), /verification module is disabled/)
  assert.deepEqual(off.view('guest'), guest)
  assert.deepEqual(off.view('guest').roleIds, ['member'])
  assert.deepEqual(off.transcript('guest', 1), transcript)
  assert.throws(() => off.transcript('other', 1), /unavailable/)
  assert.deepEqual(off.view('other').applications, [])
  assert.deepEqual(off.view('other').cases, [])
  assert.equal(off.view('helper').cases[0].status, 'active')
  const partial = localCommunity(db, 'lab', { ...setup, bot: managed('moderation') }, () => now)
  assert.throws(() => partial.acceptRules('other'), /timeout/)
  assert.throws(() => partial.vote('other', 1, 0), /timeout/)
  now += 60_000
  assert.equal(off.view('helper').cases[0].status, 'expired')
  assert.deepEqual(snapshot(db), rows)
  partial.vote('other', 1, 0)
  assert.equal(off.view('guest').polls[0].total, 2)
  checkDatabase(db)
  db.close()

  const on = localCommunity(connect(), 'lab', { ...setup, bot: managed() }, () => now)
  assert.equal(on.acceptRules('guest'), false)
  assert.equal(on.acceptRules('other'), true)
  on.act('guest', 1, { type: 'reply', message: 'Again' })
  assert.equal(on.transcript('helper', 1).history.length, 3)
  assert.equal(on.issue('helper', 'other', { type: 'warning', reason: 'Reminder' }), 2)
  on.leave('guest', 1)
  on.vote('guest', 1, null)
  assert.throws(() => on.review('helper', 1, { status: 'Approved', reason: 'Welcome' }), /disabled/)
  const saved = on.view('guest')
  assert.equal(saved.events[0].attending, 0)
  assert.equal(saved.polls[0].selected, null)
  assert.deepEqual(saved.applications, [])
})

test('managed roles control staff operations and keep stale verification grants from conferring privileges', t => {
  const db = sandbox(t).connect(true)
  const setup = example()
  const legacy = localCommunity(db, 'lab', setup)
  legacy.acceptRules('guest')
  legacy.open('guest', request)
  const bot = managed()
  bot.administration.staffRoleIds = ['member']
  const revised = localCommunity(db, 'lab', { ...setup, bot })
  assert.deepEqual(revised.view('guest').roleIds, [])
  assert.throws(() => revised.acceptRules('other'), /privileges/)
  assert.throws(() => revised.act('helper', 1, { type: 'claim' }), /unavailable/)
  assert.throws(() => revised.schedule('guest', { title: 'Weekend', capacity: 1, startsIn: 10 }), /staff/)
  setup.fixture.members[2].roleIds = ['member']
  const staff = localCommunity(db, 'lab', { ...setup, bot })
  staff.act('other', 1, { type: 'claim' })
  assert.equal(staff.transcript('guest', 1).assigned, 'other')
  bot.administration = { staffRoleIds: ['role-cc-moderator'], testerRoleId: 'member' }
  const tester = localCommunity(db, 'lab', { ...setup, bot })
  assert.equal(tester.view('guest').verifiedAt, null)
  assert.throws(() => tester.acceptRules('guest'), /privileges/)
  assert.throws(() => tester.submit('other', form), /disabled/)
})

test('database CLI loads switches for actions, resumes each demo exercise once and preserves recovery commands', t => {
  const dir = dirname(sandbox(t).path)
  const { config, fixture, settings } = example()
  fixture.members[1].id = 'newcomer'
  fixture.members[2].id = 'player'
  const bot = managed(...exercises, 'verification')
  const write = (name: string, value: unknown) => writeFileSync(join(dir, name), JSON.stringify(value))
  mkdirSync(join(dir, 'config'))
  write('discord-designer.json', { autoLink: true, botManagement: true, administration: bot.administration })
  write('config/server.json', config)
  write('config/permissions.json', fixture)
  write('config/community.json', settings)
  write('config/bot.json', bot.config)

  const run = (code: number, ...args: string[]) => offlineCommand(dir, 'database/cli', code, ...args)
  assert.match(run(0, 'init'), /members · 3/)
  assert.match(run(1, 'accept-rules', 'newcomer'), /verification module is disabled/)
  assert.match(run(0, 'demo'), /audit · 0/)
  bot.config.modules.polls = true
  write('config/bot.json', bot.config)
  const partial = run(0, 'demo')
  assert.match(partial, /Votes · 1/)
  assert.doesNotMatch(partial, /Ticket entries|Waiting/)
  assert.match(partial, /audit · 2/)
  assert.match(run(0, 'demo'), /audit · 2/)
  write('config/bot.json', managed().config)
  const full = run(0, 'demo')
  assert.doesNotMatch(full, /application|playtest/i)
  assert.match(full, /Ticket entries · 3/)
  assert.match(full, /Waiting · 1/)
  const timeline = 'Case #1 · reported → claimed → investigated → warning → appealed → upheld'
  assert.ok(full.includes(timeline))
  assert.match(full, /audit · 15/)
  const resumed = run(0, 'demo')
  assert.ok(resumed.includes(timeline))
  assert.match(resumed, /No new activity\.[\s\S]*audit · 15/)
  assert.match(run(0, 'accept-rules', 'newcomer'), /Sample verification saved/)
  write('config/bot.json', {})
  run(1, 'demo')
  run(1, 'accept-rules', 'player')
  assert.match(run(0, 'status'), /audit · 1/)
  assert.match(run(0, 'status'), /giveaway_history · 0/)
  assert.match(run(0, 'audit'), /rules.accept/)
  assert.match(run(0, 'check'), /Integrity OK/)
  assert.match(run(0, 'backup'), /Verified offline backup/)
})

test('disabled module actions fail before a competing write lock, even on a reopened scope', t => {
  const { connect } = sandbox(t)
  const owner = connect(true)
  localCommunity(owner, 'lab', example())
  const reader = connect()
  reader.exec('PRAGMA busy_timeout=0')
  transaction(owner, true, () => {
    const off = localCommunity(reader, 'lab', { ...example(), bot: managed(...exercises, 'verification') })
    for (const id of exercises) checkDenied(off, id)
    assert.throws(() => off.acceptRules('guest'), /verification module is disabled/)
    assert.throws(() => off.submit('guest', form), /disabled/)
    assert.deepEqual(off.view('guest').tickets, [])
    assert.equal(reader.isTransaction, false)
  })
})

test('V1 upgrades once to the current schema and historical applications stay private and read-only across restart', t => {
  const { connect, path } = sandbox(t)
  const original = new DatabaseSync(path)
  original.exec('PRAGMA application_id=0x43434254; PRAGMA user_version=1')
  original.exec(schemaV1)
  const record = { id: 1, applicant: 'guest', ...form, status: 'Pending' }
  original.prepare('INSERT INTO applications(scope,id,body) VALUES (?,?,?)').run('lab', 1, JSON.stringify(record))
  original.close()

  assert.throws(() => connect(), /unsupported/)
  for (const bot of [undefined, managed(), managed('playtesting')]) {
    const db = connect(true)
    assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, schemaVersion)
    assert.equal(db.prepare('SELECT count(*) AS n FROM knowledge_articles').get()!.n, 0)
    assert.equal(db.prepare('SELECT count(*) AS n FROM giveaway_history').get()!.n, 0)
    const community = localCommunity(db, 'lab', { ...example(), bot })
    assert.deepEqual(community.view('guest').applications, [record])
    assert.deepEqual(community.view('helper').applications, [record])
    assert.deepEqual(community.view('other').applications, [])
    assert.throws(() => community.view('missing'), /Unknown member/)
    assert.deepEqual(localCommunity(db, 'second', example()).view('helper').applications, [])
    assert.throws(() => community.submit('other', form), /disabled/)
    assert.throws(() => community.withdraw('guest', 1), /disabled/)
    assert.throws(() => community.review('helper', 1, { status: 'Approved', reason: 'Welcome' }), /disabled/)
    assert.equal(db.prepare('SELECT body FROM applications').get()!.body, JSON.stringify(record))
    assert.equal(db.prepare('SELECT count(*) AS n FROM audit').get()!.n, 0)
    checkDatabase(db)
    db.close()
  }
})

test('migration conflicts roll back V2 tables and leave the V1 version and existing rows intact', t => {
  const { connect, path } = sandbox(t)
  const original = new DatabaseSync(path)
  original.exec('PRAGMA application_id=0x43434254; PRAGMA user_version=1')
  original.exec(schemaV1)
  original.exec("INSERT INTO members VALUES ('lab','guest',1); CREATE TABLE knowledge_feedback(id INTEGER)")
  original.close()
  assert.throws(() => connect(true))
  const reopened = new DatabaseSync(path, { readOnly: true })
  try {
    assert.equal(reopened.prepare('PRAGMA user_version').get()!.user_version, 1)
    assert.equal(reopened.prepare('SELECT id FROM members').get()!.id, 'guest')
    assert.equal(reopened.prepare("SELECT name FROM sqlite_schema WHERE name='knowledge_revisions'").get(), undefined)
  } finally { reopened.close() }
})

test('community giveaways observe verification grants and active timeouts at draw time', t => {
  const { connect } = sandbox(t)
  let now = start
  const bot = managed()
  bot.extensions = { ...parseExtensions(), giveaways: true }
  const community = localCommunity(connect(true), 'lab', { ...example(), bot }, () => now)
  const { giveaways } = community
  const input = {
    title: 'Festival', prize: 'Fictional badge', startsAt: now, endsAt: now + 1000,
    winnerCount: 1, requiredRoleIds: ['member'],
  }
  assert.throws(() => giveaways.create('helper', { ...input, excludedRoleIds: ['typo'] }), /existing giveaway roles/)
  const id = giveaways.create('helper', input)
  giveaways.activate('helper', id, 1)
  assert.throws(() => giveaways.enter('guest', id, 0), /roles/)
  community.acceptRules('guest')
  giveaways.enter('guest', id, 0)
  community.issue('helper', 'guest', { type: 'timeout', minutes: 1, reason: 'Break' })
  now += 1000
  giveaways.end('helper', id, 3)
  assert.throws(() => giveaways.draw('helper', id, 4), /Not enough/)
  now += 60_000
  assert.deepEqual(giveaways.draw('helper', id, 4), ['guest'])
})

test('in-memory initialization creates no file in the working directory', t => {
  const cwd = dirname(sandbox(t).path)
  const source = new URL('../src/database/schema.ts', import.meta.url)
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { openDatabase, checkDatabase } from '${source}'
    const db = openDatabase(':memory:', true)
    checkDatabase(db)
    db.close()
  `], { cwd })
  assert.equal(child.status, 0)
  assert.deepEqual(readdirSync(cwd), [])
})

test('ignored community writes roll back both records and audits', t => {
  const db = sandbox(t).connect(true)
  const bot = localCommunity(db, 'lab', example(), () => start)
  const event = bot.schedule('helper', { title: 'Weekend', startsIn: 10, capacity: 1 })
  const poll = bot.ask('helper', { question: 'Choose', options: ['A', 'B'], closesIn: 5 })
  const snapshot = () => requiredTables.map(table => db.prepare('SELECT * FROM ' + table).all())
  function ignored(table: string, operation: () => void, action = 'INSERT') {
    const before = snapshot()
    db.exec(`CREATE TEMP TRIGGER skip BEFORE ${action} ON ${table} BEGIN SELECT RAISE(IGNORE); END`)
    assert.throws(operation, /Expected one database row/)
    db.exec('DROP TRIGGER skip')
    assert.deepEqual(snapshot(), before)
  }
  for (const table of ['tickets', 'ticket_history', 'audit']) ignored(table, () => bot.open('guest', request))
  for (const table of ['cases', 'audit']) {
    ignored(table, () => bot.issue('helper', 'guest', { type: 'timeout', minutes: 3, reason: 'Timeout' }))
  }
  for (const table of ['verifications', 'audit']) ignored(table, () => bot.acceptRules('guest'))
  for (const table of ['registrations', 'audit']) ignored(table, () => bot.register('guest', event))
  for (const table of ['votes', 'audit']) ignored(table, () => bot.vote('guest', poll, 1))
  bot.vote('guest', poll, 1)
  bot.register('guest', event)
  ignored('votes', () => bot.vote('guest', poll, 0), 'UPDATE')
  ignored('votes', () => bot.vote('guest', poll, null), 'DELETE')
  ignored('registrations', () => bot.leave('guest', event), 'DELETE')
  bot.vote('guest', poll, null)
  const withdrawn = snapshot()
  bot.vote('guest', poll, null)
  assert.deepEqual(snapshot(), withdrawn)
})
