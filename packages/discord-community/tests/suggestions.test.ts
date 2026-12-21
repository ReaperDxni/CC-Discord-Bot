import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ModuleDisabled, parseExtensions, SetupError } from '@reaperdxni/discord-core'
import {
  createSuggestions, restoreSuggestions, suggestionInput, suggestionLabel, suggestionStatuses, suggestionTransitions,
  type SuggestionInput, type Suggestions, type SuggestionState, type SuggestionStatus, type SuggestionVote,
} from '../src/index.ts'

const people = ['moderator', 'helper', 'player', 'visitor', 'guest'].map(id => ({
  id, staff: id === 'moderator' || id === 'helper',
}))
const enabled = { ...parseExtensions(), suggestions: true }
const empty = { version: 1, events: [] }
const idea: SuggestionInput = {
  title: 'Orchard markers', description: 'Mark apple trees on the map.', problem: 'Trees are hard to find.',
  improvement: 'Add a fruit icon.', category: 'Exploration',
}
const revised = { ...idea, improvement: 'Draw a small apple beside each tree.' }

function setup(state: unknown = empty, extensions = enabled) {
  const muted = new Set<string>()
  const clock = { minute: 5 }
  const { service, snapshot } = restoreSuggestions(people, id => muted.has(id), () => clock.minute, extensions, state)
  return { suggestions: service, snapshot, muted, clock }
}

function review(service: Suggestions, id: number, status: SuggestionStatus) {
  const revision = service.manage('moderator', id)[0].revision
  if (status === 'Duplicate') service.duplicate('moderator', id, revision, 2, 'An earlier request covers this.', 1)
  else service.transition('moderator', id, revision, status, 'Author-only decision.')
}

function publish(service: Suggestions, actor = 'player', input = idea) {
  const id = service.submit(actor, input)
  review(service, id, 'Published')
  return id
}

test('private review, clarification and author revisions invalidate stale decisions under one stable ID', () => {
  const { suggestions: service, clock, snapshot } = setup()
  const id = service.submit('player', { ...idea, description: 'Old draft' })
  const first = service.track('player', id)
  assert.equal(first.label, 'SUG-0001')
  assert.equal(suggestionLabel(10000), 'SUG-10000')
  assert.equal(first.status, 'Pending Review')
  assert.equal(first.canRevise, true)
  assert.equal(service.queue('helper')[0].review, true)
  assert.deepEqual(service.published('moderator'), [])
  assert.deepEqual(service.mine('visitor'), [])
  for (const target of [id, 0, -1, 2, 1.5, NaN, '1' as unknown as number]) {
    assert.throws(() => service.track('visitor', target), /Suggestion unavailable/)
    assert.throws(() => service.revise('visitor', target, 1, revised), /Suggestion unavailable/)
    assert.throws(() => service.vote('visitor', target, 1, 0, 'up'), /Suggestion unavailable/)
  }
  clock.minute++
  service.note('helper', id, 1, 'Staff-only details.')
  assert.deepEqual(service.mine('player'), [first])
  service.clarify('moderator', id, 2, 'Private question.')
  assert.equal(service.queue('helper')[0].review, false)
  const request = service.track('player', id)
  assert.equal(request.awaitingClarification, true)
  assert.equal(request.notifications.at(-1)?.message, 'Private question.')
  assert.equal(request.revision, 2)
  assert.throws(() => service.clarify('moderator', id, 3, 'Again?'), /unavailable/)
  assert.throws(() => review(service, id, 'Published'), /revise/)
  assert.throws(() => service.revise('player', id, 1, revised), /latest/)
  assert.throws(() => service.respond('moderator', id, 3, 'A response.'), /Publish/)
  assert.equal(service.revise('player', id, 2, revised), 3)
  assert.equal(service.queue('helper')[0].review, true)
  assert.throws(() => service.transition('moderator', id, 3, 'Declined', 'Stale decision.'), /latest/)
  assert.deepEqual(service.published('visitor'), [])
  clock.minute++
  review(service, id, 'Published')
  const [published] = service.published('visitor')
  assert.equal(published.revision, 1)
  assert.deepEqual(published.input, revised)
  assert.deepEqual(published.history, [{ at: 7, status: 'Published' }])
  assert.doesNotMatch(JSON.stringify(published), /Old draft|Staff-only|Private|Author-only|moderator|player|helper|Pending/)
  assert.doesNotMatch(JSON.stringify(service.mine('player')), /Staff-only|moderator|helper/)
  assert.deepEqual(service.history('helper', id).map(row => row.type), ['submit', 'note', 'clarify', 'revise', 'transition'])
  const restored = setup(snapshot()).suggestions
  assert.deepEqual(restored.mine('player'), service.mine('player'))
  assert.deepEqual(restored.published('guest'), [published])
  assert.deepEqual(restored.history('helper', id), service.history('helper', id))
})

