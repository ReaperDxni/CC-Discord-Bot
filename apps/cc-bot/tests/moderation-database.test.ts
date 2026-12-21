import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { schema } from '@reaperdxni/discord-core'
import type { PermissionFixture } from '@reaperdxni/discord-core/permissions'
import { localCommunity } from '../src/database/community.ts'
import { checkDatabase, openDatabase } from '../src/database/schema.ts'
import { managed } from './practice-actions.ts'

const start = 1_800_000_002_312
const timeout = { type: 'timeout', minutes: 1, reason: 'Private decision' } as const
const overturn = { type: 'overturned', reason: 'Private outcome' } as const

function setup() {
  const config = schema.parse({
    version: 1, server: { name: 'Lab', description: '' },
    roles: [{ id: 'role-cc-moderator', name: 'Operator' }, { id: 'admin', name: 'Admin' }],
    categories: [{ id: 'public', name: 'Public', access: 'standard', roles: [], channels: [
      { id: 'rules', name: 'rules', type: 'text' },
    ] }],
  })
  const fixture: PermissionFixture = {
    version: 1, everyone: ['ViewChannel', 'ReadMessageHistory'], overwrites: [],
    roles: [{ id: 'role-cc-moderator', permissions: [] }, { id: '@bot', permissions: [] },
      { id: 'admin', permissions: ['Administrator'] }],
    members: [{ id: 'helper', roleIds: ['role-cc-moderator'] }, { id: 'second', roleIds: ['role-cc-moderator'] },
      { id: 'guest', roleIds: [] }, { id: 'other', roleIds: [] }, { id: 'protected', roleIds: ['admin'] }],
  }
  const settings = { version: 1 as const, welcome: { channelId: 'rules', template: 'Welcome' } }
  return { config, fixture, settings, threads: [], bot: managed() }
}

