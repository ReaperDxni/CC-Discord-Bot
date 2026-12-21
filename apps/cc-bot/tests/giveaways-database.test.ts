import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ModuleDisabled, parseExtensions, SetupError } from '@reaperdxni/discord-core'
import type { GiveawayInput, RandomIndex } from '@reaperdxni/discord-community'
import { localGiveaways } from '../src/database/giveaways.ts'
import { localSuggestions } from '../src/database/suggestions.ts'
import {
  checkDatabase, openDatabase, requiredTables, schemaV1, schemaV2, schemaV3, schemaV4,
  schemaVersion, tables, transaction,
} from '../src/database/schema.ts'

const start = 1_800_000_002_312
const deadline = start + 60_000
const enabled = { ...parseExtensions(), giveaways: true }
const profiles = ['staff', 'helper', 'player', 'guest', 'visitor', 'farmer'].map(id => ({
  id, staff: id === 'staff' || id === 'helper',
}))
const prize: GiveawayInput = {
  title: 'Harvest festival', prize: 'Fictional orchard badge', startsAt: start, endsAt: deadline,
  winnerCount: 1, requiredRoleIds: ['member'], excludedRoleIds: ['blocked'],
}
const reason = 'Previous winner declined.'

function register(db: DatabaseSync, scope: string) {
  const insert = db.prepare('INSERT INTO members(scope,id,joined_at) VALUES (?,?,?)')
  for (const profile of profiles) insert.run(scope, profile.id, start - 1)
}

function sandbox(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cc-giveaways-'))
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
  function fresh() {
    const db = connect(true)
    register(db, 'lab')
    return db
  }
  function legacy() {
    const db = new DatabaseSync(path)
    connections.push(db)
    db.exec(schemaV1 + schemaV2 + schemaV3 + schemaV4 + 'PRAGMA application_id=0x43434254; PRAGMA user_version=4;')
    register(db, 'lab')
    db.prepare('INSERT INTO applications(scope,id,body) VALUES (?,?,?)').run('lab', 1, '{"id":1}')
    const { state, clock } = session(db)
    const suggestions = localSuggestions(db, 'lab', { ...enabled, suggestions: true }, clock, state)
    suggestions.submit('guest', { title: 'Seeds', description: 'Label seeds', problem: 'Identical', improvement: 'Add icons' })
    suggestions.transition('helper', 1, 1, 'Published', 'Approved.')
    suggestions.vote('player', 1, 1, 0, 'up')
    return db
  }
  return { path, connect, fresh, legacy }
}

function snapshot(db: DatabaseSync, names = requiredTables) {
  return names.map(table => db.prepare('SELECT * FROM ' + table).all())
}

function session(db: DatabaseSync, scope = 'lab', randomIndex: RandomIndex = () => 0) {
  const muted = new Set<string>()
  const roster = structuredClone(profiles)
  const members = profiles.map(({ id }) => ({ id, roleIds: ['member'] })).reverse()
  const time = { at: start }
  const clock = () => time.at
  const state = (at: number) => {
    assert.equal(db.isTransaction, true)
    assert.equal(at, time.at)
    return { profiles: roster, active: { members }, cases: { muted: (actor: string) => muted.has(actor) } }
  }
  const service = localGiveaways(db, scope, enabled, clock, state, randomIndex)
  return { service, muted, roster, members, time, clock, state }
}

function ended(db: DatabaseSync, scope = 'lab', randomIndex?: RandomIndex) {
  const context = session(db, scope, randomIndex)
  const { service, time } = context
  const id = service.create('staff', prize)
  service.activate('staff', id, 1)
  for (const actor of ['player', 'guest', 'visitor', 'farmer']) service.enter(actor, id, 0)
  time.at = deadline
  service.end('staff', id, 6)
  return { ...context, id }
}

test('explicit V4 upgrade and repeat initialization preserve all existing records and completed drawings', t => {
  const { legacy, connect } = sandbox(t)
  const old = legacy()
  const before = snapshot(old, tables)
  old.close()
  assert.throws(() => connect(), /unsupported/)
  const db = connect(true)
  assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, schemaVersion)
  assert.deepEqual(snapshot(db, tables), before)
  assert.deepEqual(session(db).service.manage('staff'), [])
  const { service, id } = ended(db)
  assert.equal(id, 1)
  assert.deepEqual(service.draw('staff', id, 7), ['player'])
  const after = snapshot(db)
  db.close()
  const reopened = connect(true)
  assert.deepEqual(snapshot(reopened), after)
  checkDatabase(reopened)
})

