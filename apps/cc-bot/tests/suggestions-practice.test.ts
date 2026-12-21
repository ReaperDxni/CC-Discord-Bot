import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ModuleDisabled, parseExtensions } from '@reaperdxni/discord-core'
import { practiceSession } from '../src/practice-session.ts'

const profiles = ['helper', 'player', 'visitor', 'guest'].map(id => ({
  id, staff: id === 'helper', rank: id === 'helper' ? 1 : 2, protected: false, timedOut: false, enrolled: false,
}))
const idea = {
  title: 'Harvest reminders', description: 'Show when crops are ready.', category: 'Farming',
  problem: 'I miss ripe crops.', improvement: 'Mark them on the map.',
}

function session(source?: string, enabled = true) {
  return practiceSession('Orchard', profiles, source, undefined, { ...parseExtensions(), suggestions: enabled })
}

test('private review, revisions and publication replay with distinct author, staff and public histories', () => {
  const { suggestions, suggestionsEnabled, cases, progress } = session()
  assert.equal(suggestionsEnabled, true)
  const draft = { ...idea, title: 'Early draft' }
  const id = suggestions.submit('player', draft)
  draft.title = 'Outside change'
  assert.equal(suggestions.track('player', id).label, 'SUG-0001')
  assert.deepEqual(suggestions.mine('visitor'), [])
  assert.throws(() => suggestions.track('visitor', id), /unavailable/)
  assert.throws(() => suggestions.queue('player'), /staff/)
  suggestions.note('helper', id, 1, 'Internal discussion')
  suggestions.clarify('helper', id, 2, 'Which crops?')
  assert.equal(suggestions.queue('helper')[0].review, false)
  assert.deepEqual(suggestions.published('visitor'), [])
  assert.throws(() => suggestions.transition('helper', id, 3, 'Published', 'Ready'), /revise/)
  const pending = session(progress.serialize())
  const author = pending.suggestions.track('player', id)
  assert.equal(author.notifications.at(-1)?.message, 'Which crops?')
  assert.equal(author.input.title, 'Early draft')
  assert.doesNotMatch(JSON.stringify(author), /Internal|helper/)
  assert.throws(() => suggestions.revise('player', id, 1, idea), /latest/)
  suggestions.revise('player', id, author.revision, idea)
  assert.equal(suggestions.queue('helper')[0].review, true)
  assert.throws(() => suggestions.transition('helper', id, 3, 'Published', 'Stale'), /latest/)
  cases.advance('helper', 5)
  suggestions.transition('helper', id, 4, 'Published', 'Thanks for clarifying.')
  suggestions.respond('helper', id, 5, 'We are exploring icons.')
  suggestions.transition('helper', id, 6, 'Under Consideration', 'Review scheduled.')
  const saved = progress.serialize()
  assert.deepEqual(JSON.parse(saved).actions.map(([name, ...args]: unknown[]) => [name, args.length]), [
    ['suggestion.submit', 2], ['suggestion.note', 4], ['suggestion.clarify', 4], ['suggestion.revise', 4],
    ['clock.advance', 2], ['suggestion.transition', 5], ['suggestion.respond', 4], ['suggestion.transition', 5],
  ])
  const restored = session(saved)
  const view = restored.suggestions
  assert.deepEqual(view.history('helper', id), suggestions.history('helper', id))
  assert.throws(() => view.history('player', id), /staff/)
  assert.equal(view.track('player', id).notifications.at(-1)?.message, 'Review scheduled.')
  const [result] = view.published('visitor', { query: 'icons harvest', category: 'farming', status: 'Under Consideration' })
  assert.equal(result.id, id)
  assert.deepEqual(result.history, [{ at: 5, status: 'Published' }, { at: 5, status: 'Under Consideration' }])
  assert.doesNotMatch(JSON.stringify(result), /Early draft|helper|player|Internal|Which crops|clarifying|scheduled/)
  for (const filters of [{ query: 'Internal' }, { query: 'scheduled' }, { category: 'Pets' }, { status: 'Published' }] as const) {
    assert.deepEqual(view.published('visitor', filters), [])
  }
  assert.equal(restored.progress.serialize(), saved)
})