function sandbox(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cc-cases-'))
  const path = join(dir, 'community.sqlite')
  const connections: DatabaseSync[] = []
  function connect() {
    const db = openDatabase(path, connections.length === 0)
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
  return [db.prepare('SELECT * FROM cases ORDER BY scope,id').all(), db.prepare('SELECT * FROM audit ORDER BY seq').all()]
}

test('legacy warnings and reported timeouts survive process restart and both appeal outcomes persist', t => {
  const { connect, path } = sandbox(t)
  const db = connect()
  db.prepare('INSERT INTO cases(scope,id,body) VALUES (?,?,?)').run('lab', 1, JSON.stringify({
    id: 1, actor: 'helper', target: 'other', at: 1, type: 'warning', reason: 'Private reminder', expires: null,
  }))
  db.close()
  const source = new URL('../src/database/', import.meta.url)
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { openDatabase } from '${source}schema.ts'
    import { localCommunity } from '${source}community.ts'
    const db = openDatabase(process.argv[1])
    const bot = localCommunity(db, 'lab', JSON.parse(process.argv[2]), () => ${start})
    const id = bot.report('other', 'guest', 'Private report')
    bot.claim('helper', id)
    bot.investigate('helper', id, 'Private note')
    bot.resolve('helper', id, ${JSON.stringify(timeout)})
    bot.appeal('guest', id, 'Private appeal')
    bot.appeal('other', 1, 'Private request')
    db.close()
  `, path, JSON.stringify(setup())], { encoding: 'utf8' })
  assert.equal(child.status, 0, child.stderr)
  const reopened = connect()
  const bot = localCommunity(reopened, 'lab', setup(), () => start + 1)
  assert.equal(bot.view('guest').muted, true)
  assert.deepEqual(bot.view('guest').cases, [])
  assert.throws(() => bot.search('other'))
  assert.throws(() => bot.ownDecisions('unknown'))
  assert.doesNotMatch(JSON.stringify(bot.ownDecisions('guest')), /Private report|Private note|other/)
  const matches = bot.search('second', { member: 'guest', status: 'appealed', type: 'timeout' })
  assert.deepEqual(matches.map(c => c.id), [2])
  assert.equal(matches[0].report?.notes[0].reason, 'Private note')
  bot.reviewAppeal('second', 2, overturn)
  bot.reviewAppeal('helper', 1, { type: 'upheld', reason: 'Private review' })
  reopened.close()

  const final = connect()
  const restored = localCommunity(final, 'lab', setup(), () => start + 2)
  assert.equal(restored.view('guest').muted, false)
  const [report, warning] = restored.view('helper').cases
  assert.deepEqual(report.events.map(e => e.type), ['reported', 'claimed', 'investigated', 'timeout', 'appealed', 'overturned'])
  assert.equal(report.reason, timeout.reason)
  assert.equal(report.reversal?.reason, overturn.reason)
  assert.equal(warning.reason, 'Private reminder')
  assert.equal(warning.status, 'active')
  assert.equal(restored.ownDecisions('other')[0].appeal?.outcome?.type, 'upheld')
  const audit = snapshot(final)[1]
  assert.equal(audit.length, 8)
  assert.deepEqual(audit.map(row => row.resource), [2, 2, 2, 2, 2, 1, 2, 1])
  assert.doesNotMatch(JSON.stringify(audit), /Private/)
  assert.equal(restored.issue('helper', 'other', timeout), 3)
  checkDatabase(final)
})

test('interleaved claims reload assignment, isolate scopes and enforce current roster protections', t => {
  const { connect } = sandbox(t)
  const db = connect()
  const a = localCommunity(db, 'lab', setup())
  const b = localCommunity(connect(), 'lab', setup())
  const isolated = localCommunity(db, 'other', setup())
  assert.throws(() => a.report('guest', 'protected', 'Report'))
  assert.throws(() => a.report('guest', 'second', 'Report'))
  const id = a.report('other', 'guest', 'Report')
  assert.deepEqual(isolated.search('helper'), [])
  assert.equal(isolated.report('guest', 'other', 'Another'), id)
  assert.equal(b.search('second')[0].status, 'open')
  a.claim('helper', id)
  const before = snapshot(db)
  assert.throws(() => b.claim('second', id))
  assert.throws(() => b.resolve('second', id, timeout))
  const changed = setup()
  changed.fixture.members[0].roleIds = []
  const demoted = localCommunity(db, 'lab', changed)
  assert.throws(() => demoted.investigate('helper', id, 'Note'))
  assert.throws(() => demoted.search('helper'))
  changed.fixture.members[0].roleIds = ['role-cc-moderator']
  changed.fixture.members[2].roleIds = ['admin']
  const promoted = localCommunity(db, 'lab', changed)
  assert.deepEqual(promoted.search('helper'), [])
  assert.throws(() => promoted.resolve('helper', id, timeout))
  assert.deepEqual(snapshot(db), before)
  b.resolve('helper', id, { type: 'dismissal', reason: 'No evidence' })
  assert.equal(a.search('helper')[0].status, 'dismissed')
  assert.equal(isolated.search('helper')[0].status, 'open')
})

test('disabled moderation blocks every workflow mutation but preserves scoped reads and exact expiry', t => {
  const { connect } = sandbox(t)
  const db = connect()
  const online = localCommunity(db, 'lab', setup(), () => start)
  const id = online.report('other', 'guest', 'Report')
  online.claim('helper', id)
  online.resolve('helper', id, timeout)
  const before = snapshot(db)
  let now = start + 59_999
  const off = localCommunity(db, 'lab', { ...setup(), bot: managed('moderation') }, () => now)
  for (const action of [
    () => off.report('other', 'guest', 'Report'), () => off.claim('helper', id),
    () => off.investigate('helper', id, 'Note'), () => off.resolve('helper', id, timeout),
    () => off.appeal('guest', id, 'Appeal'), () => off.reviewAppeal('helper', id, overturn),
  ]) assert.throws(action, /moderation module is disabled/)
  assert.deepEqual(off.search('helper'), online.view('helper').cases)
  assert.deepEqual(off.ownDecisions('guest'), online.ownDecisions('guest'))
  assert.equal(off.view('guest').muted, true)
  now++
  assert.equal(off.view('guest').muted, false)
  assert.equal(off.ownDecisions('guest')[0].status, 'expired')
  assert.deepEqual(snapshot(db), before)
})

test('audit abort rolls back every workflow step, including imposing and lifting a timeout', t => {
  const { connect } = sandbox(t)
  const db = connect()
  const bot = localCommunity(db, 'lab', setup(), () => start)
  function retry<T>(action: () => T) {
    const before = snapshot(db)
    const muted = bot.view('guest').muted
    db.exec("CREATE TEMP TRIGGER fail BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'audit failure'); END")
    assert.throws(action, /audit failure/)
    db.exec('DROP TRIGGER fail')
    assert.deepEqual(snapshot(db), before)
    assert.equal(bot.view('guest').muted, muted)
    return action()
  }
  const id = retry(() => bot.report('other', 'guest', 'Report'))
  retry(() => bot.claim('helper', id))
  retry(() => bot.investigate('helper', id, 'Note'))
  retry(() => bot.resolve('helper', id, { ...timeout, note: 'Final note' }))
  assert.deepEqual(bot.search('helper')[0].report?.notes.map(note => note.reason), ['Note', 'Final note'])
  assert.equal(bot.view('guest').muted, true)
  retry(() => bot.appeal('guest', id, 'Appeal'))
  retry(() => bot.reviewAppeal('second', id, overturn))
  assert.equal(bot.view('guest').muted, false)
  assert.equal(snapshot(db)[1].length, 6)
})
