import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ModuleDisabled, parseExtensions, SetupError } from '@reaperdxni/discord-core'
import type { SuggestionInput, Suggestions, SuggestionVote } from '@reaperdxni/discord-community'
import { localBugs } from '../src/database/bugs.ts'
import { localSuggestions } from '../src/database/suggestions.ts'
import {
  checkDatabase, openDatabase, schemaV1, schemaV2, schemaV3, schemaVersion, tables, transaction,
} from '../src/database/schema.ts'

const start = 1_800_000_002_312
const enabled = { ...parseExtensions(), suggestions: true, bugs: true }
const profiles = ['staff', 'helper', 'player', 'guest', 'visitor'].map(id => ({
  id, staff: id === 'staff' || id === 'helper',
}))
const idea: SuggestionInput = {
  title: 'Orchard markers', description: 'Mark apple trees on the map.', problem: 'Trees are hard to find.',
  improvement: 'Draw a fruit icon.', category: 'Exploration',
}
const revised = { ...idea, improvement: 'Draw an apple on the minimap.' }

function register(db: DatabaseSync, scope: string) {
  const insert = db.prepare('INSERT INTO members(scope,id,joined_at) VALUES (?,?,?)')
  for (const profile of profiles) insert.run(scope, profile.id, start)
}

function sandbox(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cc-suggestions-'))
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
    db.exec(schemaV1 + schemaV2 + schemaV3 + 'PRAGMA application_id=0x43434254; PRAGMA user_version=3;')
    register(db, 'lab')
    db.prepare('INSERT INTO applications(scope,id,body) VALUES (?,?,?)').run('lab', 1, '{"id":1}')
    const { state, clock } = session(db)
    const bugs = localBugs(db, 'lab', enabled, clock, state)
    bugs.submit('guest', {
      title: 'Missing map', description: 'Blank screen', version: '1.0', platform: 'PC',
      steps: 'Press M', expected: 'Map', actual: 'Blank', frequency: 'Always',
    })
    bugs.note('staff', 1, 1, 'Old note')
    return db
  }
  return { path, connect, fresh, legacy }
}

function snapshot(db: DatabaseSync, names = tables) {
  return names.map(table => db.prepare('SELECT * FROM ' + table).all())
}

function session(db: DatabaseSync, scope = 'lab') {
  const muted = new Set<string>()
  const roster = structuredClone(profiles)
  const clock = () => start + 1
  const state = (at: number) => {
    assert.equal(db.isTransaction, true)
    assert.equal(at, start + 1)
    return { profiles: roster, cases: { muted: (actor: string) => muted.has(actor) } }
  }
  const service = localSuggestions(db, scope, enabled, clock, state)
  return { service, muted, roster, clock, state }
}

function publish(service: Suggestions) {
  const id = service.submit('player', idea)
  service.transition('staff', id, 1, 'Published', 'Approved for review.')
  return id
}

test('explicit V3 upgrade preserves every historical row and repeat initialization preserves votes', t => {
  const { legacy, connect } = sandbox(t)
  const old = legacy()
  const previous = tables.filter(table => table !== 'suggestion_history')
  const history = snapshot(old, previous)
  old.close()
  assert.throws(() => connect(), /unsupported schema/)
  const db = connect(true)
  assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, schemaVersion)
  assert.deepEqual(snapshot(db, previous), history)
  const { service, clock, state } = session(db)
  assert.equal(localBugs(db, 'lab', enabled, clock, state).history('staff', 1).length, 2)
  assert.deepEqual(service.queue('staff'), [])
  const id = publish(service)
  assert.equal(id, 1)
  service.vote('guest', id, 1, 0, 'up')
  const before = snapshot(db)
  db.close()
  const again = connect(true)
  assert.deepEqual(snapshot(again), before)
  assert.equal(session(again).service.published('guest')[0].vote, 'up')
  checkDatabase(again)
})

test('a late V4 migration conflict rolls back the new table and leaves V3 data intact', t => {
  const { legacy, connect, path } = sandbox(t)
  const old = legacy()
  old.exec('CREATE INDEX suggestion_vote_revision ON members(scope, id)')
  const previous = tables.filter(table => table !== 'suggestion_history')
  const history = snapshot(old, previous)
  old.close()
  assert.throws(() => connect(true), /already exists/)
  const unchanged = new DatabaseSync(path, { readOnly: true })
  try {
    assert.equal(unchanged.prepare('PRAGMA user_version').get()!.user_version, 3)
    assert.equal(unchanged.prepare("SELECT 1 FROM sqlite_schema WHERE name='suggestion_history'").get(), undefined)
    assert.deepEqual(snapshot(unchanged, previous), history)
  } finally { unchanged.close() }
})

