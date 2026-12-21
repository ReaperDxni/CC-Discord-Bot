import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { ModuleDisabled, parseExtensions, SetupError, type SelfRoleContext } from '@reaperdxni/discord-core'
import { createSelfRoles } from '@reaperdxni/discord-community'
import { localSelfRoles } from '../src/database/self-roles.ts'
import {
  checkDatabase, openDatabase, requiredTables, schemaV1, schemaV2, schemaV3, schemaV4, schemaV5,
  schemaVersion, tables, transaction,
} from '../src/database/schema.ts'

const start = 1_800_000_000_000
const enabled = { ...parseExtensions(), selfRoles: true }
const actors = ['apple', 'berry', 'moderator']

function fixture(): SelfRoleContext {
  const ids = ['staff', 'verified', 'host', 'release', 'event', 'patch', 'digest']
  return {
    layout: {
      version: 1, server: { name: 'Orchard', description: '' },
      roles: ids.map(id => ({ id, name: id })),
      categories: [{ id: 'public', name: 'Public', access: 'standard', roles: [],
        channels: [{ id: 'chat', name: 'chat', type: 'text' }] }],
    },
    permissions: {
      version: 1, everyone: ['ViewChannel', 'SendMessages', 'SendMessagesInThreads'],
      roles: [{ id: '@bot', permissions: ['ManageRoles'] }, ...ids.map(id => ({ id, permissions: [] }))],
      members: [
        { id: 'apple', roleIds: ['verified', 'host'] },
        { id: 'berry', roleIds: ['patch'] },
        { id: 'moderator', roleIds: ['staff'] },
      ],
      overwrites: [{ roleId: 'host', channelId: 'chat', deny: ['SendMessagesInThreads'], allow: [] }],
    },
    threads: [{ id: 'private', visibility: 'private', memberIds: ['apple'], channelId: 'chat' }],
    config: {
      version: 1,
      panels: [
        { id: 'news', title: 'News', maxSelections: 2, roles: [
          { roleId: 'patch', description: 'Patch notes', exclusiveGroup: 'frequency' },
          { roleId: 'release', description: 'Game releases' },
          { roleId: 'event', description: 'Community events' },
        ] },
        { id: 'digest', title: 'Summaries', maxSelections: 1, roles: [
          { roleId: 'digest', description: 'Monthly updates', exclusiveGroup: 'frequency' },
        ] },
      ],
    },
    administration: { staffRoleIds: ['staff'] }, verificationRoleId: 'verified',
  }
}

function register(db: DatabaseSync, scope: string) {
  const insert = db.prepare('INSERT INTO members(scope,id,joined_at) VALUES (?,?,?)')
  for (const id of actors) insert.run(scope, id, start - 1)
}

function sandbox(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cc-self-roles-'))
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
  function previous() {
    const db = new DatabaseSync(path)
    connections.push(db)
    db.exec(schemaV1 + schemaV2 + schemaV3 + schemaV4 + schemaV5 + 'PRAGMA application_id=0x43434254; PRAGMA user_version=5;')
    register(db, 'lab')
    db.prepare('INSERT INTO applications(scope,id,body) VALUES (?,?,?)').run('lab', 1, '{"id":1}')
    const event = { type: 'create', id: 1, actor: 'moderator', at: start, revision: 1,
      input: { title: 'Festival', prize: 'Badge', startsAt: start, endsAt: start + 10, winnerCount: 1,
        requiredRoleIds: [], excludedRoleIds: [] } }
    db.prepare('INSERT INTO giveaway_history(scope,position,event) VALUES (?,?,?)').run('lab', 1, JSON.stringify(event))
    db.prepare('INSERT INTO audit(scope,at,actor,action,resource) VALUES (?,?,?,?,?)')
      .run('lab', start, 'moderator', 'giveaway.create', 1)
    return db
  }
  return { path, connect, fresh, previous }
}

function session(db: DatabaseSync, scope = 'lab') {
  const { permissions: active, ...policy } = fixture()
  const profiles = actors.map(id => ({ id })).reverse()
  const muted = new Set<string>()
  const time = { at: start }
  const clock = () => time.at
  function state(at: number) {
    assert.ok(db.isTransaction)
    assert.equal(at, time.at)
    return { profiles, active, cases: { muted: (actor: string) => muted.has(actor) } }
  }
  const service = localSelfRoles(db, scope, enabled, clock, state, policy)
  return { service, clock, state, time, profiles, active, policy, muted }
}