const paths: Record<SuggestionStatus, SuggestionStatus[]> = {
  'Pending Review': [],
  Published: ['Published'],
  'Under Consideration': ['Published', 'Under Consideration'],
  Planned: ['Published', 'Planned'],
  'In Progress': ['Published', 'Planned', 'In Progress'],
  Implemented: ['Published', 'Planned', 'In Progress', 'Implemented'],
  Declined: ['Declined'],
  Duplicate: ['Duplicate'],
}

test('all eight statuses honor the transition table and only approved suggestions ever become public', () => {
  assert.deepEqual(Object.keys(paths), [...suggestionStatuses])
  for (const from of suggestionStatuses) {
    const { suggestions, snapshot } = setup()
    const id = suggestions.submit('player', idea)
    suggestions.submit('guest', idea)
    for (const step of paths[from]) review(suggestions, id, step)
    assert.equal(suggestions.track('player', id).status, from)
    const saved = snapshot()
    for (const to of suggestionStatuses) {
      const session = setup(saved)
      const service = session.suggestions
      if (suggestionTransitions[from].includes(to)) {
        review(service, id, to)
        const restored = setup(session.snapshot()).suggestions
        const current = restored.track('player', id)
        assert.equal(current.status, to)
        assert.ok(current.notifications.at(-1)?.message)
        const rows = restored.published('visitor')
        if (to === 'Published' || paths[from].includes('Published')) {
          assert.deepEqual(rows[0].history.map(entry => entry.status), [...paths[from], to])
          assert.doesNotMatch(JSON.stringify(rows), /Author-only|earlier request/)
        } else assert.deepEqual(rows, [])
      } else {
        assert.throws(() => review(service, id, to), SetupError, from + ' to ' + to)
        assert.deepEqual(session.snapshot(), saved)
      }
    }
    const current = suggestions.track('player', id)
    if (from !== 'Pending Review') assert.throws(() => suggestions.revise('player', id, current.revision, revised), SetupError)
    assert.equal(current.canRevise, from === 'Pending Review')
  }
})