test('interleaved writers reject repeated submissions, stale reviews and repeated decisions across connections', t => {
  const { fresh, connect } = sandbox(t)
  const db = fresh()
  const a = session(db).service
  const b = session(connect()).service
  const id = a.submit('player', idea)
  assert.deepEqual(b.published('visitor'), [])
  assert.throws(() => b.submit('player', idea), /already/)
  const pending = b.queue('helper')[0].revision
  a.clarify('staff', id, 1, 'Which icon?')
  assert.throws(() => b.transition('helper', id, pending, 'Published', 'Approved.'), /latest/)
  const revision = b.track('player', id).revision
  a.note('staff', id, 2, 'Internal discussion.')
  assert.equal(b.revise('player', id, revision, revised), 3)
  assert.throws(() => a.revise('player', id, revision, idea), /latest/)
  assert.throws(() => a.submit('player', idea), /already/)
  assert.throws(() => a.transition('staff', id, 3, 'Declined', 'Missing details.'), /latest/)
  const review = a.manage('staff', id)[0].revision
  b.transition('helper', id, review, 'Published', 'Private decision.')
  const before = snapshot(db)
  assert.throws(() => a.transition('staff', id, review, 'Published', 'Approved.'), /latest/)
  assert.throws(() => a.transition('staff', id, review, 'Declined', 'Changed decision.'), /latest/)
  assert.deepEqual(snapshot(db), before)
  assert.equal(a.published('visitor')[0].label, 'SUG-0001')
  assert.equal(a.published('visitor')[0].input.improvement, revised.improvement)
  assert.equal(a.track('player', id).notifications.at(-1)?.message, 'Private decision.')
  assert.doesNotMatch(JSON.stringify(a.mine('player')), /Internal discussion/)
  assert.doesNotMatch(JSON.stringify(b.published('player')), /Internal|Private|Which icon|player|helper/)
  checkDatabase(db)
})

// Exercise independent Node processes against the same file, with identical
// starting revisions. An expected stale result has a distinct exit code.
async function compete(path: string, actor: string, choice: SuggestionVote) {
  const source = new URL('../src/database/', import.meta.url)
  const child = spawn(process.execPath, ['--input-type=module', '--eval', `
    import { openDatabase } from '${source}schema.ts'
    import { localSuggestions } from '${source}suggestions.ts'
    const db = openDatabase(process.argv[1])
    const state = () => ({ profiles: ${JSON.stringify(profiles)}, cases: { muted: () => false } })
    const suggestions = localSuggestions(db, 'lab', ${JSON.stringify(enabled)}, () => ${start + 1}, state)
    try {
      suggestions.vote(process.argv[2], 1, 1, 0, process.argv[3])
    } catch (error) {
      process.exitCode = error.message === 'Review the latest suggestion and your vote first.' ? 2 : 1
    } finally { db.close() }
  `, path, actor, choice], { stdio: 'ignore' })
  return new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
}

test('competing processes preserve independent votes and exactly one first vote for a single actor', async t => {
  const { fresh, connect, path } = sandbox(t)
  const db = fresh()
  publish(session(db).service)
  db.close()
  const outcomes = await Promise.all([
    compete(path, 'guest', 'up'), compete(path, 'guest', 'down'), compete(path, 'visitor', 'down'),
  ])
  assert.equal(outcomes[2], 0)
  assert.deepEqual(outcomes.slice(0, 2).sort(), [0, 2])
  const reopened = connect()
  const a = session(reopened).service
  const b = session(connect()).service
  const [guest] = a.published('guest')
  assert.equal(guest.vote, outcomes[0] === 0 ? 'up' : 'down')
  assert.equal(guest.voteRevision, 1)
  assert.equal(guest.upvotes + guest.downvotes, 2)
  assert.equal(b.published('visitor')[0].vote, 'down')
  const review = b.queue('staff')[0].revision
  const change = guest.vote === 'up' ? 'down' : 'up'
  b.vote('guest', 1, guest.revision, guest.voteRevision, change)
  assert.throws(() => a.vote('guest', 1, 1, 1, guest.vote!), /latest/)
  assert.throws(() => a.vote('guest', 1, 1, 2, change), /already/)
  a.vote('visitor', 1, 1, 1, 'up')
  b.respond('staff', 1, review, 'Public response.')
  assert.throws(() => a.vote('visitor', 1, 1, 2, 'down'), /latest/)
  const restored = session(connect()).service
  const [current] = restored.published('guest')
  assert.equal(current.vote, change)
  assert.equal(current.voteRevision, 2)
  assert.equal(current.upvotes, change === 'up' ? 2 : 1)
  assert.equal(current.upvotes + current.downvotes, 2)
  assert.deepEqual(restored.history('helper', 1).map(row => row.type), ['submit', 'transition', 'respond'])
  assert.doesNotMatch(JSON.stringify([current, restored.manage('helper'), restored.history('staff', 1)]), /guest|visitor/)
  assert.equal(reopened.prepare("SELECT count(*) AS n FROM audit WHERE action='suggestion.vote'").get()!.n, 4)
  checkDatabase(reopened)
})