function snapshot(db: DatabaseSync, names = requiredTables) {
  return names.map(table => db.prepare('SELECT * FROM ' + table).all())
}

const previousTables = [...tables, 'giveaway_history']

test('only explicit initialization upgrades V5, preserving earlier tables and surviving restart', t => {
  const { connect, previous } = sandbox(t)
  const old = previous()
  const before = snapshot(old, previousTables)
  old.close()
  assert.throws(() => connect(), /unsupported/)
  const db = connect(true)
  assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, schemaVersion)
  assert.deepEqual(snapshot(db, previousTables), before)
  const { service } = session(db)
  assert.deepEqual(service.history('apple'), [])
  const event = service.add('apple', 'patch', 0)
  const after = snapshot(db)
  db.close()
  const upgraded = connect(true)
  assert.deepEqual(snapshot(upgraded), after)
  checkDatabase(upgraded)
  upgraded.close()
  const reopened = connect()
  const restored = session(reopened).service
  assert.deepEqual(restored.history('apple'), [event])
  assert.deepEqual(restored.current('apple').roleIds, ['verified', 'host', 'patch'])
  assert.equal(restored.remove('apple', 'patch', 1).revision, 2)
  assert.deepEqual(restored.current('apple').roleIds, ['verified', 'host'])
  checkDatabase(reopened)
})

test('a late V6 conflict rolls back the migration, user_version and all changes to V5', t => {
  const { connect, previous, path } = sandbox(t)
  const old = previous()
  old.exec('CREATE TRIGGER self_role_history_no_delete BEFORE DELETE ON members BEGIN SELECT 1; END')
  const before = snapshot(old, previousTables)
  old.close()
  assert.throws(() => connect(true), /already exists/)
  const unchanged = new DatabaseSync(path, { readOnly: true })
  try {
    assert.equal(unchanged.prepare('PRAGMA user_version').get()!.user_version, 5)
    assert.equal(unchanged.prepare("SELECT 1 FROM sqlite_schema WHERE name='self_role_history'").get(), undefined)
    assert.deepEqual(snapshot(unchanged, previousTables), before)
  } finally { unchanged.close() }
})

test('interleaved writers enforce member revisions, selection limits, exclusivity and external grants', t => {
  const { connect, fresh } = sandbox(t)
  const db = fresh()
  const first = session(db).service
  const second = session(connect()).service
  const preview = second.preview('apple', 'release', 'add')
  assert.equal(preview.allowed, true)
  assert.deepEqual(first.current('apple').selectedRoleIds, [])
  first.add('apple', 'patch', 0)
  second.add('berry', 'release', 0)
  const before = snapshot(db)
  assert.throws(() => second.add('apple', 'release', preview.revision), /latest/)
  assert.throws(() => second.remove('apple', 'patch', preview.revision), /latest/)
  assert.throws(() => second.add('apple', 'patch', 1), /already/)
  assert.throws(() => first.add('berry', 'event', 1), /limit/)
  assert.throws(() => first.add('berry', 'digest', 1), /exclusive/)
  assert.throws(() => second.add('apple', 'digest', 1), /exclusive/)
  assert.throws(() => first.remove('berry', 'patch', 1), /assigned outside/)
  assert.throws(() => second.remove('apple', 'event', 1), /not selected/)
  assert.deepEqual(snapshot(db), before)
  second.remove('apple', 'patch', 1)
  first.add('apple', 'digest', 2)
  assert.deepEqual(second.current('apple').selectedRoleIds, ['digest'])
  assert.deepEqual(first.current('berry').selectedRoleIds, ['patch', 'release'])
  checkDatabase(db)
})