test('late V5 migration failure rolls back the new table and leaves V4 data and version unchanged', t => {
  const { legacy, connect, path } = sandbox(t)
  const old = legacy()
  old.exec('CREATE INDEX giveaway_initial_draw ON members(scope, id)')
  const before = snapshot(old, tables)
  old.close()
  assert.throws(() => connect(true), /already exists/)
  const unchanged = new DatabaseSync(path, { readOnly: true })
  try {
    assert.equal(unchanged.prepare('PRAGMA user_version').get()!.user_version, 4)
    assert.equal(unchanged.prepare("SELECT 1 FROM sqlite_schema WHERE name='giveaway_history'").get(), undefined)
    assert.deepEqual(snapshot(unchanged, tables), before)
  } finally { unchanged.close() }
})

test('two connections enforce exact registration boundaries, independent entry revisions and stale staff decisions', t => {
  const { fresh, connect } = sandbox(t)
  const db = fresh()
  const a = session(db)
  const b = session(connect())
  a.time.at = b.time.at = start - 1
  const id = a.service.create('staff', prize)
  assert.deepEqual(b.service.list('player'), [])
  assert.throws(() => b.service.create('helper', prize), /already exists/)
  b.service.schedule('helper', id, 1)
  assert.throws(() => a.service.activate('staff', id, 2), /window/)
  a.time.at = b.time.at = start
  a.service.activate('staff', id, 2)
  const entry = b.service.list('guest')[0]
  a.service.enter('player', id, 0)
  b.service.enter('guest', id, entry.entryRevision)
  assert.throws(() => a.service.enter('guest', id, 0), /latest/)
  assert.throws(() => b.service.enter('player', id, 1), /already/)
  assert.equal(a.service.list('guest')[0].participantCount, 2)
  b.time.at = deadline - 1
  b.service.withdraw('guest', id, 1)
  a.time.at = deadline - 1
  assert.throws(() => a.service.enter('guest', id, 0), /latest/)
  a.service.enter('guest', id, 2)
  assert.throws(() => b.service.withdraw('guest', id, 1), /latest/)
  assert.throws(() => a.service.end('staff', id, 7), /window/)
  a.time.at = b.time.at = deadline
  assert.throws(() => a.service.enter('visitor', id, 0), /closed/)
  assert.throws(() => b.service.withdraw('guest', id, 3), /closed/)
  assert.throws(() => b.service.end('helper', id, 6), /latest/)
  a.service.end('staff', id, 7)
  const revision = b.service.manage('helper')[0].revision
  assert.deepEqual(a.service.draw('staff', id, revision), ['player'])
  const before = snapshot(db)
  assert.throws(() => b.service.draw('helper', id, revision), /latest/)
  assert.throws(() => b.service.draw('helper', id, revision + 1), /status/)
  assert.throws(() => b.service.reroll('helper', id, revision, reason), /latest/)
  assert.deepEqual(snapshot(db), before)
  assert.match(b.service.list('player')[0].announcement!, /You won!/)
  checkDatabase(db)
})

// Both processes start with the same revision. A stale action has its own exit code.
async function compete(path: string, method: 'enter' | 'draw', actor: string, revision: number) {
  const source = new URL('../src/database/', import.meta.url)
  const child = spawn(process.execPath, ['--input-type=module', '--eval', `
    import { openDatabase } from '${source}schema.ts'
    import { localGiveaways } from '${source}giveaways.ts'
    const db = openDatabase(process.argv[1])
    const profiles = ${JSON.stringify(profiles)}
    const active = { members: profiles.map(({id}) => ({ id, roleIds: ['member'] })) }
    const state = () => ({ profiles, active, cases: { muted: () => false } })
    const service = localGiveaways(db, 'lab', ${JSON.stringify(enabled)}, () => ${method === 'enter' ? start : deadline}, state, () => 0)
    try {
      service[process.argv[2]](process.argv[3], 1, Number(process.argv[4]))
    } catch (error) {
      process.exitCode = /latest/.test(error.message) ? 2 : 1
    } finally { db.close() }
  `, path, method, actor, String(revision)], { stdio: 'ignore' })
  return new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
}