test('links reveal only approved targets and duplicate chains, missing or repeated links are rejected', () => {
  const { suggestions: service, snapshot } = setup()
  const id = publish(service)
  const original = service.submit('guest', { ...idea, title: 'Unpublished original' })
  const another = service.submit('visitor', { ...idea, title: 'Private alternative' })
  const before = service.published('guest')
  for (const target of [0, id, 4]) {
    assert.throws(() => service.link('moderator', id, 2, target, 1), SetupError)
    assert.throws(() => service.duplicate('moderator', id, 2, target, 'Same.', 1), SetupError)
  }
  service.link('moderator', id, 2, original, 1)
  service.link('moderator', id, 3, another, 1)
  assert.deepEqual(service.relatedTargets('helper', id), [])
  assert.throws(() => service.link('moderator', id, 4, another, 1), /already linked/)
  assert.deepEqual(service.published('guest'), before)
  assert.deepEqual(service.track('player', id).related, [])
  assert.deepEqual(service.manage('moderator', id)[0].related, [original, another])
  assert.deepEqual(service.duplicateTargets('helper', id).map(item => item.id), [original, another])
  service.duplicate('moderator', id, 4, original, 'Another idea covers this.', 1)
  assert.equal(service.manage('helper', id)[0].duplicateOf, original)
  assert.equal(service.track('player', id).duplicateOf, null)
  assert.equal(service.published('visitor')[0].duplicateOf, null)
  assert.deepEqual(service.duplicateTargets('helper', original), [])
  assert.throws(() => service.duplicate('moderator', original, 1, another, 'Same.', 1), SetupError)
  assert.throws(() => service.duplicate('moderator', another, 1, id, 'Same.', 5), SetupError)
  review(service, original, 'Published')
  review(service, another, 'Declined')
  const restored = setup(snapshot()).suggestions
  assert.equal(restored.track('player', id).duplicateOf, original)
  assert.equal(restored.published('guest')[0].duplicateOf, original)
  assert.deepEqual(restored.published('guest')[0].related, [])
  assert.doesNotMatch(JSON.stringify(restored.published('guest')), /Private alternative|SUG-0003/)
  const fourth = publish(restored, 'guest')
  restored.link('helper', original, 2, fourth, 2)
  assert.deepEqual(restored.published('visitor')[1].related, [fourth])
})

test('independent voters retain one changeable vote, stale clicks and terminal voting fail atomically', () => {
  const { suggestions: service, snapshot } = setup()
  const id = publish(service)
  const [initial] = service.published('visitor')
  assert.equal(initial.vote, null)
  assert.equal(initial.voteRevision, 0)
  service.vote('visitor', id, initial.revision, 0, 'up')
  service.vote('guest', id, initial.revision, 0, 'down')
  assert.equal(service.manage('helper', id)[0].revision, 2)
  service.note('helper', id, 2, 'A private note.')
  service.vote('visitor', id, initial.revision, 1, 'down')
  const saved = snapshot()
  assert.throws(() => service.vote('visitor', id, 1, 1, 'up'), /latest/)
  assert.throws(() => service.vote('visitor', id, 1, 2, 'down'), /already/)
  assert.throws(() => service.vote('visitor', id, 1, 2, 'invalid' as SuggestionVote), SetupError)
  assert.throws(() => service.vote('visitor', id, 1, -1, 'up'), /latest/)
  assert.deepEqual(snapshot(), saved)
  const restored = setup(JSON.parse(JSON.stringify(saved))).suggestions
  const [publicRow] = restored.published('player')
  assert.equal(publicRow.upvotes, 0)
  assert.equal(publicRow.downvotes, 2)
  assert.equal(publicRow.status, 'Published')
  assert.equal(publicRow.vote, null)
  assert.equal(publicRow.voteRevision, 0)
  assert.equal(restored.published('visitor')[0].voteRevision, 2)
  assert.equal(restored.published('guest')[0].voteRevision, 1)
  assert.doesNotMatch(JSON.stringify([publicRow, restored.history('moderator', id), restored.manage('helper'),
    restored.track('player', id)]), /visitor|guest|choice/)
  restored.vote('visitor', id, 1, 2, 'up')
  assert.throws(() => restored.vote('visitor', id, 1, 1, 'down'), /latest/)
  assert.equal(restored.published('visitor')[0].vote, 'up')
  assert.equal(restored.manage('helper')[0].upvotes, 1)
  assert.equal(restored.manage('helper')[0].downvotes, 1)
  restored.respond('helper', id, 3, 'Thanks for your feedback.')
  assert.throws(() => restored.vote('guest', id, 1, 1, 'up'), /latest/)
  review(restored, id, 'Under Consideration')
  assert.throws(() => restored.vote('guest', id, 2, 1, 'up'), /latest/)
  restored.vote('guest', id, 3, 1, 'up')
  review(restored, id, 'Declined')
  assert.equal(restored.published('guest')[0].canVote, false)
  assert.throws(() => restored.vote('guest', id, 4, 2, 'down'), /closed/)
  assert.equal(restored.published('visitor')[0].upvotes, 2)
  assert.deepEqual(restored.history('moderator', id).map(event => event.revision), [1, 2, 3, 4, 5, 6])
})

