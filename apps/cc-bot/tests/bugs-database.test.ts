import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ModuleDisabled, parseExtensions, SetupError } from '@reaperdxni/discord-core'
import type { BugInput, KnowledgeInput } from '@reaperdxni/discord-community'
import { localBugs } from '../src/database/bugs.ts'
import { localKnowledge } from '../src/database/knowledge.ts'
import { checkDatabase, openDatabase, schemaVersion, schemaV1, schemaV2, tables, transaction } from '../src/database/schema.ts'

const start = 1_800_000_002_312
const enabled = { ...parseExtensions(), bugs: true, knowledgeBase: true }
const profiles = ['helper', 'staff', 'guest', 'other'].map(id => ({ id, staff: id === 'staff' || id === 'helper' }))
const report: BugInput = {
  title: 'Blank map', description: 'Map blank at dawn', version: '1.2', platform: 'PC',
  steps: 'Press M', expected: 'Map', actual: 'Blank', frequency: 'Always', evidence: ['Private clip'],
}
const urgent: BugInput = {
  title: '', description: '', version: '', platform: '', steps: '',
  expected: '', actual: 'Save corrupted', frequency: 'Unknown',
}
const article: KnowledgeInput = {
  title: 'Blank map', body: 'Open the journal.', category: 'Exploration',
  kind: 'Known bug', affectedVersions: ['1.2'], tags: [],
}

function register(db: DatabaseSync, scope: string) {
  const insert = db.prepare('INSERT INTO members(scope,id,joined_at) VALUES (?,?,?)')
  for (const profile of profiles) insert.run(scope, profile.id, start)
}

function sandbox(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cc-bugs-'))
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
  return tables.map(table => db.prepare('SELECT * FROM ' + table).all())
}

function session(db: DatabaseSync, scope = 'lab') {
  const muted = new Set<string>()
  const roster = structuredClone(profiles)
  const clock = () => start + 1
  const state = () => {
    assert.equal(db.isTransaction, true)
    return { profiles: roster, cases: { muted: (actor: string) => muted.has(actor) } }
  }
  return {
    bugs: localBugs(db, scope, enabled, clock, state),
    kb: localKnowledge(db, scope, enabled, clock, state),
    muted, roster, state, clock,
  }
}

test('explicit V2 upgrade preserves historical records, publications and audit and is safe to repeat', t => {
  const { path, connect } = sandbox(t)
  const old = new DatabaseSync(path)
  try {
    old.exec(schemaV1 + schemaV2 + 'PRAGMA application_id=0x43434254; PRAGMA user_version=2;')
    register(old, 'lab')
    old.prepare('INSERT INTO applications(scope,id,body) VALUES (?,?,?)').run('lab', 1, '{"id":1}')
    const { kb } = session(old)
    kb.create('helper', article)
    kb.publish('staff', 1, 1)
  } finally { old.close() }
  assert.throws(() => connect(), /unsupported schema/)
  const db = connect(true)
  assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, schemaVersion)
  assert.equal(db.prepare('SELECT body FROM applications').get()!.body, '{"id":1}')
  assert.equal(db.prepare('SELECT count(*) AS n FROM audit').get()!.n, 2)
  const { bugs } = session(db)
  assert.deepEqual(bugs.queue('staff'), [])
  assert.equal(bugs.submit('guest', report), 1)
  assert.equal(bugs.track('guest', 1).assessment.knownIssues[0].id, 1)
  const before = snapshot(db)
  db.close()
  const reopened = connect(true)
  assert.deepEqual(snapshot(reopened), before)
  checkDatabase(reopened)
})