test('competing processes commit independent entries and exactly one draw across a restart', async t => {
  const { fresh, path, connect } = sandbox(t)
  const db = fresh()
  const { service } = session(db)
  service.create('staff', { ...prize, winnerCount: 2 })
  service.activate('staff', 1, 1)
  db.close()
  const entries = await Promise.all([
    compete(path, 'enter', 'player', 0), compete(path, 'enter', 'player', 0), compete(path, 'enter', 'guest', 0),
  ])
  assert.equal(entries[2], 0)
  assert.deepEqual(entries.slice(0, 2).sort(), [0, 2])
  const reopened = connect()
  const current = session(reopened)
  current.time.at = deadline
  assert.equal(current.service.list('player')[0].participantCount, 2)
  current.service.end('staff', 1, 4)
  reopened.close()
  const draws = await Promise.all([compete(path, 'draw', 'staff', 5), compete(path, 'draw', 'helper', 5)])
  assert.deepEqual(draws.sort(), [0, 2])
  const completed = connect()
  const resumed = session(completed, 'lab', () => assert.fail('Unexpected redraw'))
  resumed.time.at = deadline + 1
  assert.deepEqual(resumed.service.manage('helper')[0].winners.sort(), ['guest', 'player'])
  assert.throws(() => resumed.service.draw('staff', 1, 6), /status/)
  assert.equal(completed.prepare("SELECT count(*) AS n FROM audit WHERE action='giveaway.draw'").get()!.n, 1)
  checkDatabase(completed)
})

test('trusted grants, departures, staff changes and timeouts are checked on each write and never rewrite old results', t => {
  const { fresh, connect } = sandbox(t)
  const db = fresh()
  const { service, id, muted, members, roster } = ended(db)
  const before = snapshot(db)
  members.find(row => row.id === 'guest')!.roleIds.push('blocked')
  members.find(row => row.id === 'player')!.roleIds = []
  roster.splice(roster.findIndex(row => row.id === 'visitor'), 1)
  members.splice(members.findIndex(row => row.id === 'visitor'), 1)
  roster.find(row => row.id === 'helper')!.staff = false
  muted.add('farmer')
  muted.add('staff')
  for (const actor of ['player', 'visitor', 'staff', 'helper']) {
    assert.throws(() => service.manage(actor), SetupError)
    assert.throws(() => service.history(actor, id), SetupError)
    assert.throws(() => service.draw(actor, id, 7), SetupError)
    assert.throws(() => service.reroll(actor, id, 7, reason), SetupError)
  }
  assert.throws(() => service.list('visitor'), /Unknown/)
  muted.delete('staff')
  assert.equal(service.manage('staff')[0].eligibleCount, 0)
  assert.throws(() => service.draw('staff', id, 7), /Need 1, found 0/)
  assert.deepEqual(snapshot(db), before)
  muted.delete('farmer')
  assert.deepEqual(service.draw('staff', id, 7), ['farmer'])
  assert.throws(() => service.reroll('staff', id, 8, reason), /found 0/)
  members.find(row => row.id === 'guest')!.roleIds.pop()
  assert.throws(() => service.reroll('staff', id, 8, ' '), /reason/)
  assert.throws(() => service.reroll('guest', id, 8, reason), /staff/)
  assert.deepEqual(service.reroll('staff', id, 8, reason), ['guest'])
  const history = service.history('staff', id)
  assert.deepEqual(history.slice(-2), [
    { type: 'draw', id, actor: 'staff', at: deadline, revision: 8, eligible: ['farmer'], winners: ['farmer'] },
    { type: 'reroll', id, actor: 'staff', at: deadline, revision: 9, eligible: ['guest'], winners: ['guest'], reason },
  ])
  db.close()
  const resumed = session(connect(), 'lab', () => assert.fail('Restoration must never select winners'))
  resumed.time.at = deadline + 1
  resumed.roster.splice(resumed.roster.findIndex(row => row.id === 'farmer'), 1)
  resumed.members.find(row => row.id === 'guest')!.roleIds = []
  resumed.muted.add('staff')
  assert.deepEqual(resumed.service.history('helper', id), history)
  assert.deepEqual(resumed.service.manage('helper')[0].winners, ['guest'])
  assert.match(resumed.service.list('guest')[0].announcement!, /reroll.*You won!/)
  assert.doesNotMatch(JSON.stringify(resumed.service.list('player')), /farmer|guest|staff|declined|participants|winners/)
  assert.throws(() => resumed.service.draw('helper', id, 9), /status/)
})

test('entry authorization uses role IDs by member identity and current timeouts', t => {
  const db = sandbox(t).fresh()
  const { service, members, muted } = session(db)
  const id = service.create('staff', prize)
  service.activate('staff', id, 1)
  const guest = members.find(member => member.id === 'guest')!
  guest.roleIds = []
  assert.throws(() => service.enter('guest', id, 0), /roles/)
  guest.roleIds = ['member', 'blocked']
  assert.throws(() => service.enter('guest', id, 0), /roles/)
  guest.roleIds.pop()
  muted.add('guest')
  assert.throws(() => service.enter('guest', id, 0), /timeout/)
  muted.clear()
  service.enter('guest', id, 0)
  muted.add('guest')
  assert.throws(() => service.withdraw('guest', id, 1), /timeout/)
  assert.equal(service.list('guest')[0].entered, true)
  assert.throws(() => service.cancel('guest', id, 3), /timeout/)
  service.cancel('helper', id, 3)
  assert.equal(service.list('player')[0].status, 'Cancelled')
  assert.throws(() => service.enter('player', id, 0), /closed/)
})