test('published search combines normalized terms, category and status without indexing private history', () => {
  const { suggestions: service } = setup()
  const id = publish(service)
  publish(service, 'guest', { ...idea, category: 'Orchard' })
  publish(service, 'player', { ...idea, title: 'Apple labels', category: undefined })
  service.submit('visitor', { ...idea, title: 'Hidden idea' })
  service.note('helper', id, 2, 'Hidden note')
  service.respond('helper', id, 3, 'Try the minimap.')
  review(service, id, 'Planned')
  const all = service.published('visitor')
  assert.deepEqual(all.map(row => row.id), [1, 2, 3])
  assert.deepEqual(all[0].responses, [{ at: 5, message: 'Try the minimap.' }])
  assert.deepEqual(service.published('visitor', { query: '  ＡＰＰＬＥ  hard  icon  ' }), all)
  assert.deepEqual(service.published('visitor', { query: 'minimap', status: 'Planned', category: 'EXPLORATION' }), [all[0]])
  assert.deepEqual(service.published('visitor', { query: 'SUG-0002' }), [all[1]])
  assert.deepEqual(service.published('visitor', { status: 'Published', category: 'orchard' }), [all[1]])
  assert.deepEqual(service.published('visitor', { status: 'Pending Review' }), [])
  for (const query of ['Hidden', 'Author-only', 'moderator', 'guest', 'SUG-0004']) {
    assert.deepEqual(service.published('visitor', { query }), [])
  }
  assert.throws(() => service.published('visitor', { query: 'x'.repeat(201) }), SetupError)
  assert.throws(() => service.published('visitor', { status: 'Invalid' as SuggestionStatus }), SetupError)
})

test('current staff permissions, timeouts and extension gate protect reads and writes across restarts', () => {
  const { suggestions: service, snapshot, muted } = setup()
  const id = publish(service)
  const pending = service.submit('guest', revised)
  const saved = snapshot()
  muted.add('player')
  muted.add('helper')
  for (const actor of ['player', 'helper', 'absent']) {
    assert.throws(() => service.submit(actor, revised), SetupError)
    assert.throws(() => service.vote(actor, id, 1, 0, 'up'), SetupError)
  }
  for (const actor of ['guest', 'player', 'absent', 'helper']) {
    assert.throws(() => service.manage(actor), SetupError)
    assert.throws(() => service.queue(actor), SetupError)
    assert.throws(() => service.history(actor, pending), SetupError)
    assert.throws(() => service.relatedTargets(actor, id), SetupError)
    assert.throws(() => service.duplicateTargets(actor, pending), SetupError)
    assert.throws(() => service.note(actor, id, 2, 'Secret'), SetupError)
    assert.throws(() => service.clarify(actor, pending, 1, 'Which map?'), SetupError)
    assert.throws(() => service.link(actor, id, 2, pending, 1), SetupError)
    assert.throws(() => service.respond(actor, id, 2, 'Thanks'), SetupError)
    assert.throws(() => service.duplicate(actor, pending, 1, id, 'Same.', 1), SetupError)
    assert.throws(() => service.transition(actor, pending, 1, 'Published', 'Approved.'), SetupError)
  }
  assert.throws(() => service.mine('absent'), /Unknown/)
  assert.throws(() => service.published('absent'), /Unknown/)
  muted.add('guest')
  assert.throws(() => service.revise('guest', pending, 1, idea), /timeout/)
  assert.equal(service.track('guest', pending).status, 'Pending Review')
  assert.deepEqual(snapshot(), saved)
  const disabled = setup(saved, parseExtensions())
  const readOnly = disabled.suggestions
  assert.deepEqual(readOnly.published('visitor'), service.published('visitor'))
  assert.deepEqual(readOnly.mine('guest'), service.mine('guest'))
  assert.deepEqual(readOnly.history('moderator', id), service.history('moderator', id))
  assert.deepEqual(readOnly.manage('moderator'), service.manage('moderator'))
  assert.throws(() => readOnly.track('visitor', pending), /unavailable/)
  assert.throws(() => readOnly.history('visitor', pending), /staff/)
  assert.throws(() => readOnly.submit('visitor', idea), ModuleDisabled)
  assert.throws(() => readOnly.revise('guest', pending, 1, idea), ModuleDisabled)
  assert.throws(() => readOnly.vote('visitor', id, 1, 0, 'up'), ModuleDisabled)
  assert.throws(() => readOnly.note('helper', id, 2, 'Secret'), ModuleDisabled)
  assert.throws(() => readOnly.clarify('helper', pending, 1, 'Details?'), ModuleDisabled)
  assert.throws(() => readOnly.respond('helper', id, 2, 'Thanks'), ModuleDisabled)
  assert.throws(() => readOnly.link('helper', pending, 1, id, 1), ModuleDisabled)
  assert.throws(() => readOnly.duplicate('helper', pending, 1, id, 'Same.', 1), ModuleDisabled)
  assert.throws(() => review(readOnly, pending, 'Published'), ModuleDisabled)
  assert.deepEqual(disabled.snapshot(), saved)
  const roster = people.filter(row => row.id !== 'helper').map(row => ({ ...row, staff: false }))
  const changed = restoreSuggestions(roster, () => false, () => 6, enabled, saved).service
  assert.throws(() => changed.history('moderator', id), /staff/)
  assert.throws(() => changed.manage('helper'), /Unknown/)
  assert.deepEqual(changed.mine('moderator'), [])
  assert.throws(() => createSuggestions(people, () => false, () => 1).submit('guest', idea), ModuleDisabled)
})