test('same IDs in different scopes have isolated links, filtered results, private histories and votes', t => {
  const { fresh, connect } = sandbox(t)
  const db = fresh()
  register(db, 'orchard')
  const a = session(db).service
  const b = session(db, 'orchard').service
  const id = publish(a)
  assert.equal(publish(b), id)
  const second = a.submit('visitor', { ...idea, title: 'Private alternative' })
  a.link('staff', id, 2, second, 1)
  a.vote('guest', id, 1, 0, 'up')
  b.vote('guest', id, 1, 0, 'down')
  assert.throws(() => b.link('staff', id, 2, second, 1), /unavailable/)
  assert.deepEqual(a.published('guest')[0].related, [])
  assert.deepEqual(a.published('guest', { query: 'alternative' }), [])
  assert.deepEqual(a.relatedTargets('staff', id), [])
  assert.equal(a.duplicateTargets('helper', second)[0].id, id)
  a.transition('staff', second, 1, 'Published', 'Private approval.')
  a.respond('staff', id, 3, 'New icon test.')
  a.transition('staff', id, 4, 'Planned', 'Private plan.')
  const copy = a.submit('guest', revised)
  a.duplicate('staff', copy, 1, id, 'Already considered.', 5)
  const reopened = session(connect()).service
  const [filtered] = reopened.published('visitor', { category: 'EXPLORATION', query: 'test apple', status: 'Planned' })
  assert.equal(filtered.id, id)
  assert.deepEqual(filtered.related, [second])
  assert.equal(filtered.upvotes, 1)
  assert.equal(reopened.track('guest', copy).duplicateOf, id)
  assert.deepEqual(reopened.published('visitor', { query: 'Private plan' }), [])
  assert.equal(reopened.published('visitor').length, 2)
  assert.equal(b.published('guest')[0].downvotes, 1)
  assert.deepEqual(b.published('guest', { status: 'Planned' }), [])
  assert.deepEqual(b.mine('guest'), [])
  assert.equal(b.manage('staff').length, 1)
  checkDatabase(db)
})

test('each transaction uses the current roster, staff access and timeout checks', t => {
  const db = sandbox(t).fresh()
  const { service, muted, roster } = session(db)
  const id = publish(service)
  const pending = service.submit('guest', revised)
  service.vote('visitor', id, 1, 0, 'up')
  service.note('helper', pending, 1, 'Staff details.')
  const before = snapshot(db)
  roster.find(row => row.id === 'helper')!.staff = false
  muted.add('staff')
  muted.add('guest')
  muted.add('visitor')
  for (const actor of ['helper', 'staff', 'player', 'absent']) {
    assert.throws(() => service.queue(actor), SetupError)
    assert.throws(() => service.history(actor, pending), SetupError)
    assert.throws(() => service.manage(actor), SetupError)
    assert.throws(() => service.duplicateTargets(actor, id), SetupError)
    assert.throws(() => service.relatedTargets(actor, id), SetupError)
    assert.throws(() => service.transition(actor, pending, 2, 'Published', 'Approved.'), SetupError)
    assert.throws(() => service.respond(actor, id, 2, 'Thanks.'), SetupError)
    assert.throws(() => service.note(actor, pending, 2, 'Staff note.'), SetupError)
  }
  assert.throws(() => service.submit('guest', idea), /timeout/)
  assert.throws(() => service.revise('guest', pending, 1, idea), /timeout/)
  assert.throws(() => service.vote('visitor', id, 1, 1, 'down'), /timeout/)
  assert.equal(service.published('visitor')[0].vote, 'up')
  assert.equal(service.track('guest', pending).status, 'Pending Review')
  for (const target of [pending, 99]) {
    assert.throws(() => service.track('player', target), { message: 'Suggestion unavailable.' })
    assert.throws(() => service.vote('player', target, 1, 0, 'up'), { message: 'Suggestion unavailable.' })
    assert.throws(() => service.revise('player', target, 1, idea), { message: 'Suggestion unavailable.' })
  }
  roster.splice(roster.findIndex(row => row.id === 'guest'), 1)
  assert.throws(() => service.mine('guest'), /Unknown/)
  assert.deepEqual(snapshot(db), before)
  muted.clear()
  service.vote('visitor', id, 1, 1, 'down')
  assert.equal(service.published('player')[0].downvotes, 1)
  assert.equal(service.history('staff', pending).length, 2)
})