function compete(path: string, roleId: string) {
  const source = new URL('../src/database/', import.meta.url)
  const child = spawn(process.execPath, ['--input-type=module', '--eval', `
    import { openDatabase } from '${source}schema.ts'
    import { localSelfRoles } from '${source}self-roles.ts'
    const db = openDatabase(process.argv[1])
    const { permissions: active, ...policy } = ${JSON.stringify(fixture())}
    const state = () => ({ active, profiles: active.members, cases: { muted: () => false } })
    const service = localSelfRoles(db, 'lab', ${JSON.stringify(enabled)}, () => ${start}, state, policy)
    try { service.add('apple', process.argv[2], 0) }
    catch (error) { process.exitCode = /latest/.test(error.message) ? 2 : 1 }
    finally { db.close() }
  `, path, roleId], { stdio: 'ignore' })
  return new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
}

test('two competing processes at revision zero commit exactly one membership change and audit', async t => {
  const { fresh, path, connect } = sandbox(t)
  fresh().close()
  const result = await Promise.all([compete(path, 'patch'), compete(path, 'digest')])
  assert.deepEqual(result.slice().sort(), [0, 2])
  const db = connect()
  const service = session(db).service
  const role = result[0] === 0 ? 'patch' : 'digest'
  assert.deepEqual(service.current('apple').selectedRoleIds, [role])
  assert.deepEqual(service.history('apple'), [{ actor: 'apple', revision: 1, roleId: role, type: 'add', at: start }])
  assert.equal(db.prepare('SELECT count(*) AS n FROM audit').get()!.n, 1)
  checkDatabase(db)
})

test('scope, active roster and registered member identity isolate selections and audit records', t => {
  const db = sandbox(t).fresh()
  register(db, 'second')
  const a = session(db)
  const b = session(db, 'second')
  const lab = a.service.add('apple', 'patch', 0)
  const second = b.service.add('apple', 'digest', 0)
  assert.deepEqual(a.service.history('apple'), [lab])
  assert.deepEqual(b.service.history('apple'), [second])
  assert.deepEqual(a.service.history('moderator'), [])
  assert.deepEqual(b.service.history('berry'), [])
  const before = snapshot(db)
  assert.throws(() => session(db, 'bad scope'), /scope/)
  assert.throws(() => session(db, 'unregistered').service.current('apple'), /Unknown/)
  a.profiles.pop()
  b.active.members.shift()
  for (const { service } of [a, b]) {
    for (const actor of ['apple', 'missing', 'bot']) {
      assert.throws(() => service.current(actor), /Unknown/)
      assert.throws(() => service.history(actor), /Unknown/)
      assert.throws(() => service.remove(actor, 'patch', 1), /Unknown/)
    }
  }
  assert.deepEqual(snapshot(db), before)
  assert.deepEqual(a.service.add('berry', 'event', 0).revision, 1)
  assert.deepEqual(db.prepare('SELECT scope FROM audit ORDER BY seq').all().map(row => row.scope), ['lab', 'second', 'lab'])
})

test('current timeouts, permission changes and combined thread access override an earlier preview', t => {
  const db = sandbox(t).fresh()
  const { active, policy, service, muted } = session(db)
  const before = snapshot(db)
  assert.ok(service.preview('apple', 'event', 'add').allowed)
  muted.add('apple')
  assert.throws(() => service.add('apple', 'event', 0), /timeout/)
  muted.clear()
  active.overwrites.push({ channelId: 'chat', roleId: 'event', allow: ['SendMessagesInThreads'], deny: [] })
  assert.throws(() => service.add('apple', 'event', 0), /grant SendMessagesInThreads at the thread/)
  active.overwrites.pop()
  policy.administration.staffRoleIds.push('event')
  assert.throws(() => service.add('apple', 'event', 0), /staff/)
  policy.administration.staffRoleIds.pop()
  const role = active.roles.find(row => row.id === 'event')!
  role.managed = true
  assert.throws(() => service.add('apple', 'event', 0), /managed/)
  role.managed = false
  assert.deepEqual(snapshot(db), before)
  const event = service.add('apple', 'event', 0)
  const saved = snapshot(db)
  role.permissions.push('Administrator')
  assert.throws(() => service.current('apple'), /Invalid notification role history/)
  assert.throws(() => service.remove('apple', 'event', 1), /Invalid notification role history/)
  assert.deepEqual(service.history('apple'), [event])
  assert.deepEqual(snapshot(db), saved)
  assert.equal(service.add('berry', 'release', 0).revision, 1)
})