test('validation rejects retries, malformed content, missing reasons and unsafe IDs without appending events', () => {
  const { suggestions: service, snapshot, clock } = setup()
  const id = service.submit('player', idea)
  service.revise('player', id, 1, revised)
  const second = publish(service, 'guest')
  const saved = snapshot()
  assert.throws(() => service.submit('player', { ...idea, title: ' ORCHARD   MARKERS ' }), /SUG-0001/)
  assert.throws(() => service.submit('player', revised), /already/)
  assert.throws(() => service.revise('player', id, 2, revised), /already/)
  assert.throws(() => service.transition('helper', id, 2, 'Duplicate', 'Already exists.'), SetupError)
  assert.throws(() => service.note('helper', id, 2, ' '), SetupError)
  for (const message of [' ', '\u200b', 'x'.repeat(1001), 'SUG-0001', 'sug #1', 'ＳＵＧ－１', 'SUG\u200b-1']) {
    assert.throws(() => service.clarify('helper', id, 2, message), SetupError)
    assert.throws(() => service.transition('helper', id, 2, 'Declined', message), SetupError)
    assert.throws(() => service.duplicate('helper', id, 2, second, message, 1), SetupError)
    assert.throws(() => service.respond('helper', second, 2, message), SetupError)
  }
  for (const change of [
    { title: '' }, { title: 'x'.repeat(121) }, { title: 'Two\nlines' }, { title: 'SUG-0001' },
    { description: 'x'.repeat(2001) }, { description: '\u202eInvalid' }, { problem: ' ' }, { improvement: '' },
    { category: '\u0000' }, { category: 'x'.repeat(61) }, { staff: true },
  ]) assert.throws(() => service.submit('visitor', { ...idea, ...change }), SetupError)
  for (const time of [4, -1, 1.5, NaN, Infinity]) {
    clock.minute = time
    assert.throws(() => service.submit('visitor', idea), /clock/)
    assert.throws(() => service.note('helper', id, 2, 'Secret'), /clock/)
  }
  assert.deepEqual(snapshot(), saved)
  assert.throws(() => createSuggestions([...people, people[0]], () => false, () => 1), /duplicate/)
  assert.throws(() => createSuggestions([{ id: '', staff: false }], () => false, () => 1), SetupError)
  assert.throws(() => suggestionLabel(-1), /unavailable/)
  assert.equal(setup(saved).suggestions.submit('visitor', idea), 3)
})