test('disabled and missing switches retain authorized reads and reject writes before acquiring a lock', t => {
  const { fresh, connect } = sandbox(t)
  const db = fresh()
  const { service } = session(db)
  const id = publish(service)
  service.vote('visitor', id, 1, 0, 'up')
  const pending = service.submit('guest', revised)
  const observer = connect()
  observer.exec('PRAGMA busy_timeout=0')
  const { clock, state, service: active } = session(observer)
  const before = snapshot(db)
  transaction(db, true, () => {
    assert.throws(() => active.vote('visitor', id, 1, 1, 'down'), /locked/)
    for (const extensions of [parseExtensions(), undefined]) {
      const disabled = localSuggestions(observer, 'lab', extensions, clock, state)
      assert.deepEqual(disabled.mine('guest'), service.mine('guest'))
      assert.deepEqual(disabled.published('visitor'), service.published('visitor'))
      assert.deepEqual(disabled.history('staff', id), service.history('staff', id))
      assert.throws(() => disabled.track('visitor', pending), /unavailable/)
      assert.throws(() => disabled.queue('guest'), /staff/)
      assert.throws(() => disabled.submit('visitor', idea), ModuleDisabled)
      assert.throws(() => disabled.revise('guest', pending, 1, idea), ModuleDisabled)
      assert.throws(() => disabled.clarify('staff', pending, 1, 'Details?'), ModuleDisabled)
      assert.throws(() => disabled.transition('staff', pending, 1, 'Published', 'Approved.'), ModuleDisabled)
      assert.throws(() => disabled.link('staff', pending, 1, id, 1), ModuleDisabled)
      assert.throws(() => disabled.duplicate('staff', pending, 1, id, 'Same.', 1), ModuleDisabled)
      assert.throws(() => disabled.note('staff', pending, 1, 'Note.'), ModuleDisabled)
      assert.throws(() => disabled.respond('staff', id, 2, 'Thanks.'), ModuleDisabled)
      assert.throws(() => disabled.vote('visitor', id, 1, 1, 'down'), ModuleDisabled)
    }
  })
  assert.deepEqual(snapshot(db), before)
})

test('failed or ignored inserts roll back every action and leave only metadata on retry', t => {
  const db = sandbox(t).fresh()
  const { service } = session(db)
  for (const table of ['suggestion_history', 'audit']) {
    const before = snapshot(db)
    db.exec('CREATE TEMP TRIGGER skip BEFORE INSERT ON ' + table + ' BEGIN SELECT RAISE(IGNORE); END')
    assert.throws(() => service.submit('player', idea), SetupError)
    db.exec('DROP TRIGGER skip')
    assert.deepEqual(snapshot(db), before)
  }
  function retry<T>(action: () => T) {
    const before = snapshot(db)
    db.exec("CREATE TEMP TRIGGER fail BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'audit failure'); END")
    assert.throws(action, /audit failure/)
    db.exec('DROP TRIGGER fail')
    assert.deepEqual(snapshot(db), before)
    return action()
  }
  const id = retry(() => service.submit('player', idea))
  retry(() => service.clarify('helper', id, 1, 'Which trees?'))
  retry(() => service.revise('player', id, 2, revised))
  retry(() => service.note('staff', id, 3, 'Secret text.'))
  retry(() => service.transition('staff', id, 4, 'Published', 'Private approval.'))
  retry(() => service.vote('visitor', id, 1, 0, 'up'))
  retry(() => service.vote('visitor', id, 1, 1, 'down'))
  retry(() => service.respond('staff', id, 5, 'Public response.'))
  const copy = retry(() => service.submit('guest', idea))
  retry(() => service.link('staff', copy, 1, id, 6))
  retry(() => service.duplicate('staff', copy, 2, id, 'Same suggestion.', 6))
  const audit = db.prepare('SELECT * FROM audit ORDER BY seq').all()
  assert.deepEqual(audit.map(row => row.action), [
    'submit', 'clarify', 'revise', 'note', 'transition', 'vote', 'vote', 'respond', 'submit', 'link', 'duplicate',
  ].map(action => 'suggestion.' + action))
  assert.deepEqual(audit.map(row => row.resource), [1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2])
  assert.ok(audit.every(row => row.scope === 'lab' && row.at === start + 1))
  assert.doesNotMatch(JSON.stringify(audit), /orchard|trees|apple|secret|private|published|"up"|down|response|same/i)
  assert.equal(db.prepare('SELECT count(*) AS n FROM suggestion_history').get()!.n, audit.length)
  assert.equal(service.published('visitor')[0].vote, 'down')
  checkDatabase(db)
})