test('disabled and missing switches allow private reads but reject changes before taking a write lock', t => {
  const { fresh, connect } = sandbox(t)
  const db = fresh()
  const event = session(db).service.add('apple', 'patch', 0)
  const observer = connect()
  observer.exec('PRAGMA busy_timeout=0')
  const { clock, state, policy, service } = session(observer)
  const before = snapshot(db)
  transaction(db, true, () => {
    assert.throws(() => service.remove('apple', 'patch', 1), /locked/)
    for (const extensions of [undefined, parseExtensions()]) {
      const disabled = localSelfRoles(observer, 'lab', extensions, clock, state, policy)
      assert.deepEqual(disabled.current('apple').selectedRoleIds, ['patch'])
      assert.deepEqual(disabled.history('apple'), [event])
      assert.equal(disabled.preview('apple', 'patch', 'remove').allowed, false)
      assert.throws(() => disabled.history('unknown'), /Unknown/)
      assert.throws(() => disabled.remove('apple', 'patch', 1), ModuleDisabled)
      assert.throws(() => disabled.add('apple', 'release', 1), ModuleDisabled)
    }
    const absent = localSelfRoles(observer, 'lab', undefined, clock, state)
    assert.deepEqual(absent.history('apple'), [event])
    assert.throws(() => absent.current('apple'), /Configure/)
  })
  assert.deepEqual(snapshot(db), before)
})

