import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { ModuleDisabled, parseExtensions, SetupError, type SelfRoleContext } from '@reaperdxni/discord-core'
import type { UpdateInput } from '@reaperdxni/discord-community'
import { managed } from './practice-actions.ts'
import { createPractice } from '../src/practice.ts'
import { localCommunity } from '../src/database/community.ts'
import { localUpdates } from '../src/database/updates.ts'
import {
  checkDatabase, openDatabase, requiredTables, schemaV1, schemaV2, schemaV3, schemaV4, schemaV5, schemaV6,
  schemaVersion, tables, transaction,
} from '../src/database/schema.ts'

const start = 1_800_000_000_000
const deadline = start + 60_000
const enabled = { ...parseExtensions(), updates: true }
const profiles = [{ id: 'editor', staff: true }, { id: 'player', staff: false }, { id: 'host', staff: true }]
const draft: UpdateInput = {
  kind: 'Patch notes', title: 'Harvest preview', version: '0.2', body: 'Fruit trees', channelId: 'news',
  sections: [{ heading: 'Changed', body: 'Faster planting' }], roleId: 'alerts',
}

function fixture(): SelfRoleContext {
  const roles = ['team', 'verified', 'alerts']
  return {
    layout: {
      version: 1, server: { name: 'Orchard', description: '' },
      roles: roles.map(id => ({ id, name: id })),
      categories: [{ id: 'public', name: 'Public', access: 'standard', roles: [],
        channels: [{ id: 'news', name: 'news', type: 'announcement' }, { id: 'chat', name: 'chat', type: 'text' }] }],
    },
    permissions: {
      version: 1, everyone: ['ViewChannel', 'ReadMessageHistory', 'SendMessages'],
      roles: [{ id: '@bot', permissions: ['ManageRoles', 'EmbedLinks'] }, ...roles.map(id => ({ id, permissions: [] }))],
      members: profiles.map(({ id, staff }) => ({ id, roleIds: staff ? ['team'] : ['verified'] })).reverse(),
      overwrites: [],
    },
    administration: { staffRoleIds: ['team'] }, verificationRoleId: 'verified',
    config: { version: 1, panels: [{ id: 'updates', title: 'Updates', maxSelections: 1,
      roles: [{ roleId: 'alerts', description: 'Release notes' }] }] },
  }
}

function register(db: DatabaseSync, scope: string) {
  const insert = db.prepare('INSERT INTO members(scope,id,joined_at) VALUES (?,?,?)')
  for (const { id } of profiles) insert.run(scope, id, start - 1)
}

function sandbox(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cc-updates-'))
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
    db.exec(schemaV1 + schemaV2 + schemaV3 + schemaV4 + schemaV5 + schemaV6
      + 'PRAGMA application_id=0x43434254; PRAGMA user_version=6;')
    register(db, 'lab')
    db.prepare('INSERT INTO applications(scope,id,body) VALUES (?,?,?)').run('lab', 1, '{"id":1}')
    db.prepare('INSERT INTO self_role_history(scope,actor,role,action,revision,at) VALUES (?,?,?,?,?,?)')
      .run('lab', 'player', 'alerts', 'add', 1, start)
    db.prepare('INSERT INTO audit(scope,at,actor,action,resource) VALUES (?,?,?,?,?)')
      .run('lab', start, 'player', 'selfRole.add', 1)
    return db
  }
  return { path, connect, fresh, previous }
}

function session(db: DatabaseSync, scope = 'lab', at = start) {
  const { permissions: active, ...policy } = fixture()
  const roster = structuredClone(profiles)
  const muted = new Set<string>()
  const extensions = { ...enabled }
  const time = { at }
  const clock = () => time.at
  function state(instant: number) {
    assert.equal(db.isTransaction, true)
    assert.equal(instant, time.at)
    return { profiles: roster, active, cases: { muted: (actor: string) => muted.has(actor) } }
  }
  const service = localUpdates(db, scope, extensions, clock, state, policy)
  return { service, clock, state, policy, active, roster, muted, extensions, time }
}

function scheduled(db: DatabaseSync, scope = 'lab') {
  const context = session(db, scope)
  const { service } = context
  const id = service.create('host', draft)
  service.review('editor', id, 1)
  service.schedule('host', id, 2, deadline)
  return { ...context, id }
}

function snapshot(db: DatabaseSync, names = requiredTables) {
  return names.map(table => db.prepare('SELECT * FROM ' + table).all())
}

const previousTables = [...tables, 'giveaway_history', 'self_role_history']

