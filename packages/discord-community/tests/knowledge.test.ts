import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ModuleDisabled, parseExtensions, SetupError } from '@reaperdxni/discord-core'
import {
  createKnowledgeBase, knowledgeKinds, restoreKnowledgeBase, type KnowledgeBase,
  type KnowledgeInput, type KnowledgeRating, type KnowledgeState,
} from '../src/index.ts'

const people = ['editor', 'reviewer', 'player', 'visitor'].map(id => ({
  id, staff: id === 'editor' || id === 'reviewer',
}))
const article: KnowledgeInput = {
  kind: 'FAQ', title: 'Find the map', body: 'Open the journal.\nChoose Map.', category: 'Exploration',
  tags: ['Journal', 'Map'], affectedVersions: ['1.0', '1.1'],
}
const update = { ...article, title: 'Private map draft', body: 'Staff preview only.' }
const enabled = { ...parseExtensions(), knowledgeBase: true }

function setup(state: unknown = { version: 1, articles: [] }, extensions = enabled) {
  const muted = new Set<string>()
  const clock = { minute: 5 }
  const { service, snapshot } = restoreKnowledgeBase(people, id => muted.has(id), () => clock.minute, extensions, state)
  return { kb: service, snapshot, muted, clock }
}

function published(kb: KnowledgeBase) {
  const id = kb.create('editor', article)
  kb.publish('reviewer', id, 1)
  return id
}

test('every knowledge type supports publication with stable IDs and version metadata', () => {
  const kb = createKnowledgeBase(people, () => false, () => 0, enabled)
  assert.deepEqual(knowledgeKinds, ['FAQ', 'Known bug', 'Troubleshooting guide', 'Workaround', 'Resolved issue'])
  for (const [index, kind] of knowledgeKinds.entries()) {
    const input = { ...article, kind, title: '  Find the map  ' }
    const id = kb.create('editor', input)
    assert.equal(id, index + 1)
    assert.equal(kb.published('player').length, index)
    assert.equal(kb.manage('editor')[index].publishedRevision, null)
    kb.publish('reviewer', id, 1)
    assert.deepEqual(kb.published('player')[index], { ...article, kind, id, revision: 1, rating: null })
  }
})

test('private changes never replace a publication until approved and recovery creates a distinct draft', () => {
  const { kb, clock } = setup()
  const id = published(kb)
  clock.minute = 6
  assert.equal(kb.revise('editor', id, 1, update), 2)
  kb.create('editor', { ...update, title: 'Second private draft' })
  const before = kb.published('player')
  assert.deepEqual(before, [{ ...article, id, revision: 1, rating: null }])
  assert.deepEqual(kb.published('editor'), before)
  assert.equal(kb.manage('editor')[0].publishedRevision, 1)
  assert.equal(kb.manage('editor')[0].publication, null)
  const history = kb.history('reviewer', id)
  assert.equal(history[0].author, 'editor')
  assert.equal(history[1].createdAt, 6)
  assert.deepEqual(history[0].publication, { by: 'reviewer', at: 5 })
  clock.minute = 7
  kb.publish('reviewer', id, 2)
  const approved = kb.history('editor', id)
  assert.equal(kb.recover('reviewer', id, 2, 1), 3)
  assert.deepEqual(kb.history('editor', id).slice(0, 2), approved)
  const [draft] = kb.manage('editor')
  assert.equal(draft.publishedRevision, 2)
  assert.equal(draft.publication, null)
  assert.equal(draft.recoveredFrom, 1)
  assert.equal(draft.author, 'reviewer')
  assert.equal(draft.title, article.title)
  assert.deepEqual(kb.published('player'), [{ ...update, id, revision: 2, rating: null }])
  kb.publish('editor', id, 3)
  assert.deepEqual(kb.published('player'), [{ ...article, id, revision: 3, rating: null }])
})