test('history and minimal audit metadata commit together or roll back on ignored, aborted and nested writes', t => {
  const db = sandbox(t).fresh()
  const { service, time } = session(db)
  function failure(work: () => void) {
    const before = snapshot(db)
    for (const table of ['self_role_history', 'audit']) {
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
  failure(() => service.add('apple', 'patch', 0))
  service.add('apple', 'patch', 0)
  time.at++
  failure(() => service.remove('apple', 'patch', 1))
  service.remove('apple', 'patch', 1)
  const audit = db.prepare('SELECT * FROM audit ORDER BY seq').all()
  assert.deepEqual(audit.map(row => ({ ...row })), [
    { seq: 1, scope: 'lab', actor: 'apple', resource: 1, at: start, action: 'selfRole.add' },
    { seq: 2, scope: 'lab', actor: 'apple', resource: 2, at: start + 1, action: 'selfRole.remove' },
  ])
  checkDatabase(db)
})

test('SQL enforces immutable history, scoped membership, alternating actions and ordered revisions', t => {
  const db = sandbox(t).fresh()
  const { service } = session(db)
  service.add('apple', 'patch', 0)
  const before = snapshot(db)
  const insert = db.prepare('INSERT INTO self_role_history(scope,actor,revision,role,action,at) VALUES (?,?,?,?,?,?)')
  assert.throws(() => insert.run('second', 'apple', 1, 'patch', 'add', start), /FOREIGN KEY/)
  assert.throws(() => insert.run('lab', 'apple', 2, 'event', 'remove', start), /sequence/)
  assert.throws(() => insert.run('lab', 'apple', 2, 'patch', 'add', start), /sequence/)
  assert.throws(() => insert.run('lab', 'apple', 2, 'patch', 'remove', start - 1), /sequence/)
  assert.throws(() => insert.run('lab', 'apple', 3, 'patch', 'remove', start), /sequence/)
  assert.throws(() => insert.run('lab', 'apple', 2, '@bot', 'add', start), /CHECK/)
  assert.throws(() => db.exec("UPDATE self_role_history SET role='staff'"), /immutable/)
  assert.throws(() => db.exec('DELETE FROM self_role_history'), /immutable/)
  assert.throws(() => db.exec('INSERT OR REPLACE INTO self_role_history SELECT * FROM self_role_history'), /sequence|immutable/)
  assert.deepEqual(snapshot(db), before)
  service.remove('apple', 'patch', 1)
  service.add('apple', 'patch', 2)
  checkDatabase(db)
})

test('tightened limits and exclusive groups permit corrective removal after restart', t => {
  const { fresh, connect } = sandbox(t)
  const db = fresh()
  const { service } = session(db)
  service.add('apple', 'event', 0)
  service.add('apple', 'release', 1)
  db.close()
  const next = session(connect())
  const panel = next.policy.config.panels[0]
  panel.maxSelections = 1
  assert.equal(next.service.current('apple').revision, 2)
  assert.throws(() => next.service.add('apple', 'digest', 2), /limit/)
  panel.maxSelections = 2
  for (const role of panel.roles) role.exclusiveGroup = 'news'
  assert.throws(() => next.service.add('apple', 'digest', 2), /exclusive group/)
  next.service.remove('apple', 'event', 2)
  assert.equal(next.service.add('apple', 'digest', 3).revision, 4)
})

test('a later external grant survives restart once and permits independent changes just like the in-memory service', t => {
  const { fresh, connect } = sandbox(t)
  const db = fresh()
  const context = fixture()
  const memory = createSelfRoles(context, () => false, () => start, enabled)
  const persisted = session(db).service
  for (const service of [memory, persisted]) {
    service.add('apple', 'patch', 0)
    service.add('apple', 'release', 1)
  }
  const before = snapshot(db)
  db.close()
  context.permissions.members[0].roleIds.push('patch')
  const reopened = connect()
  const { service, active, clock, state, policy } = session(reopened)
  active.members[0].roleIds.push('patch')
  const disabled = localSelfRoles(reopened, 'lab', parseExtensions(), clock, state, policy)
  assert.deepEqual(service.current('apple'), memory.current('apple'))
  assert.deepEqual(disabled.current('apple').selectedRoleIds, ['patch', 'release'])
  assert.deepEqual(disabled.history('apple'), memory.history('apple'))
  assert.throws(() => disabled.remove('apple', 'release', 2), ModuleDisabled)
  assert.throws(() => service.remove('apple', 'patch', 2), /assigned outside/)
  assert.throws(() => service.add('apple', 'patch', 2), /already selected/)
  assert.throws(() => service.add('apple', 'digest', 2), /exclusive group.*staff/)
  assert.throws(() => service.add('apple', 'event', 2), /limit.*Remove/)
  assert.throws(() => service.remove('apple', 'release', 1), /latest/)
  assert.deepEqual(snapshot(reopened), before)
  assert.deepEqual(service.remove('apple', 'release', 2), memory.remove('apple', 'release', 2))
  assert.deepEqual(service.add('apple', 'event', 3), memory.add('apple', 'event', 3))
  assert.deepEqual(service.history('apple'), memory.history('apple'))
  assert.deepEqual(service.current('apple'), memory.current('apple'))
  assert.deepEqual(active.members[0].roleIds, ['verified', 'host', 'patch'])
  assert.equal(reopened.prepare('SELECT count(*) AS n FROM audit').get()!.n, 4)
  checkDatabase(reopened)
})

test('external membership is independent of historical add/remove cycles and never masks new access rules', t => {
  const { fresh, connect } = sandbox(t)
  const db = fresh()
  const original = session(db).service
  original.add('apple', 'patch', 0)
  original.remove('apple', 'patch', 1)
  original.add('apple', 'release', 2)
  original.remove('apple', 'release', 3)
  original.add('apple', 'release', 4)
  const history = original.history('apple')
  db.close()
  const { service, active } = session(connect())
  const member = active.members[0]
  member.roleIds.push('patch', 'release')
  assert.deepEqual(service.current('apple').selectedRoleIds, ['patch', 'release'])
  assert.throws(() => service.remove('apple', 'release', 5), /assigned outside/)
  assert.throws(() => service.remove('apple', 'patch', 5), /assigned outside/)
  assert.throws(() => service.add('apple', 'event', 5), /limit.*staff/)
  active.overwrites.push({ channelId: 'chat', roleId: 'release', allow: ['SendMessagesInThreads'], deny: [] })
  assert.throws(() => service.current('apple'), /Invalid notification role history/)
  assert.deepEqual(service.history('apple'), history)
  active.overwrites.pop()
  member.roleIds = ['verified', 'host']
  assert.deepEqual(service.current('apple').selectedRoleIds, ['release'])
  assert.equal(service.remove('apple', 'release', 5).revision, 6)
})