test('SQL enforces immutable events, scoped authors and links, unique suggestion and voter revisions', t => {
  const db = sandbox(t).fresh()
  register(db, 'other')
  const { service } = session(db)
  const id = publish(service)
  service.vote('visitor', id, 1, 0, 'up')
  session(db, 'other').service.submit('guest', idea)
  session(db, 'other').service.submit('visitor', revised)
  const insert = db.prepare('INSERT INTO suggestion_history(scope,position,event) VALUES (?,?,?)')
  const vote = { id, revision: 4, actor: 'visitor', type: 'vote', at: start + 1, choice: 'down', publicRevision: 1, voteRevision: 1 }
  const link = { id, revision: 4, actor: 'staff', type: 'link', at: start + 1, target: 2 }
  const before = snapshot(db)
  assert.throws(() => db.exec("UPDATE suggestion_history SET event='{}'"), /immutable/)
  assert.throws(() => db.exec('DELETE FROM suggestion_history'), /immutable/)
  assert.throws(() => db.prepare('INSERT OR REPLACE INTO suggestion_history(scope,position,event) VALUES (?,?,?)')
    .run('lab', 3, JSON.stringify({ ...vote, revision: 3 })), /immutable/)
  assert.throws(() => insert.run('lab', 4, JSON.stringify(vote)), /UNIQUE/)
  assert.throws(() => insert.run('lab', 4, JSON.stringify({ ...vote, actor: 'guest', revision: 3 })), /UNIQUE/)
  assert.throws(() => insert.run('lab', 4, JSON.stringify({ ...vote, actor: 'missing' })), /FOREIGN KEY/)
  assert.throws(() => insert.run('lab', 4, JSON.stringify({ ...vote, voteRevision: 2, choice: 'invalid' })), /CHECK/)
  assert.throws(() => insert.run('lab', 4, JSON.stringify(link)), /FOREIGN KEY/)
  assert.throws(() => insert.run('lab', 4, JSON.stringify({ ...link, type: 'duplicate' })), /FOREIGN KEY/)
  assert.throws(() => insert.run('lab', 4, JSON.stringify({ ...link, target: id })), /CHECK/)
  assert.deepEqual(snapshot(db), before)
  checkDatabase(db)
})

test('malformed events, duplicate JSON keys, gaps and forged vote versions fail closed in their own scope', t => {
  const db = sandbox(t).fresh()
  const malformed = new Map([
    ['gap', 'Inconsistent suggestion history.'],
    ['extra', 'Invalid suggestion history.'],
    ['duplicate', 'Invalid suggestion history.'],
    ['stale', 'Invalid suggestion history.'],
  ])
  const event = { id: 1, revision: 3, actor: 'guest', type: 'vote', at: start + 1, choice: 'up', publicRevision: 1, voteRevision: 1 }
  const insert = db.prepare('INSERT INTO suggestion_history(scope,position,event) VALUES (?,?,?)')
  for (const scope of malformed.keys()) {
    register(db, scope)
    publish(session(db, scope).service)
  }
  insert.run('gap', 4, JSON.stringify(event))
  insert.run('extra', 3, JSON.stringify({ ...event, private: 'Confidential' }))
  insert.run('duplicate', 3, JSON.stringify(event).replace('"guest"', '"guest","actor":"visitor"'))
  insert.run('stale', 3, JSON.stringify({ ...event, voteRevision: 2 }))
  const before = snapshot(db)
  for (const [scope, message] of malformed) {
    const { service } = session(db, scope)
    assert.throws(() => service.published('guest'), { message })
    assert.throws(() => service.vote('visitor', 1, 1, 0, 'down'), { message })
    assert.throws(() => service.submit('visitor', idea), { message })
  }
  assert.deepEqual(snapshot(db), before)
  assert.equal(publish(session(db).service), 1)
})