test('a private decline keeps its explanation available to the author and staff after replay', () => {
  const { suggestions, progress } = session()
  assert.throws(() => Reflect.apply(suggestions.submit, null, ['player', idea, 'helper']), /Invalid offline simulation/)
  const id = suggestions.submit('player', idea)
  assert.throws(() => suggestions.transition('visitor', id, 1, 'Published', 'Approved'), /staff/)
  suggestions.transition('helper', id, 1, 'Declined', 'Outside the scope of farming.')
  assert.equal(progress.count, 2)
  const view = session(progress.serialize()).suggestions
  assert.equal(view.track('player', id).notifications.at(-1)?.message, 'Outside the scope of farming.')
  assert.equal(view.manage('helper', id)[0].status, 'Declined')
  assert.deepEqual(view.published('visitor', { status: 'Declined' }), [])
  assert.throws(() => view.track('visitor', id), /unavailable/)
})

test('links and duplicate decisions reveal an original only after approval and survive replay', () => {
  const { suggestions, progress } = session()
  const original = suggestions.submit('player', idea)
  const related = suggestions.submit('visitor', idea)
  const copy = suggestions.submit('guest', idea)
  suggestions.transition('helper', related, 1, 'Published', 'Approved')
  suggestions.link('helper', related, 2, original, 1)
  suggestions.duplicate('helper', copy, 1, original, 'Already requested.', 1)
  const restored = session(progress.serialize())
  const view = restored.suggestions
  assert.equal(view.manage('helper', copy)[0].duplicateOf, original)
  assert.equal(view.track('guest', copy).duplicateOf, null)
  assert.deepEqual(view.published('visitor')[0].related, [])
  view.transition('helper', original, 1, 'Published', 'Ready')
  const after = session(restored.progress.serialize()).suggestions
  assert.deepEqual(after.published('visitor').map(item => item.id), [original, related])
  assert.deepEqual(after.published('visitor')[1].related, [original])
  assert.equal(after.track('guest', copy).duplicateOf, original)
  assert.equal(after.track('guest', copy).status, 'Duplicate')
  assert.equal(restored.progress.count, 7)
})

test('independent votes share a public revision and reject stale reversals before and after restart', () => {
  const { suggestions, progress } = session()
  const id = suggestions.submit('player', idea)
  suggestions.transition('helper', id, 1, 'Published', 'Approved')
  suggestions.vote('visitor', id, 1, 0, 'up')
  suggestions.vote('guest', id, 1, 0, 'down')
  assert.throws(() => suggestions.vote('visitor', id, 1, 0, 'down'), /latest/)
  assert.throws(() => suggestions.vote('visitor', id, 1, 1, 'up'), /already/)
  suggestions.vote('visitor', id, 1, 1, 'down')
  assert.equal(progress.count, 5)
  const restored = session(progress.serialize())
  const view = restored.suggestions
  const [item] = view.published('visitor')
  assert.deepEqual([item.upvotes, item.downvotes, item.vote, item.voteRevision], [0, 2, 'down', 2])
  assert.equal(view.published('guest')[0].voteRevision, 1)
  assert.equal(view.published('player')[0].vote, null)
  assert.equal(view.history('helper', id).length, 2)
  assert.throws(() => view.vote('visitor', id, 1, 1, 'up'), /latest/)
  view.vote('guest', id, 1, 1, 'up')
  assert.equal(view.published('guest')[0].upvotes, 1)
  view.respond('helper', id, 2, 'Please review this update.')
  assert.throws(() => view.vote('visitor', id, 1, 2, 'up'), /latest/)
  assert.equal(restored.progress.count, 7)
  assert.equal(suggestions.published('guest')[0].vote, 'down')
})