test('explicit V6 upgrade preserves legacy records, template and draft IDs and repeat initialization', t => {
  const { previous, connect } = sandbox(t)
  const old = previous()
  const before = snapshot(old, previousTables)
  old.close()
  assert.throws(() => connect(), /unsupported/)
  const db = connect(true)
  assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, schemaVersion)
  assert.deepEqual(snapshot(db, previousTables), before)
  const { service } = session(db)
  assert.equal(service.saveTemplate('host', 'Seasonal release', draft), 1)
  assert.equal(service.create('editor', service.templates('host')[0].input), 1)
  service.review('host', 1, 1)
  service.edit('editor', 1, 2, { ...draft, version: '0.3', channelId: 'chat' })
  assert.throws(() => service.publish('editor', 1, 3), /Review/)
  service.review('host', 1, 3)
  service.cancel('editor', 1, 4)
  const history = service.history('host', 1)
  const after = snapshot(db)
  db.close()
  const next = connect(true)
  const restored = session(next).service
  assert.deepEqual(snapshot(next), after)
  assert.deepEqual(restored.templates('editor')[0].input, draft)
  assert.equal(restored.manage('host')[0].input.version, '0.3')
  assert.equal(restored.manage('host')[0].status, 'Cancelled')
  assert.deepEqual(restored.history('editor', 1), history)
  assert.throws(() => restored.publish('host', 1, 5), /final/)
  checkDatabase(next)
})

test('late V7 migration failure rolls back the new table and leaves the V6 database intact', t => {
  const { previous, connect, path } = sandbox(t)
  const old = previous()
  old.exec('CREATE TRIGGER update_history_no_delete BEFORE DELETE ON members BEGIN SELECT 1; END')
  const before = snapshot(old, previousTables)
  old.close()
  assert.throws(() => connect(true), /already exists/)
  const unchanged = new DatabaseSync(path, { readOnly: true })
  try {
    assert.equal(unchanged.prepare('PRAGMA user_version').get()!.user_version, 6)
    assert.equal(unchanged.prepare("SELECT 1 FROM sqlite_schema WHERE name='update_history'").get(), undefined)
    assert.deepEqual(snapshot(unchanged, previousTables), before)
  } finally { unchanged.close() }
})

test('restart before, at and after a deadline leaves the schedule pending until one explicit publication', t => {
  const { fresh, connect } = sandbox(t)
  const db = fresh()
  const { service, id } = scheduled(db)
  const preview = service.preview('editor', id)
  const before = snapshot(db)
  db.close()
  for (const at of [deadline - 1, deadline, deadline + 1]) {
    const next = connect()
    const { service } = session(next, 'lab', at)
    const [row] = service.manage('editor')
    assert.equal(row.status, 'Scheduled')
    assert.equal(row.reviewedBy, 'editor')
    assert.equal(row.scheduledAt, deadline)
    assert.equal(row.due, at >= deadline)
    assert.deepEqual(service.preview('host', id), preview)
    if (!row.due) assert.throws(() => service.publish('host', id, 3), /not due/)
    assert.deepEqual(snapshot(next), before)
    if (at > deadline) service.publish('host', id, 3)
    next.close()
  }
  const published = connect()
  const resumed = session(published, 'lab', deadline + 2).service
  assert.equal(resumed.manage('host')[0].publishedAt, deadline + 1)
  assert.throws(() => resumed.publish('editor', id, 3), /latest/)
  assert.throws(() => resumed.publish('editor', id, 4), /final/)
  assert.throws(() => resumed.create('host', draft), /already exists/)
  assert.equal(resumed.history('host', id).filter(event => event.type === 'publish').length, 1)
  checkDatabase(published)
})

test('competing connections reload revisions, invalidated reviews and cancellation under the write lock', t => {
  const { fresh, connect } = sandbox(t)
  const db = fresh()
  const a = scheduled(db)
  const b = session(connect())
  const revision = b.service.manage('editor')[0].revision
  a.service.edit('host', 1, revision, { ...draft, version: '0.3' })
  const before = snapshot(db)
  for (const action of ['cancel', 'review', 'publish'] as const) {
    assert.throws(() => b.service[action]('editor', 1, revision), /latest/)
  }
  assert.throws(() => b.service.edit('editor', 1, revision, draft), /latest/)
  assert.throws(() => b.service.schedule('editor', 1, revision, deadline), /latest/)
  assert.deepEqual(snapshot(db), before)
  assert.equal(b.service.manage('editor')[0].status, 'Draft')
  b.service.review('editor', 1, 4)
  a.service.schedule('host', 1, 5, deadline)
  b.time.at = a.time.at = deadline
  b.service.cancel('editor', 1, 6)
  assert.throws(() => a.service.publish('host', 1, 6), /latest/)
  assert.throws(() => a.service.publish('host', 1, 7), /final/)
  checkDatabase(db)
})