test('current staff membership and timeout gates protect private actions and views', () => {
  const { kb, muted, snapshot } = setup()
  const id = published(kb)
  kb.revise('editor', id, 1, update)
  muted.add('reviewer')
  muted.add('visitor')
  const before = snapshot()
  for (const actor of ['unknown', 'player', 'visitor', 'reviewer']) {
    assert.throws(() => kb.create(actor, { ...article, title: 'New' }), SetupError)
    assert.throws(() => kb.publish(actor, id, 2), SetupError)
    assert.throws(() => kb.revise(actor, id, 2, article), SetupError)
    assert.throws(() => kb.recover(actor, id, 2, 1), SetupError)
    assert.throws(() => kb.manage(actor), SetupError)
    assert.throws(() => kb.history(actor, id), SetupError)
  }
  for (const actor of ['unknown', 'visitor', 'reviewer']) {
    assert.throws(() => kb.rate(actor, id, 1, 'helpful'), SetupError)
  }
  assert.throws(() => kb.published('unknown'), SetupError)
  assert.deepEqual(kb.published('reviewer'), kb.published('visitor'))
  assert.deepEqual(snapshot(), before)
  muted.clear()
  kb.publish('reviewer', id, 2)
  kb.rate('visitor', id, 2, 'helpful')
  const changedRoster = people.filter(p => p.id !== 'editor').map(p => ({ ...p, staff: false }))
  const { service } = restoreKnowledgeBase(changedRoster, () => false, () => 10, enabled, snapshot())
  assert.throws(() => service.history('editor', id), /Unknown/)
  assert.throws(() => service.manage('reviewer'), /staff/)
  assert.equal(service.published('visitor')[0].rating, 'helpful')
})

test('ratings belong to the current publication only and disclose no other voter or staff data', () => {
  const { kb, clock, snapshot } = setup()
  const id = published(kb)
  kb.revise('editor', id, 1, update)
  const draft = kb.create('editor', { ...update, title: 'Unreleased' })
  for (const number of [draft, draft + 1]) {
    assert.throws(() => kb.rate('player', number, 1, 'helpful'), /Article unavailable/)
  }
  assert.throws(() => kb.rate('player', id, 2, 'helpful'), /Article unavailable/)
  assert.throws(() => kb.rate('player', id, 1, 'maybe' as KnowledgeRating), SetupError)
  clock.minute = 6
  kb.rate('player', id, 1, 'helpful')
  assert.throws(() => kb.rate('player', id, 1, 'helpful'), /already/)
  kb.rate('visitor', id, 1, 'unhelpful')
  kb.rate('player', id, 1, 'unhelpful')
  assert.deepEqual(kb.published('player'), [{ ...article, id, revision: 1, rating: 'unhelpful' }])
  const [first] = kb.history('editor', id)
  assert.equal(first.helpful, 0)
  assert.equal(first.unhelpful, 2)
  assert.ok(!JSON.stringify(first).includes('player'))
  clock.minute = 7
  kb.publish('reviewer', id, 2)
  assert.equal(kb.published('player')[0].rating, null)
  assert.throws(() => kb.rate('visitor', id, 1, 'helpful'), /Article unavailable/)
  kb.rate('visitor', id, 2, 'helpful')
  const restored = setup(snapshot()).kb
  assert.deepEqual(restored.history('editor', id).map(row => [row.helpful, row.unhelpful]), [[0, 2], [1, 0]])
  assert.equal(restored.published('visitor')[0].rating, 'helpful')
  assert.equal(restored.published('player')[0].rating, null)
})

test('disabled and missing extension settings block writes but preserve authorized history', () => {
  const { kb, snapshot } = setup()
  const id = published(kb)
  kb.revise('editor', id, 1, update)
  const state = snapshot()
  const { kb: readOnly, snapshot: after } = setup(state, parseExtensions())
  assert.deepEqual(readOnly.published('player'), kb.published('player'))
  assert.deepEqual(readOnly.history('editor', id), kb.history('editor', id))
  assert.throws(() => readOnly.history('player', id), /staff/)
  assert.throws(() => readOnly.create('editor', article), ModuleDisabled)
  assert.throws(() => readOnly.revise('editor', id, 2, article), ModuleDisabled)
  assert.throws(() => readOnly.recover('editor', id, 2, 1), ModuleDisabled)
  assert.throws(() => readOnly.publish('editor', id, 2), ModuleDisabled)
  assert.throws(() => readOnly.rate('player', id, 1, 'helpful'), ModuleDisabled)
  assert.deepEqual(after(), state)
  const unavailable = createKnowledgeBase(people, () => false, () => 0)
  assert.throws(() => unavailable.create('editor', article), ModuleDisabled)
})