test('old and mixed saves replay while disabled, enforcing the current switch and shared timeout clock', () => {
  const legacy = practiceSession('Orchard', profiles)
  assert.equal(legacy.suggestionsEnabled, false)
  assert.throws(() => legacy.suggestions.submit('player', idea), ModuleDisabled)
  legacy.tickets.open('player', { category: 'Support', subject: 'Map', message: 'Where?' })
  const active = session(legacy.progress.serialize())
  const id = active.suggestions.submit('player', idea)
  active.suggestions.transition('helper', id, 1, 'Published', 'Approved')
  active.cases.issue('helper', 'guest', { type: 'timeout', minutes: 3, reason: 'Pause' })
  assert.throws(() => active.suggestions.vote('guest', id, 1, 0, 'up'), /timeout/)
  active.cases.advance('helper', 3)
  active.suggestions.vote('guest', id, 1, 0, 'up')
  const second = active.suggestions.submit('visitor', idea)
  const saved = active.progress.serialize()
  const disabled = session(saved, false)
  const view = disabled.suggestions
  assert.equal(disabled.suggestionsEnabled, false)
  assert.equal(view.track('visitor', second).createdAt, 3)
  assert.equal(view.published('guest')[0].vote, 'up')
  assert.deepEqual(view.history('helper', id), active.suggestions.history('helper', id))
  assert.throws(() => view.track('player', second), /unavailable/)
  for (const action of [
    () => view.submit('guest', idea),
    () => view.revise('visitor', second, 1, { ...idea, title: 'More reminders' }),
    () => view.clarify('helper', second, 1, 'When?'),
    () => view.transition('helper', second, 1, 'Declined', 'Out of scope.'),
    () => view.duplicate('helper', second, 1, id, 'Already requested.', 1),
    () => view.link('helper', second, 1, id, 1),
    () => view.note('helper', second, 1, 'Internal'),
    () => view.respond('helper', id, 2, 'Updated'),
    () => view.vote('guest', id, 1, 1, 'down'),
  ]) assert.throws(action, ModuleDisabled)
  assert.equal(disabled.progress.serialize(), saved)
  disabled.tickets.act('helper', 1, { type: 'claim' })
  const resumed = session(disabled.progress.serialize())
  assert.equal(resumed.tickets.transcript('player', 1).assigned, 'helper')
  assert.equal(resumed.suggestions.submit('guest', idea), 3)
  resumed.suggestions.vote('guest', id, 1, 1, 'down')
  assert.equal(resumed.suggestions.published('guest')[0].downvotes, 1)
})

test('replay rejects forged actors, malformed commands, timeouts and invalid revisions even when disabled', () => {
  const active = session()
  active.suggestions.submit('player', idea)
  const saved = active.progress.serialize()
  const data = JSON.parse(saved)
  const publish = ['suggestion.transition', 'helper', 1, 1, 'Published', 'Approved']
  const vote = ['suggestion.vote', 'guest', 1, 1, 0, 'up']
  const timeout = ['case.issue', 'helper', 'guest', { type: 'timeout', minutes: 1, reason: 'Pause' }]
  for (const rows of [
    [['suggestion.submit', 'unknown', idea]],
    [['suggestion.submit', 'guest', { ...idea, status: 'Published' }]],
    [['suggestion.history', 'helper', 1]],
    [['suggestion.note', 'player', 1, 1, 'Private']],
    [['suggestion.revise', 'visitor', 1, 1, idea]],
    [['suggestion.transition', 'helper', 1, 1, 'Implemented', 'Done']],
    [['suggestion.transition', 'helper', 1, 1, 'Declined', '']],
    [['suggestion.duplicate', 'helper', 1, 1, 1, 'Self']],
    [['suggestion.clarify', 'helper', 1, 1, 'Why?'], publish],
    [publish.slice(0, -1)], [[...publish, true]], [publish, publish],
    [vote], [publish, timeout, vote], [publish, vote, vote], [publish, [...vote.slice(0, -1), 'invalid']],
  ]) {
    const forged = JSON.stringify({ ...data, actions: [...data.actions, ...rows] })
    for (const enabled of [true, false]) assert.throws(() => session(forged, enabled), /Invalid offline simulation/)
  }
  assert.equal(active.progress.serialize(), saved)
})