test('storage replay checks chronology, ownership, approval, vote versions and links without disclosing raw values', () => {
  const { suggestions: service, snapshot, clock } = setup()
  const id = service.submit('player', idea)
  clock.minute++
  service.clarify('helper', id, 1, 'Details?')
  service.revise('player', id, 2, revised)
  review(service, id, 'Published')
  service.vote('guest', id, 1, 0, 'down')
  service.vote('guest', id, 1, 1, 'up')
  const other = service.submit('visitor', idea)
  service.link('moderator', id, 4, other, 1)
  service.duplicate('helper', other, 1, id, 'Same.', 5)
  const saved = snapshot()
  const rejected = (index: number, patch: object) => {
    const copy = snapshot()
    Object.assign(copy.events[index], patch)
    assert.throws(() => setup(copy), { message: 'Invalid suggestion history.' })
  }
  rejected(0, { id: 2 })
  rejected(0, { actor: 'bad id' })
  rejected(0, { staff: true })
  rejected(1, { at: 4 })
  rejected(1, { type: 'erase' })
  rejected(2, { actor: 'visitor' })
  rejected(2, { input: idea })
  rejected(2, { revision: 4 })
  rejected(3, { status: 'Implemented' })
  rejected(3, { status: 'Declined' })
  rejected(4, { choice: 'invalid' })
  rejected(4, { publicRevision: 2 })
  rejected(4, { voteRevision: 2 })
  rejected(5, { actor: 'visitor' })
  rejected(5, { choice: 'down' })
  rejected(5, { revision: 5 })
  rejected(6, { actor: 'player' })
  rejected(7, { target: id })
  rejected(8, { target: 3 })
  assert.throws(() => setup({ ...saved, version: 2 }), SetupError)
  assert.throws(() => setup({ ...saved, extra: true }), SetupError)
  assert.deepEqual(setup(saved).snapshot(), saved)
})

test('views and snapshots are isolated from caller mutations', () => {
  const { suggestions: service, snapshot } = setup()
  const input = suggestionInput.parse(idea)
  const id = publish(service, 'player', input)
  input.title = 'Changed'
  service.respond('helper', id, 2, 'A response.')
  const saved = JSON.parse(JSON.stringify(snapshot())) as SuggestionState
  const restored = setup(saved)
  saved.events.pop()
  const views = restored.suggestions
  views.mine('player')[0].notifications.pop()
  views.track('player', id).input.title = 'Changed'
  views.manage('helper')[0].related.push(id)
  views.history('helper', id).pop()
  views.published('visitor')[0].responses[0].message = 'Changed'
  views.published('visitor')[0].history.pop()
  restored.snapshot().events.pop()
  assert.deepEqual(restored.snapshot(), snapshot())
  assert.deepEqual(views.manage('moderator'), service.manage('moderator'))
  assert.deepEqual(views.mine('player'), service.mine('player'))
  assert.deepEqual(views.published('visitor'), service.published('visitor'))
  assert.deepEqual(views.track('player', id).input, idea)
})

test('linking and duplicate decisions require the reviewed target revision', () => {
  const { suggestions: service, snapshot } = setup()
  const id = service.submit('player', idea)
  const target = service.submit('guest', idea)
  const [original] = service.duplicateTargets('helper', id)
  const [related] = service.relatedTargets('helper', id)
  service.revise('guest', target, 1, revised)
  const before = snapshot()
  assert.throws(() => service.duplicate('helper', id, 1, target, 'Same.', original.revision), /latest target/)
  assert.throws(() => service.link('helper', id, 1, target, related.revision), /latest target/)
  assert.deepEqual(snapshot(), before)
  const [current] = service.duplicateTargets('helper', id)
  service.duplicate('helper', id, 1, target, 'Same.', current.revision)
  assert.equal(setup(snapshot()).suggestions.track('player', id).status, 'Duplicate')
})