function compete(path: string, actor: string) {
  const source = new URL('../src/database/', import.meta.url)
  const child = spawn(process.execPath, ['--input-type=module', '--eval', `
    import { openDatabase } from '${source}schema.ts'
    import { localUpdates } from '${source}updates.ts'
    const db = openDatabase(process.argv[1])
    const { permissions: active, ...policy } = ${JSON.stringify(fixture())}
    const state = () => ({ active, profiles: ${JSON.stringify(profiles)}, cases: { muted: () => false } })
    const service = localUpdates(db, 'lab', ${JSON.stringify(enabled)}, () => ${deadline}, state, policy)
    try { service.publish(process.argv[2], 1, 3) }
    catch (error) { process.exitCode = /latest/.test(error.message) ? 2 : 1 }
    finally { db.close() }
  `, path, actor], { stdio: 'ignore' })
  return new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
}

test('two processes publishing the same due revision commit one decision and one audit entry', async t => {
  const { fresh, connect, path } = sandbox(t)
  const db = fresh()
  scheduled(db)
  db.close()
  const outcomes = await Promise.all([compete(path, 'host'), compete(path, 'editor')])
  assert.deepEqual(outcomes.sort(), [0, 2])
  const reopened = connect()
  const { service } = session(reopened, 'lab', deadline)
  assert.equal(service.manage('editor')[0].publishedAt, deadline)
  assert.equal(service.audit('editor').filter(e => e.type === 'publish').length, 1)
  assert.equal(reopened.prepare("SELECT count(*) AS n FROM audit WHERE action='update.publish'").get()!.n, 1)
  checkDatabase(reopened)
})

test('current staff identity, timeouts, clock, channel and role eligibility override prior review', t => {
  const db = sandbox(t).fresh()
  const { active, policy, roster, service, muted, time, extensions, clock, state } = scheduled(db)
  const before = snapshot(db)
  const publish = () => service.publish('editor', 1, 3)
  for (const at of [start - 1, -1, NaN, Infinity, start + 0.5]) {
    time.at = at
    assert.throws(publish, /clock/)
  }
  time.at = deadline
  assert.ok(service.preview('editor', 1).delivery.canPost)
  muted.add('editor')
  assert.throws(publish, /timeout/)
  muted.clear()
  roster[0].staff = false
  assert.throws(publish, /staff/)
  roster[0].staff = true
  const member = active.members.find(row => row.id === 'editor')!
  member.roleIds = []
  assert.throws(publish, /staff/)
  member.roleIds = ['team']
  active.overwrites.push({ channelId: 'news', memberId: 'bot', allow: [], deny: ['EmbedLinks'] })
  assert.throws(publish, /EmbedLinks/)
  active.overwrites.pop()
  active.roles.find(role => role.id === 'alerts')!.managed = true
  assert.throws(publish, /NotificationRole/)
  active.roles.find(role => role.id === 'alerts')!.managed = false
  policy.layout.categories[0].channels[0].nsfw = true
  assert.throws(publish, /unrestricted/)
  policy.layout.categories[0].channels[0].nsfw = false
  const changed = localUpdates(db, 'lab', extensions, clock, at => {
    extensions.updates = false
    return state(at)
  }, policy)
  assert.throws(() => changed.publish('editor', 1, 3), ModuleDisabled)
  extensions.updates = true
  assert.deepEqual(snapshot(db), before)
  publish()
  assert.equal(service.manage('editor')[0].status, 'Published')
})