test('missing and disabled switches block all writes before a competing lock and preserve authorized reads', t => {
  const { fresh, connect } = sandbox(t)
  const db = fresh()
  const { service, id } = ended(db)
  service.draw('staff', id, 7)
  const observer = connect()
  observer.exec('PRAGMA busy_timeout=0')
  const { state, clock, time, service: active } = session(observer)
  time.at = deadline
  const before = snapshot(db)
  transaction(db, true, () => {
    assert.throws(() => active.reroll('staff', id, 8, reason), /locked/)
    for (const extensions of [undefined, parseExtensions()]) {
      const disabled = localGiveaways(observer, 'lab', extensions, clock, state)
      assert.deepEqual(disabled.list('player'), service.list('player'))
      assert.deepEqual(disabled.history('staff', id), service.history('staff', id))
      assert.equal(disabled.manage('staff')[0].canReroll, false)
      assert.throws(() => disabled.history('guest', id), /staff/)
      assert.throws(() => disabled.manage('guest'), /staff/)
      assert.throws(() => disabled.list('missing'), /Unknown/)
      assert.throws(() => disabled.create('staff', prize), ModuleDisabled)
      for (const action of ['activate', 'schedule', 'end', 'cancel', 'draw'] as const) {
        assert.throws(() => disabled[action]('staff', id, 8), ModuleDisabled)
      }
      assert.throws(() => disabled.reroll('staff', id, 8, reason), ModuleDisabled)
      assert.throws(() => disabled.enter('guest', id, 1), ModuleDisabled)
      assert.throws(() => disabled.withdraw('guest', id, 1), ModuleDisabled)
    }
  })
  assert.deepEqual(snapshot(db), before)
  assert.deepEqual(active.reroll('staff', id, 8, reason), ['guest'])
})

test('history and metadata commit together even with ignored inserts, aborted audit writes or outer rollback', t => {
  const db = sandbox(t).fresh()
  const { service, id } = ended(db)
  function failure(work: () => void) {
    const before = snapshot(db)
    for (const table of ['giveaway_history', 'audit']) {
      db.exec('CREATE TEMP TRIGGER skip BEFORE INSERT ON ' + table + ' BEGIN SELECT RAISE(IGNORE); END')
      assert.throws(work, SetupError)
      db.exec('DROP TRIGGER skip')
      assert.deepEqual(snapshot(db), before)
    }
    db.exec("CREATE TEMP TRIGGER fail BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'audit failure'); END")
    assert.throws(work, /audit failure/)
    db.exec('DROP TRIGGER fail')
    assert.deepEqual(snapshot(db), before)
    assert.throws(() => transaction(db, true, () => {
      work()
      throw new SetupError('Rollback requested.')
    }), /Rollback requested/)
    assert.deepEqual(snapshot(db), before)
  }
  failure(() => service.draw('helper', id, 7))
  assert.equal(service.list('player')[0].announcement, null)
  assert.deepEqual(service.draw('helper', id, 7), ['player'])
  failure(() => service.reroll('helper', id, 8, reason))
  assert.equal(service.list('player')[0].won, true)
  assert.deepEqual(service.reroll('helper', id, 8, reason), ['guest'])
  const audit = db.prepare('SELECT * FROM audit ORDER BY seq').all()
  assert.deepEqual(audit.map(row => ({ ...row })), service.history('staff', id).map((event, index) => ({
    seq: index + 1, scope: 'lab', at: event.at, actor: event.actor, action: 'giveaway.' + event.type, resource: event.id,
  })))
  assert.doesNotMatch(JSON.stringify(audit.slice(-2)), /player|guest|visitor|farmer|declined|badge|member|blocked/)
  checkDatabase(db)
})

