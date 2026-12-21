import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { ModuleDisabled, parseExtensions, schema, SetupError } from '@reaperdxni/discord-core'
import type { PermissionFixture } from '@reaperdxni/discord-core/permissions'
import type { KnowledgeInput } from '@reaperdxni/discord-community'
import { localCommunity } from '../src/database/community.ts'
import { checkDatabase, openDatabase, tables, transaction } from '../src/database/schema.ts'
import { managed } from './practice-actions.ts'

const start = 1_800_000_002_312
const article: KnowledgeInput = {
  kind: 'FAQ', title: 'Find the map', body: 'Open the journal.\nChoose Map.', category: 'Exploration',
  tags: ['Journal', 'Map'], affectedVersions: ['1.0', '1.1'],
}
const edit = { ...article, title: 'New route', body: 'Private draft' }

function setup(knowledgeBase = true) {
  const config = schema.parse({
    version: 1, server: { name: 'Lab', description: '' },
    roles: [{ id: 'editor', name: 'Editor' }],
    categories: [{ id: 'public', name: 'Public', access: 'standard', roles: [], channels: [
      { id: 'rules', name: 'rules', type: 'text' },
    ] }],
  })
  const fixture: PermissionFixture = {
    version: 1, everyone: ['ViewChannel', 'ReadMessageHistory'], overwrites: [],
    roles: [{ id: 'editor', permissions: [] }, { id: '@bot', permissions: [] }],
    members: [{ id: 'helper', roleIds: ['editor'] }, { id: 'second', roleIds: ['editor'] },
      { id: 'guest', roleIds: [] }, { id: 'other', roleIds: [] }],
  }
  const settings = { version: 1 as const, welcome: { channelId: 'rules', template: 'Welcome' } }
  const bot = { ...managed(), administration: { staffRoleIds: ['editor'] }, extensions: { ...parseExtensions(), knowledgeBase } }
  return { config, fixture, settings, threads: [], bot }
}

function sandbox(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cc-knowledge-'))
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
  return tables.map(table => db.prepare('SELECT * FROM ' + table).all())
}