test('disabled history stays staff-only and blocked actions never acquire a competing write lock', t => {
  const { fresh, connect } = sandbox(t)
  const db = fresh()
  const { service } = scheduled(db)
  service.saveTemplate('host', 'Release', draft)
  const observer = connect()
  observer.exec('PRAGMA busy_timeout=0')
  const other = session(observer, 'lab', deadline)
  const before = snapshot(db)
  transaction(db, true, () => {
    assert.throws(() => other.service.publish('editor', 1, 3), /locked/)
    for (const settings of [undefined, parseExtensions()]) {
      const off = localUpdates(observer, 'lab', settings, other.clock, other.state, other.policy)
      assert.deepEqual(off.history('editor', 1), service.history('host', 1))
      assert.deepEqual(off.templates('editor'), service.templates('host'))
      assert.deepEqual(off.audit('editor'), service.audit('host'))
      assert.equal(off.manage('editor')[0].due, true)
      assert.deepEqual(off.preview('editor', 1), service.preview('host', 1))
      assert.throws(() => off.create('editor', draft), ModuleDisabled)
      assert.throws(() => off.saveTemplate('editor', 'Copy', draft), ModuleDisabled)
      assert.throws(() => off.edit('editor', 1, 3, draft), ModuleDisabled)
      assert.throws(() => off.schedule('editor', 1, 3, deadline + 1), ModuleDisabled)
      for (const method of ['review', 'publish', 'cancel'] as const) {
        assert.throws(() => off[method]('editor', 1, 3), ModuleDisabled)
      }
      for (const actor of ['player', 'unknown', 'bot']) {
        assert.throws(() => off.history(actor, 1), /staff/)
        assert.throws(() => off.templates(actor), /staff/)
        assert.throws(() => off.audit(actor), /staff/)
        assert.throws(() => off.preview(actor, 1), /staff/)
        assert.throws(() => off.manage(actor), /staff/)
      }
    }
  })
  assert.deepEqual(snapshot(db), before)
})

test('matching IDs in different scopes have independent drafts, templates and audit trails', t => {
  const db = sandbox(t).fresh()
  register(db, 'second')
  const first = scheduled(db)
  const second = scheduled(db, 'second')
  assert.throws(() => session(db, 'invalid scope'), /scope/)
  assert.throws(() => session(db, 'absent').service.manage('host'), /staff/)
  first.service.saveTemplate('host', 'Release', draft)
  assert.deepEqual(second.service.templates('editor'), [])
  first.time.at = deadline
  first.service.publish('host', 1, 3)
  assert.equal(second.service.manage('editor')[0].status, 'Scheduled')
  second.service.cancel('editor', 1, 3)
  assert.equal(first.service.manage('host')[0].status, 'Published')
  assert.deepEqual(second.service.audit('host').map(event => event.type), ['create', 'review', 'schedule', 'cancel'])
  checkDatabase(db)
})

test('ignored writes, failed audit inserts and outer rollback preserve the previous review and schedule', t => {
  const db = sandbox(t).fresh()
  const { service, time } = scheduled(db)
  time.at = deadline
  const publish = () => service.publish('host', 1, 3)
  const before = snapshot(db)
  for (const table of ['update_history', 'audit']) {
    db.exec('CREATE TEMP TRIGGER skip BEFORE INSERT ON ' + table + ' BEGIN SELECT RAISE(IGNORE); END')
    assert.throws(publish, SetupError)
    db.exec('DROP TRIGGER skip')
    assert.deepEqual(snapshot(db), before)
  }
  db.exec("CREATE TEMP TRIGGER fail BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'audit failure'); END")
  assert.throws(publish, /audit failure/)
  db.exec('DROP TRIGGER fail')
  assert.deepEqual(snapshot(db), before)
  assert.throws(() => transaction(db, true, () => {
    publish()
    throw new SetupError('Rollback requested.')
  }), /Rollback requested/)
  assert.deepEqual(snapshot(db), before)
  publish()
  const audit = db.prepare('SELECT * FROM audit ORDER BY seq').all()
  assert.deepEqual(audit.map(row => ({ ...row })), service.audit('host').map((event, index) => ({
    seq: index + 1, scope: 'lab', at: event.at, actor: event.actor, action: 'update.' + event.type, resource: event.id,
  })))
  assert.doesNotMatch(JSON.stringify(audit), /Harvest|Fruit|planting|alerts|news/)
  checkDatabase(db)
})