test('the same giveaway and winners in different scopes have isolated histories, draws and audits', t => {
  const db = sandbox(t).fresh()
  register(db, 'second')
  const a = ended(db)
  const b = ended(db, 'second')
  assert.equal(a.id, b.id)
  a.service.draw('staff', a.id, 7)
  assert.equal(b.service.list('guest')[0].status, 'Ended')
  b.service.draw('staff', b.id, 7)
  a.service.reroll('helper', a.id, 8, reason)
  assert.equal(b.service.list('player')[0].won, true)
  assert.equal(a.service.list('player')[0].won, false)
  assert.equal(b.service.history('staff', b.id).length, 8)
  const draft = a.service.create('staff', { ...prize, startsAt: deadline, endsAt: deadline + 1 })
  assert.throws(() => b.service.history('staff', draft), /unavailable/)
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit WHERE scope='second'").get()!.n, 8)
  checkDatabase(db)
})

test('SQLite enforces immutable history, scoped references, unique entries and a single initial draw', t => {
  const db = sandbox(t).fresh()
  const { service, id } = ended(db)
  service.draw('staff', id, 7)
  register(db, 'second')
  const insert = db.prepare('INSERT INTO giveaway_history(scope,position,event) VALUES (?,?,?)')
  const event = { type: 'reroll', id, revision: 9, actor: 'staff', at: deadline, reason, eligible: ['guest'], winners: ['guest'] }
  const attempt = (patch: object) => insert.run('lab', 9, JSON.stringify({ ...event, ...patch }))
  const before = snapshot(db)
  assert.throws(() => db.exec("UPDATE giveaway_history SET event='{}'"), /immutable/)
  assert.throws(() => db.exec('DELETE FROM giveaway_history'), /immutable/)
  assert.throws(() => db.prepare('INSERT OR REPLACE INTO giveaway_history(scope,position,event) VALUES (?,?,?)')
    .run('lab', 8, JSON.stringify(event)), /immutable/)
  assert.throws(() => insert.run('second', 1, JSON.stringify(event)), /FOREIGN KEY/)
  assert.throws(() => attempt({ actor: 'missing' }), /FOREIGN KEY/)
  assert.throws(() => attempt({ id: 2 }), /FOREIGN KEY/)
  assert.throws(() => attempt({ type: 'draw', reason: undefined }), /UNIQUE/)
  assert.throws(() => attempt({ revision: 8 }), /UNIQUE/)
  assert.throws(() => attempt({ reason: ' ' }), /CHECK/)
  assert.throws(() => attempt({ winners: [] }), /CHECK/)
  assert.throws(() => attempt({ winners: ['player'], eligible: ['player'] }), /Repeated giveaway winner/)
  assert.throws(() => attempt({ winners: ['guest', 'guest'], eligible: ['guest', 'visitor'] }), /Repeated giveaway winner/)
  const entry = { type: 'enter', id, revision: 9, actor: 'guest', at: deadline, entryRevision: 1 }
  assert.throws(() => insert.run('lab', 9, JSON.stringify(entry)), /UNIQUE/)
  assert.throws(() => insert.run('lab', 9, JSON.stringify({ ...entry, entryRevision: 2 })), /CHECK/)
  assert.deepEqual(snapshot(db), before)
  checkDatabase(db)
})

test('malformed draw history and duplicate JSON keys fail closed without leaking contents or poisoning other scopes', t => {
  const db = sandbox(t).fresh()
  const draw = { type: 'draw', id: 1, revision: 8, actor: 'staff', at: deadline, eligible: ['player'], winners: ['player'] }
  const raw = JSON.stringify(draw)
  const insert = db.prepare('INSERT INTO giveaway_history(scope,position,event) VALUES (?,?,?)')
  const invalid = {
    gap: raw,
    duplicate: raw.replace('"staff"', '"staff","actor":"guest"'),
    extra: JSON.stringify({ ...draw, private: 'Confidential' }),
    stale: JSON.stringify({ ...draw, revision: 10 }),
    invalidPool: JSON.stringify({ ...draw, eligible: ['helper'], winners: ['helper'] }),
    invalidWinner: JSON.stringify({ ...draw, winners: ['guest'] }),
    invalidTime: JSON.stringify({ ...draw, at: start }),
    missingDraw: JSON.stringify({ ...draw, type: 'reroll', reason }),
  }
  for (const [scope, event] of Object.entries(invalid)) {
    register(db, scope)
    const { service, id } = ended(db, scope)
    insert.run(scope, scope === 'gap' ? 9 : 8, event)
    const before = snapshot(db)
    const message = scope === 'gap' ? 'Inconsistent giveaway history.' : 'Invalid giveaway history.'
    assert.throws(() => service.list('guest'), { message })
    assert.throws(() => service.manage('staff', id), { message })
    assert.throws(() => service.history('staff', id), { message })
    assert.throws(() => service.draw('staff', id, 7), { message })
    assert.deepEqual(snapshot(db), before)
  }
  assert.deepEqual(ended(db).service.draw('staff', 1, 7), ['player'])
})