test('cross-process recovery preserves revision history, private actions, triage, notifications and links', t => {
  const { path, connect } = sandbox(t)
  const original = connect(true)
  register(original, 'lab')
  const kb = session(original).kb
  kb.create('staff', article)
  kb.publish('helper', 1, 1)
  original.close()
  const source = new URL('../src/database/', import.meta.url)
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { openDatabase } from '${source}schema.ts'
    import { localBugs } from '${source}bugs.ts'
    const db = openDatabase(process.argv[1])
    const state = () => ({ profiles: ${JSON.stringify(profiles)}, cases: { muted: () => false } })
    const bugs = localBugs(db, 'lab', ${JSON.stringify(enabled)}, () => ${start + 1}, state)
    const id = bugs.submit('guest', ${JSON.stringify(urgent)})
    bugs.transition('staff', id, 1, 'Needs Information', 'Which key?')
    bugs.assign('staff', id, 2, 'helper')
    bugs.note('helper', id, 3, 'Internal investigation')
    bugs.prioritize('helper', id, 4, 'High')
    bugs.revise('guest', id, 2, ${JSON.stringify(report)})
    bugs.transition('helper', id, 6, 'Confirmed', 'Reproduced.')
    bugs.linkArticle('helper', id, 7, 1, 1)
    const copy = bugs.submit('other', ${JSON.stringify(report)})
    bugs.duplicate('staff', copy, 1, id, 'Already under review.', 8)
    bugs.confirm('other', copy, 2)
    db.close()
  `, path], { encoding: 'utf8' })
  assert.equal(child.status, 0)
  const db = connect()
  const { bugs } = session(db)
  const [detail] = bugs.manage('helper', 1)
  assert.equal(detail.label, 'BUG-0001')
  assert.equal(detail.revision, 8)
  assert.equal(detail.assignee, 'helper')
  assert.equal(detail.urgent, true)
  assert.equal(detail.priority, 'High')
  assert.deepEqual(detail.confirmations, ['other'])
  assert.deepEqual(detail.articles, [{ id: 1, revision: 1 }])
  assert.equal(bugs.manage('helper', 2)[0].duplicateOf, 1)
  const owner = bugs.track('guest', 1)
  assert.deepEqual(owner.notifications.map(row => row.status), ['Submitted', 'Needs Information', 'Submitted', 'Confirmed'])
  assert.doesNotMatch(JSON.stringify(owner), /Internal|helper|staff|other|duplicateOf|confirmations/)
  assert.doesNotMatch(JSON.stringify(bugs.track('other', 2)), /BUG-0001|guest|Internal/)
  const decisions = db.prepare('SELECT triage FROM bug_history WHERE triage IS NOT NULL ORDER BY position').all()
    .map(row => JSON.parse(String(row.triage)))
  assert.deepEqual(decisions.map(item => item.urgent), [true, false, false])
  assert.deepEqual(decisions[1], owner.assessment)
  assert.doesNotMatch(JSON.stringify(decisions), /duplicates|Private clip|Internal/)
  assert.throws(() => bugs.confirm('other', 2, 3), SetupError)
  bugs.transition('staff', 1, 8, 'Investigating', 'Reviewing the map.')
  bugs.transition('staff', 1, 9, 'Fixed', 'Patched in the next build.')
  bugs.transition('staff', 1, 10, 'Closed', 'Verified.')
  const history = bugs.history('staff', 1)
  db.close()
  const again = session(connect()).bugs
  assert.deepEqual(again.history('staff', 1), history)
  assert.equal(again.track('guest', 1).notifications.at(-2)?.message, 'Patched in the next build.')
  assert.equal(again.queue('staff')[0].urgent, false)
  assert.equal(again.submit('guest', { ...report, version: '3.2' }), 3)
})

test('duplicate decisions recheck the original under the write lock across connections and restart', t => {
  const { connect } = sandbox(t)
  const db = connect(true)
  register(db, 'lab')
  const { bugs } = session(db)
  const original = bugs.submit('guest', report)
  const copy = bugs.submit('other', report)
  const second = connect()
  const { bugs: reviewer, roster } = session(second)
  const [reviewed] = reviewer.duplicateTargets('helper', copy)
  const reporter = reviewer.track('other', copy)
  bugs.revise('guest', original, 1, { ...report, steps: 'Press M twice' })
  const before = snapshot(db)
  assert.throws(() => reviewer.duplicate('helper', copy, 1, original, 'Known.', reviewed.revision), /latest target/)
  assert.throws(() => Reflect.apply(reviewer.duplicate, reviewer, ['helper', copy, 1, original, 'Known.']), /latest target/)
  const [current] = reviewer.duplicateTargets('helper', copy)
  assert.equal(current.revision, 2)
  roster.find(row => row.id === 'helper')!.staff = false
  assert.throws(() => reviewer.duplicateTargets('helper', copy), /staff/)
  assert.throws(() => reviewer.duplicate('helper', copy, 1, original, 'Known.', current.revision), /staff/)
  assert.deepEqual(snapshot(db), before)
  assert.deepEqual(bugs.track('other', copy), reporter)
  assert.equal(bugs.manage('staff', copy)[0].duplicateOf, null)

  reviewer.duplicate('staff', copy, 1, original, 'Known.', current.revision)
  bugs.note('staff', original, 2, 'Private details')
  second.close()
  db.close()
  const restored = session(connect()).bugs
  const decision = restored.history('staff', copy).at(-1)
  assert.ok(decision?.type === 'duplicate')
  assert.equal(decision.targetRevision, 2)
  assert.equal(restored.manage('staff', copy)[0].duplicateOf, original)
  assert.equal(restored.track('other', copy).notifications.length, 2)
})

test('historical duplicates without a target revision remain readable and confirmable after restart', t => {
  const { connect } = sandbox(t)
  const db = connect(true)
  register(db, 'lab')
  const { bugs } = session(db)
  const original = bugs.submit('guest', report)
  const copy = bugs.submit('other', report)
  const legacy = {
    id: copy, revision: 2, actor: 'staff', at: start + 1, type: 'duplicate', target: original, explanation: 'Known.',
  }
  db.prepare('INSERT INTO bug_history(scope,position,event) VALUES (?,?,?)').run('lab', 3, JSON.stringify(legacy))
  db.close()
  const restored = session(connect()).bugs
  assert.deepEqual(restored.history('staff', copy).at(-1), legacy)
  assert.equal(restored.track('other', copy).notifications.at(-1)?.message, 'Known.')
  restored.confirm('other', copy, 2)
  assert.deepEqual(restored.manage('staff', original)[0].confirmations, ['other'])
})

test('interleaved writers reload current revisions and publications while scopes isolate matching identifiers', t => {
  const { connect } = sandbox(t)
  const db = connect(true)
  register(db, 'lab')
  register(db, 'elsewhere')
  const { bugs: a, kb } = session(db)
  const { bugs: b } = session(connect())
  const other = session(db, 'elsewhere')
  const id = a.submit('guest', report)
  assert.deepEqual(other.bugs.queue('staff'), [])
  assert.equal(other.bugs.submit('guest', urgent), id)
  assert.throws(() => b.submit('guest', report), /already/)
  const stale = b.track('guest', id).revision
  a.revise('guest', id, 1, urgent)
  assert.throws(() => b.revise('guest', id, stale, report), /latest/)
  assert.throws(() => b.submit('guest', report), /already/)
  const pending = b.queue('helper')[0].revision
  a.assign('staff', id, pending, 'helper')
  const before = snapshot(db)
  assert.throws(() => b.assign('helper', id, pending, 'staff'), /latest/)
  assert.throws(() => b.transition('helper', id, pending, 'Confirmed', 'Seen.'), /latest/)
  assert.deepEqual(snapshot(db), before)
  b.transition('helper', id, 3, 'Confirmed', 'Seen.')
  kb.create('staff', article)
  assert.throws(() => b.linkArticle('helper', id, 4, 1, 1), /unavailable/)
  kb.publish('staff', 1, 1)
  kb.revise('staff', 1, 1, { ...article, title: 'Private draft' })
  kb.publish('staff', 1, 2)
  assert.throws(() => b.linkArticle('helper', id, 4, 1, 1), /unavailable/)
  b.linkArticle('helper', id, 4, 1, 2)
  assert.deepEqual(a.track('guest', id).articles, [{ id: 1, revision: 2 }])
  other.bugs.transition('staff', id, 1, 'Confirmed', 'Seen.')
  assert.throws(() => other.bugs.linkArticle('staff', id, 2, 1, 2), /unavailable/)
  assert.deepEqual(other.bugs.history('helper', id).map(row => row.type), ['submit', 'transition'])
  assert.equal(other.bugs.manage('staff')[0].assignee, null)
  checkDatabase(db)
})

test('current staff eligibility and timeouts are checked in every transaction, independently of saved identities', t => {
  const db = sandbox(t).connect(true)
  register(db, 'lab')
  const { bugs, muted, roster } = session(db)
  const id = bugs.submit('guest', urgent)
  bugs.assign('staff', id, 1, 'helper')
  bugs.note('helper', id, 2, 'Internal finding')
  const before = snapshot(db)
  roster.find(row => row.id === 'helper')!.staff = false
  muted.add('guest')
  muted.add('staff')
  for (const actor of ['unknown', 'helper', 'staff', 'guest', 'other']) {
    assert.throws(() => bugs.queue(actor), SetupError)
    assert.throws(() => bugs.history(actor, id), SetupError)
    assert.throws(() => bugs.manage(actor, id), SetupError)
    assert.throws(() => bugs.note(actor, id, 3, 'Secret'), SetupError)
    assert.throws(() => bugs.transition(actor, id, 3, 'Rejected', 'Reason.'), SetupError)
    assert.throws(() => bugs.assign(actor, id, 3, null), SetupError)
  }
  for (const actor of ['guest', 'unknown', 'staff']) assert.throws(() => bugs.submit(actor, report), SetupError)
  for (const candidate of [id, 999]) {
    assert.throws(() => bugs.track('other', candidate), { message: 'Report unavailable.' })
    assert.throws(() => bugs.revise('other', candidate, 1, report), { message: 'Report unavailable.' })
    assert.throws(() => bugs.confirm('other', candidate, 1), { message: 'Report unavailable.' })
  }
  assert.throws(() => bugs.revise('guest', id, 1, report), /timeout/)
  assert.equal(bugs.mine('guest')[0].revision, 1)
  assert.deepEqual(bugs.mine('other'), [])
  assert.deepEqual(snapshot(db), before)
  muted.clear()
  bugs.revise('guest', id, 1, report)
  assert.equal(bugs.history('staff', id).length, 4)
  roster.splice(roster.findIndex(row => row.id === 'guest'), 1)
  assert.throws(() => bugs.mine('guest'), /Unknown/)
  assert.throws(() => bugs.track('guest', id), /Unknown/)
})

test('disabled and missing switches reject every mutation before competing for a writer lock', t => {
  const { connect } = sandbox(t)
  const db = connect(true)
  register(db, 'lab')
  const { bugs } = session(db)
  const id = bugs.submit('guest', report)
  const observer = connect()
  observer.exec('PRAGMA busy_timeout=0')
  const { clock, state } = session(observer)
  const before = snapshot(db)
  transaction(db, true, () => {
    for (const extensions of [parseExtensions(), undefined]) {
      const disabled = localBugs(observer, 'lab', extensions, clock, state)
      assert.deepEqual(disabled.mine('guest'), bugs.mine('guest'))
      assert.deepEqual(disabled.history('staff', id), bugs.history('staff', id))
      assert.throws(() => disabled.track('other', id), /unavailable/)
      assert.throws(() => disabled.queue('guest'), /staff/)
      assert.throws(() => disabled.submit('guest', urgent), ModuleDisabled)
      assert.throws(() => disabled.revise('guest', id, 1, urgent), ModuleDisabled)
      assert.throws(() => disabled.confirm('guest', id, 1), ModuleDisabled)
      assert.throws(() => disabled.assign('staff', id, 1, 'helper'), ModuleDisabled)
      assert.throws(() => disabled.prioritize('helper', id, 1, 'High'), ModuleDisabled)
      assert.throws(() => disabled.note('staff', id, 1, 'Note'), ModuleDisabled)
      assert.throws(() => disabled.transition('staff', id, 1, 'Confirmed', 'Seen.'), ModuleDisabled)
      assert.throws(() => disabled.duplicate('staff', id, 1, 2, 'Known.', 1), ModuleDisabled)
      assert.throws(() => disabled.linkArticle('helper', id, 1, 1, 1), ModuleDisabled)
    }
  })
  assert.deepEqual(snapshot(db), before)
})

test('audit failures roll back every bug operation, leaving only content-free metadata on retry', t => {
  const db = sandbox(t).connect(true)
  register(db, 'lab')
  const { bugs, kb } = session(db)
  kb.create('helper', article)
  kb.publish('staff', 1, 1)
  function retry<T>(action: () => T) {
    const before = snapshot(db)
    db.exec("CREATE TEMP TRIGGER fail BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'audit failure'); END")
    assert.throws(action, /audit failure/)
    db.exec('DROP TRIGGER fail')
    assert.deepEqual(snapshot(db), before)
    return action()
  }
  const id = retry(() => bugs.submit('guest', urgent))
  retry(() => bugs.revise('guest', id, 1, report))
  retry(() => bugs.assign('helper', id, 2, 'staff'))
  retry(() => bugs.prioritize('staff', id, 3, 'High'))
  retry(() => bugs.note('staff', id, 4, 'Confidential comment'))
  retry(() => bugs.transition('staff', id, 5, 'Confirmed', 'Seen at dawn.'))
  retry(() => bugs.linkArticle('staff', id, 6, 1, 1))
  const copy = retry(() => bugs.submit('other', report))
  retry(() => bugs.duplicate('helper', copy, 1, id, 'Already known.', 7))
  retry(() => bugs.confirm('other', copy, 2))
  retry(() => bugs.transition('helper', id, 7, 'Fixed', 'Patched.'))
  const audit = db.prepare("SELECT * FROM audit WHERE action LIKE 'bug.%' ORDER BY seq").all()
  assert.deepEqual(audit.map(row => row.action), [
    'bug.submit', 'bug.revise', 'bug.assign', 'bug.prioritize', 'bug.note', 'bug.transition',
    'bug.linkArticle', 'bug.submit', 'bug.duplicate', 'bug.confirm', 'bug.transition',
  ])
  assert.deepEqual(audit.map(row => row.resource), [1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 1])
  assert.ok(audit.every(row => row.scope === 'lab' && row.at === start + 1))
  assert.doesNotMatch(JSON.stringify(audit), /save|corrupt|map|clip|high|private|confidential|dawn|known|patched|fixed/i)
  assert.equal(db.prepare('SELECT count(*) AS n FROM bug_history').get()!.n, audit.length)
  checkDatabase(db)
})

test('SQL constraints enforce immutable scoped references, unique revisions and one confirmation', t => {
  const db = sandbox(t).connect(true)
  register(db, 'lab')
  register(db, 'elsewhere')
  const { bugs, kb } = session(db)
  const other = session(db, 'elsewhere').bugs
  kb.create('staff', article)
  kb.publish('staff', 1, 1)
  bugs.submit('guest', report)
  bugs.submit('other', report)
  bugs.duplicate('staff', 2, 1, 1, 'Known.', 1)
  bugs.confirm('other', 2, 2)
  other.submit('other', report)
  const insert = db.prepare('INSERT INTO bug_history(scope,position,event) VALUES (?,?,?)')
  const event = { id: 1, revision: 2, actor: 'staff', at: start + 1, type: 'note', note: 'Private' }
  const before = snapshot(db)
  assert.throws(() => db.exec("UPDATE bug_history SET event='{}'"), /immutable/)
  assert.throws(() => db.exec('DELETE FROM bug_history'), /immutable/)
  assert.throws(() => insert.run('lab', 5, JSON.stringify({ ...event, actor: 'unknown' })), /FOREIGN KEY/)
  assert.throws(() => insert.run('lab', 5, JSON.stringify({ ...event, id: 2, revision: 2 })), /UNIQUE/)
  assert.throws(() => insert.run('lab', 5, JSON.stringify({ ...event, id: 2, revision: 4, type: 'confirm' })), /UNIQUE/)
  assert.throws(() => insert.run('elsewhere', 2, JSON.stringify({ ...event, type: 'duplicate', target: 2 })), /FOREIGN KEY/)
  assert.throws(() => insert.run('elsewhere', 2, JSON.stringify({
    ...event, type: 'linkArticle', articleId: 1, articleRevision: 1,
  })), /FOREIGN KEY/)
  assert.deepEqual(snapshot(db), before)
  checkDatabase(db)
})

test('gaps and malformed stored events fail closed without leaking content or affecting other scopes', t => {
  const db = sandbox(t).connect(true)
  for (const scope of ['lab', 'gap', 'elsewhere']) register(db, scope)
  const { bugs } = session(db)
  const gap = session(db, 'gap').bugs
  bugs.submit('guest', report)
  gap.submit('guest', report)
  const insert = db.prepare('INSERT INTO bug_history(scope,position,event) VALUES (?,?,?)')
  const event = { id: 1, actor: 'staff', type: 'note', note: 'Secret note', revision: 2, at: start + 1 }
  insert.run('gap', 3, JSON.stringify(event))
  insert.run('lab', 2, JSON.stringify({ ...event, private: 'Confidential' }))
  const before = snapshot(db)
  assert.throws(() => gap.mine('guest'), { message: 'Inconsistent bug report history.' })
  assert.throws(() => bugs.mine('guest'), { message: 'Invalid bug report history.' })
  assert.throws(() => bugs.submit('guest', urgent), { message: 'Invalid bug report history.' })
  assert.deepEqual(snapshot(db), before)
  assert.equal(session(db, 'elsewhere').bugs.submit('guest', report), 1)
})

test('a late V3 migration conflict leaves the V2 database and earlier rows unchanged', t => {
  const { path, connect } = sandbox(t)
  const old = new DatabaseSync(path)
  try {
    old.exec(schemaV1 + schemaV2 + 'PRAGMA application_id=0x43434254; PRAGMA user_version=2;')
    register(old, 'lab')
    session(old).kb.create('helper', article)
    old.exec('CREATE INDEX bug_reports_by_actor ON members(scope, id)')
  } finally { old.close() }
  assert.throws(() => connect(true), /already exists/)
  const previous = new DatabaseSync(path, { readOnly: true })
  try {
    assert.equal(previous.prepare('PRAGMA user_version').get()!.user_version, 2)
    assert.equal(previous.prepare("SELECT 1 FROM sqlite_schema WHERE name='bug_history'").get(), undefined)
    assert.equal(session(previous).kb.manage('helper')[0].title, article.title)
  } finally { previous.close() }
})

test('silently ignored inserts cannot separate a report mutation from its audit record', t => {
  const db = sandbox(t).connect(true)
  register(db, 'lab')
  const { bugs } = session(db)
  const before = snapshot(db)
  for (const table of ['bug_history', 'audit']) {
    db.exec('CREATE TEMP TRIGGER skip BEFORE INSERT ON ' + table + ' BEGIN SELECT RAISE(IGNORE); END')
    assert.throws(() => bugs.submit('guest', report), SetupError)
    db.exec('DROP TRIGGER skip')
    assert.deepEqual(snapshot(db), before)
  }
  assert.equal(bugs.submit('guest', report), 1)
})