test('SQLite enforces immutable history, scoped references and a single terminal decision', t => {
  const db = sandbox(t).fresh()
  const { service, time } = scheduled(db)
  time.at = deadline
  service.publish('editor', 1, 3)
  register(db, 'other')
  const before = snapshot(db)
  const insert = db.prepare('INSERT INTO update_history(scope,position,event) VALUES (?,?,?)')
  const event = { type: 'publish', actor: 'host', id: 1, revision: 5, at: deadline }
  const attempt = (patch: object) => insert.run('lab', 5, JSON.stringify({ ...event, ...patch }))
  assert.throws(() => db.exec("UPDATE update_history SET event='{}'"), /immutable/)
  assert.throws(() => db.exec('DELETE FROM update_history'), /immutable/)
  assert.throws(() => db.exec('INSERT OR REPLACE INTO update_history(scope,position,event) SELECT scope,position,event FROM update_history'), /immutable/)
  assert.throws(() => insert.run('other', 1, JSON.stringify(event)), /FOREIGN KEY/)
  assert.throws(() => attempt({ type: 'review', actor: 'missing' }), /FOREIGN KEY/)
  assert.throws(() => attempt({ type: 'review', revision: 2 }), /UNIQUE/)
  assert.throws(() => attempt({ type: 'schedule', scheduledAt: deadline }), /CHECK/)
  assert.throws(() => attempt({}), /UNIQUE/)
  assert.throws(() => attempt({ type: 'cancel' }), /UNIQUE/)
  assert.deepEqual(snapshot(db), before)
  checkDatabase(db)
})

test('corrupt streams, duplicate keys and mismatched audit records fail closed in their own scope', t => {
  const db = sandbox(t).fresh()
  const event = { id: 1, actor: 'editor', type: 'publish', revision: 4, at: deadline }
  const raw = JSON.stringify(event)
  const insert = db.prepare('INSERT INTO update_history(scope,position,event) VALUES (?,?,?)')
  const corrupt = {
    gap: raw,
    duplicate: raw.replace('"editor"', '"editor","actor":"host"'),
    extra: JSON.stringify({ ...event, private: 'Confidential' }),
    stale: JSON.stringify({ ...event, revision: 5 }),
    early: JSON.stringify({ ...event, at: deadline - 1 }),
    missingAudit: raw,
    missingPublication: null,
    differentAction: raw,
  }
  for (const [scope, value] of Object.entries(corrupt)) {
    register(db, scope)
    const { service, time } = scheduled(db, scope)
    time.at = deadline
    if (value) insert.run(scope, scope === 'gap' ? 5 : 4, value)
    if (scope !== 'missingAudit') {
      db.prepare('INSERT INTO audit(scope,at,actor,action,resource) VALUES (?,?,?,?,?)')
        .run(scope, deadline, 'editor', scope === 'differentAction' ? 'update.cancel' : 'update.publish', 1)
    }
    const before = snapshot(db)
    const error = /^(Invalid|Inconsistent) update (history|audit)\.$/
    assert.throws(() => service.manage('editor'), { message: error })
    assert.throws(() => service.publish('host', 1, 3), { message: error })
    assert.throws(() => service.history('editor', 1), { message: error })
    assert.deepEqual(snapshot(db), before)
  }
  const unaffected = scheduled(db)
  unaffected.time.at = deadline
  unaffected.service.publish('host', 1, 3)
  assert.equal(unaffected.service.manage('host')[0].status, 'Published')
})

test('community entry points isolate SQLite from exercises and reauthorize disabled replay', t => {
  const { layout, permissions, administration, config, verificationRoleId } = fixture()
  const bot = { ...managed(), administration, extensions: enabled, notificationRoles: { config, verificationRoleId } }
  const settings = { version: 1 as const, welcome: { channelId: 'news', template: 'Welcome!' },
    verification: { roleId: verificationRoleId, rulesChannelId: 'news' } }
  const setup = { config: layout, fixture: permissions, bot, settings, threads: [] }
  const { connect } = sandbox(t)
  const db = connect(true)
  const stored = localCommunity(db, 'lab', setup, () => start).updates
  const id = stored.create('host', draft)
  stored.review('editor', id, 1)
  stored.schedule('host', id, 2, deadline)
  db.close()
  const reopened = localCommunity(connect(), 'lab', setup, () => deadline).updates
  reopened.publish('host', id, 3)
  assert.equal(reopened.manage('editor')[0].status, 'Published')
  const browser = createPractice(layout, permissions, undefined, bot)
  assert.equal(browser.updates!.manage('host').length, 0)
  browser.updates!.create('host', draft)
  const source = browser.progress.serialize()
  const disabled = { ...bot, extensions: parseExtensions() }
  const replay = createPractice(layout, permissions, source, disabled).updates!
  assert.equal(replay.manage('host')[0].status, 'Draft')
  assert.throws(() => replay.preview('host', draft), ModuleDisabled)
  assert.throws(() => replay.review('host', 1, 1), ModuleDisabled)
  const forged = JSON.parse(source)
  forged.actions[0][1] = 'player'
  assert.throws(() => createPractice(layout, permissions, JSON.stringify(forged), disabled), /Invalid offline/)
})