test('invalid inputs, stale edits, duplicate submissions and invalid transitions leave no partial writes', () => {
  const { kb, snapshot, clock } = setup()
  for (const patch of [
    { title: '' }, { category: ' ' }, { title: 'x'.repeat(121) }, { body: 'x'.repeat(4001) },
    { body: 'unsafe\u202e' }, { title: 'multi\nline' }, { kind: 'Private' }, { author: 'editor' },
    { tags: ['Map', 'ＭＡＰ'] }, { tags: [''] }, { affectedVersions: ['1.0', ' 1.0 '] },
    { affectedVersions: Array.from({ length: 21 }, (_, i) => String(i)) },
  ]) assert.throws(() => kb.create('editor', { ...article, ...patch } as KnowledgeInput), SetupError)
  assert.deepEqual(kb.manage('editor'), [])
  const id = published(kb)
  assert.throws(() => kb.publish('editor', id, 1), /already published/)
  kb.revise('editor', id, 1, update)
  const before = snapshot()
  for (const value of [-1, 0, 0.5, 3, Infinity, NaN, '1' as unknown as number]) {
    assert.throws(() => kb.history('editor', value), SetupError)
    assert.throws(() => kb.recover('editor', id, 2, value), SetupError)
  }
  assert.throws(() => kb.create('editor', update), /already exists/)
  assert.throws(() => kb.create('editor', article), /already exists/)
  assert.throws(() => kb.revise('editor', id, 2, update), /already/)
  assert.throws(() => kb.revise('editor', id, 2, { ...article, tags: [''] }), SetupError)
  assert.throws(() => kb.recover('editor', id, 2, 2), /earlier/)
  assert.throws(() => kb.revise('editor', id, 1, article), /latest/)
  assert.throws(() => kb.publish('reviewer', id, 1), /latest/)
  assert.throws(() => kb.recover('reviewer', id, 1, 1), /latest/)
  clock.minute = 4
  assert.throws(() => kb.publish('reviewer', id, 2), /clock/)
  assert.throws(() => kb.revise('editor', id, 2, article), /clock/)
  clock.minute = NaN
  assert.throws(() => kb.rate('player', id, 1, 'helpful'), /clock/)
  assert.deepEqual(snapshot(), before)
  assert.throws(() => createKnowledgeBase([...people, people[0]], () => false, () => 0, enabled), /duplicate/)
})

test('returned views, mutable inputs and stored snapshots cannot overwrite article history', () => {
  const { kb, snapshot } = setup()
  const input = structuredClone(article)
  const id = kb.create('editor', input)
  input.tags.pop()
  kb.publish('reviewer', id, 1)
  const saved = snapshot()
  const restored = setup(saved)
  saved.articles[0].revisions[0].content.tags.pop()
  restored.kb.history('editor', id)[0].publication!.by = 'visitor'
  restored.kb.manage('editor')[0].tags.pop()
  restored.kb.published('player')[0].affectedVersions.pop()
  restored.snapshot().articles.pop()
  assert.deepEqual(restored.snapshot(), snapshot())
  assert.deepEqual(restored.kb.published('player')[0].tags, article.tags)
  assert.equal(restored.kb.create('editor', update), 2)
})

test('restore rejects malformed or contradictory revision, recovery and feedback records', () => {
  const { kb, snapshot, clock } = setup()
  const id = published(kb)
  kb.revise('editor', id, 1, update)
  clock.minute = 6
  kb.rate('player', id, 1, 'helpful')
  clock.minute = 7
  kb.publish('reviewer', id, 2)
  kb.recover('editor', id, 2, 1)
  const state = snapshot()
  assert.deepEqual(setup(JSON.parse(JSON.stringify(state))).snapshot(), state)
  function rejected(corrupt: (rows: KnowledgeState['articles'][number]['revisions']) => void) {
    const copy = snapshot()
    corrupt(copy.articles[0].revisions)
    assert.throws(() => setup(copy), /Invalid knowledge base history/)
  }
  rejected(rows => rows.splice(0))
  rejected(rows => { rows[1].revision = 1 })
  rejected(rows => { rows[0].author = '' })
  rejected(rows => { rows[1].createdAt = 3 })
  rejected(rows => { rows[1].publication!.at = 5 })
  rejected(rows => { rows[2].recoveredFrom = 2 })
  rejected(rows => { rows[2].recoveredFrom = 3 })
  rejected(rows => { rows[2].feedback = rows[0].feedback })
  rejected(rows => { rows[0].feedback[0].at = 4 })
  rejected(rows => rows[0].feedback.push(rows[0].feedback[0]))
  rejected(rows => { rows[0].publication = null })
  assert.throws(() => setup({ ...state, version: 2 }), SetupError)
  assert.throws(() => setup({ ...state, staff: ['player'] }), SetupError)
  assert.throws(() => setup({ ...state, articles: [...state.articles, ...state.articles] }), SetupError)
})

test('editing and recovering cannot duplicate another current or visible article', () => {
  const { kb } = setup()
  const first = published(kb)
  const second = kb.create('editor', update)
  assert.throws(() => kb.revise('editor', second, 1, article), /already exists/)
  kb.revise('editor', second, 1, { ...update, title: 'Alternative' })
  kb.revise('editor', first, 1, update)
  assert.throws(() => kb.recover('editor', second, 2, 1), /already exists/)
  assert.throws(() => kb.revise('editor', second, 2, article), /already exists/)
  assert.equal(kb.history('editor', second).length, 2)
})