test('published revisions, private drafts and feedback survive restart and recovery is append-only', t => {
  const { connect, path } = sandbox(t)
  connect().close()
  const source = new URL('../src/database/', import.meta.url)
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { openDatabase } from '${source}schema.ts'
    import { localCommunity } from '${source}community.ts'
    const db = openDatabase(process.argv[1])
    const kb = localCommunity(db, 'lab', JSON.parse(process.argv[2]), () => ${start}).knowledge
    const id = kb.create('helper', ${JSON.stringify(article)})
    kb.publish('second', id, 1)
    kb.revise('helper', id, 1, ${JSON.stringify(edit)})
    kb.rate('guest', id, 1, 'helpful')
    db.close()
  `, path, JSON.stringify(setup())], { encoding: 'utf8' })
  assert.equal(child.status, 0)
  const db = connect()
  const kb = localCommunity(db, 'lab', setup(), () => start + 1).knowledge
  assert.deepEqual(kb.published('guest'), [{ ...article, id: 1, revision: 1, rating: 'helpful' }])
  assert.deepEqual(kb.published('other'), [{ ...article, id: 1, revision: 1, rating: null }])
  assert.equal(kb.manage('second')[0].body, edit.body)
  assert.equal(kb.manage('second')[0].publishedRevision, 1)
  kb.publish('second', 1, 2)
  const before = kb.history('helper', 1)
  assert.deepEqual(before[0].publication, { by: 'second', at: start })
  assert.equal(before[0].helpful, 1)
  assert.equal(kb.recover('second', 1, 2, 1), 3)
  assert.throws(() => db.exec("UPDATE knowledge_revisions SET author='second'"), /immutable/)
  assert.throws(() => db.exec('DELETE FROM knowledge_revisions WHERE revision=3'), /immutable/)
  db.close()
  const reopened = connect()
  const saved = localCommunity(reopened, 'lab', setup(), () => start + 2).knowledge
  assert.deepEqual(saved.history('helper', 1).slice(0, 2), before)
  assert.equal(saved.manage('helper')[0].recoveredFrom, 1)
  assert.deepEqual(saved.published('guest'), [{ ...edit, id: 1, revision: 2, rating: null }])
  saved.publish('helper', 1, 3)
  assert.deepEqual(saved.published('guest'), [{ ...article, id: 1, revision: 3, rating: null }])
  checkDatabase(reopened)
})

test('interleaved writers reject stale actions and duplicate feedback, isolating identical IDs by scope', t => {
  const { connect } = sandbox(t)
  const db = connect()
  const a = localCommunity(db, 'lab', setup()).knowledge
  const b = localCommunity(connect(), 'lab', setup()).knowledge
  const other = localCommunity(db, 'elsewhere', setup()).knowledge
  const id = a.create('helper', article)
  assert.deepEqual(other.manage('helper'), [])
  assert.equal(other.create('helper', edit), id)
  assert.deepEqual(b.published('guest'), [])
  assert.throws(() => b.create('second', article), /already exists/)
  a.publish('helper', id, 1)
  const expected = b.manage('second')[0].revision
  assert.equal(a.revise('helper', id, expected, edit), 2)
  const before = snapshot(db)
  assert.throws(() => b.revise('second', id, expected, article), /latest/)
  assert.throws(() => b.publish('second', id, expected), /latest/)
  assert.throws(() => b.recover('second', id, expected, 1), /latest/)
  assert.throws(() => b.rate('guest', id, 2, 'helpful'), /unavailable/)
  assert.deepEqual(snapshot(db), before)
  a.rate('guest', id, 1, 'helpful')
  assert.throws(() => b.rate('guest', id, 1, 'helpful'), /already/)
  b.rate('guest', id, 1, 'unhelpful')
  assert.equal(db.prepare('SELECT count(*) AS n FROM knowledge_feedback').get()!.n, 1)
  b.publish('second', id, 2)
  assert.throws(() => a.publish('helper', id, 2), /already published/)
  assert.throws(() => a.rate('guest', id, 1, 'helpful'), /unavailable/)
  a.rate('guest', id, 2, 'helpful')
  assert.deepEqual(b.history('second', id).map(row => [row.helpful, row.unhelpful]), [[0, 1], [1, 0]])
  assert.deepEqual(other.published('guest'), [])
  other.publish('second', id, 1)
  assert.deepEqual(other.published('guest'), [{ ...edit, id, revision: 1, rating: null }])
  assert.equal(other.history('second', id).length, 1)
  checkDatabase(db)
})

test('current roster and moderation changes control access independently of historical authorship', t => {
  const { connect } = sandbox(t)
  const db = connect()
  let now = start
  const editor = localCommunity(db, 'lab', setup(), () => now)
  const id = editor.knowledge.create('helper', article)
  editor.knowledge.publish('second', id, 1)
  editor.knowledge.revise('helper', id, 1, edit)
  const changed = setup()
  changed.fixture.members.shift()
  changed.fixture.members[0].roleIds = []
  const kb = localCommunity(connect(), 'lab', changed, () => now).knowledge
  editor.issue('helper', 'guest', { type: 'timeout', minutes: 1, reason: 'Pause' })
  const before = snapshot(db)
  for (const actor of ['helper', 'second', 'guest', 'other']) {
    assert.throws(() => kb.manage(actor), SetupError)
    assert.throws(() => kb.history(actor, id), SetupError)
    assert.throws(() => kb.create(actor, { ...article, title: 'Other' }), SetupError)
    assert.throws(() => kb.revise(actor, id, 2, article), SetupError)
    assert.throws(() => kb.publish(actor, id, 2), SetupError)
    assert.throws(() => kb.recover(actor, id, 2, 1), SetupError)
  }
  assert.throws(() => kb.published('helper'), /Unknown/)
  assert.throws(() => kb.rate('helper', id, 1, 'helpful'), /Unknown/)
  assert.throws(() => kb.rate('guest', id, 1, 'helpful'), /timeout/)
  assert.deepEqual(kb.published('guest'), [{ ...article, id, revision: 1, rating: null }])
  assert.deepEqual(snapshot(db), before)
  now += 60_000
  kb.rate('guest', id, 1, 'helpful')
  assert.equal(editor.knowledge.history('helper', id)[0].helpful, 1)
})

test('disabled and missing switches preserve authorized reads and reject every write before lock acquisition', t => {
  const { connect } = sandbox(t)
  const db = connect()
  const kb = localCommunity(db, 'lab', setup()).knowledge
  const id = kb.create('helper', article)
  kb.publish('helper', id, 1)
  kb.revise('helper', id, 1, edit)
  const reader = connect()
  reader.exec('PRAGMA busy_timeout=0')
  const before = snapshot(db)
  transaction(db, true, () => {
    for (const options of [setup(false), { ...setup(), bot: undefined }]) {
      const off = localCommunity(reader, 'lab', options).knowledge
      assert.deepEqual(off.published('guest'), kb.published('guest'))
      if (options.bot) assert.deepEqual(off.history('helper', id), kb.history('helper', id))
      else assert.throws(() => off.history('helper', id), /staff/) // No configured editor role in a legacy project.
      assert.throws(() => off.manage('guest'), /staff/)
      assert.throws(() => off.create('helper', article), ModuleDisabled)
      assert.throws(() => off.revise('helper', id, 2, article), ModuleDisabled)
      assert.throws(() => off.recover('helper', id, 2, 1), ModuleDisabled)
      assert.throws(() => off.publish('helper', id, 2), ModuleDisabled)
      assert.throws(() => off.rate('guest', id, 1, 'helpful'), ModuleDisabled)
    }
  })
  assert.deepEqual(snapshot(db), before)
  kb.publish('helper', id, 2)
  assert.equal(kb.published('guest')[0].revision, 2)
})

test('audit failure rolls back every knowledge mutation and audit metadata omits content and ratings', t => {
  const db = sandbox(t).connect()
  const kb = localCommunity(db, 'lab', setup(), () => start).knowledge
  function retry<T>(action: () => T) {
    const before = snapshot(db)
    db.exec("CREATE TEMP TRIGGER fail BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'audit failure'); END")
    assert.throws(action, /audit failure/)
    db.exec('DROP TRIGGER fail')
    assert.deepEqual(snapshot(db), before)
    return action()
  }
  const id = retry(() => kb.create('helper', article))
  retry(() => kb.publish('second', id, 1))
  retry(() => kb.rate('guest', id, 1, 'helpful'))
  retry(() => kb.rate('guest', id, 1, 'unhelpful'))
  retry(() => kb.revise('second', id, 1, edit))
  retry(() => kb.recover('helper', id, 2, 1))
  const audit = db.prepare('SELECT * FROM audit ORDER BY seq').all()
  assert.deepEqual(audit.map(row => row.action), ['knowledge.create', 'knowledge.publish', 'knowledge.rate',
    'knowledge.rate', 'knowledge.revise', 'knowledge.recover'])
  assert.ok(audit.every(row => row.scope === 'lab' && row.resource === id && row.at === start))
  assert.doesNotMatch(JSON.stringify(audit), /helpful|map|journal|private|draft|route/i)
  checkDatabase(db)
})

test('malformed stored history fails closed within its scope without exposing article content', t => {
  const db = sandbox(t).connect()
  const kb = localCommunity(db, 'lab', setup(), () => start).knowledge
  const other = localCommunity(db, 'elsewhere', setup()).knowledge
  const id = kb.create('helper', article)
  kb.publish('helper', id, 1)
  db.prepare(`INSERT INTO knowledge_revisions(scope,article,revision,content,author,created_at)
    VALUES ('lab',?,2,?,'helper',?)`).run(id, JSON.stringify({ title: 'Private draft' }), start)
  const before = snapshot(db)
  assert.throws(() => kb.published('guest'), { message: 'Invalid knowledge base history.' })
  assert.throws(() => kb.revise('helper', id, 2, edit), { message: 'Invalid knowledge base history.' })
  assert.deepEqual(snapshot(db), before)
  assert.equal(other.create('helper', article), 1)
  assert.deepEqual(other.published('guest'), [])
})

test('ignored knowledge writes cannot commit partial changes or misleading audits', t => {
  const db = sandbox(t).connect()
  const kb = localCommunity(db, 'lab', setup(), () => start).knowledge
  function ignored(table: string, operation: () => void) {
    const before = snapshot(db)
    db.exec(`CREATE TEMP TRIGGER skip BEFORE INSERT ON ${table} BEGIN SELECT RAISE(IGNORE); END`)
    assert.throws(operation, /Expected one database row/)
    db.exec('DROP TRIGGER skip')
    assert.deepEqual(snapshot(db), before)
  }
  for (const table of ['knowledge_articles', 'knowledge_revisions', 'audit']) {
    ignored(table, () => kb.create('helper', article))
  }
  const id = kb.create('helper', article)
  for (const table of ['knowledge_publications', 'audit']) ignored(table, () => kb.publish('helper', id, 1))
  kb.publish('helper', id, 1)
  for (const table of ['knowledge_feedback', 'audit']) ignored(table, () => kb.rate('guest', id, 1, 'helpful'))
  ignored('knowledge_revisions', () => kb.revise('helper', id, 1, edit))
})
