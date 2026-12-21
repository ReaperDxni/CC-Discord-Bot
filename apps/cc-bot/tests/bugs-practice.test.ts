import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseExtensions } from '@reaperdxni/discord-core'
import { bugInput } from '@reaperdxni/discord-community'
import { restoreBugDecision } from '../src/designer/bugs.ts'
import { practiceSession } from '../src/practice-session.ts'

const profiles = ['helper', 'player', 'visitor'].map(id => ({
  id, staff: id === 'helper', rank: id === 'helper' ? 1 : 2, protected: false, timedOut: false, enrolled: false,
}))

function pending() {
  const { bugs, progress } = practiceSession('Orchard', profiles, undefined, undefined, { ...parseExtensions(), bugs: true })
  const input = bugInput.parse({ title: 'Blank orchard map' })
  const original = bugs.submit('player', input)
  const copy = bugs.submit('visitor', input)
  const targets = () => bugs.duplicateTargets('helper', copy)
  const [selected] = targets()
  const draft = {
    status: { value: 'Duplicate', selectedIndex: 3 },
    target: { value: String(selected.id), selectedIndex: 1 },
    explanations: { Duplicate: { value: 'Already under review.' }, Confirmed: { value: 'Reproduced.' } },
    reviewed: { value: '1' },
    targetRevision: { value: String(selected.revision) },
  }
  return { bugs, progress, original, copy, draft, targets }
}

test('a revised original clears a pending duplicate decision even at the same clock minute', () => {
  const { bugs, progress, original, copy, draft, targets } = pending()
  bugs.revise('player', original, 1, bugInput.parse({ title: 'Blank orchard map', steps: 'Press M twice' }))
  const before = progress.serialize()
  assert.match(restoreBugDecision(draft, 1, targets())!, /original report changed/)
  assert.equal(draft.status.selectedIndex, 0)
  assert.equal(draft.target.selectedIndex, 0)
  assert.equal(draft.targetRevision.value, '')
  assert.equal(draft.explanations.Duplicate.value, '')
  assert.equal(progress.serialize(), before)
  assert.equal(bugs.track('visitor', copy).status, 'Submitted')
  assert.throws(() => bugs.duplicateTargets('visitor', copy), /staff/)
})

test('an unavailable original cannot fall back to another report with the same revision', () => {
  const { bugs, original, draft, targets } = pending()
  bugs.submit('player', bugInput.parse({ title: 'Map zoom resets' }))
  bugs.transition('helper', original, 1, 'Rejected', 'Expected behavior.')
  // A select with no matching restored option has no selection.
  draft.target = { value: '', selectedIndex: -1 }
  assert.equal(targets().length, 1)
  assert.match(restoreBugDecision(draft, 1, targets())!, /no longer available/)
  assert.equal(draft.status.selectedIndex, 0)
  assert.equal(draft.explanations.Duplicate.value, '')
})

test('unchanged reviews and unrelated decisions survive, while a resubmitted source clears the draft', () => {
  const { bugs, original, copy, draft, targets } = pending()
  bugs.note('helper', copy, 1, 'Internal review')
  const saved = structuredClone(draft)
  assert.equal(restoreBugDecision(draft, 1, targets()), undefined)
  assert.deepEqual(draft, saved)
  draft.status = { value: 'Confirmed', selectedIndex: 2 }
  bugs.note('helper', original, 1, 'Internal review')
  assert.equal(restoreBugDecision(draft, 1, targets()), undefined)
  assert.equal(draft.explanations.Duplicate.value, saved.explanations.Duplicate.value)
  bugs.revise('visitor', copy, 1, bugInput.parse({ title: 'Map missing after loading' }))
  assert.match(restoreBugDecision(draft, 3, targets())!, /Report updated/)
  assert.equal(draft.reviewed.value, '3')
  assert.equal(draft.explanations.Duplicate.value, '')
  assert.equal(draft.explanations.Confirmed.value, '')
})

for (const state of ['changed', 'unchanged', 'unavailable'] as const) {
  test('switching back to Duplicate preserves Confirmed when the original is ' + state, () => {
    const { bugs, original, draft, targets, progress } = pending()
    const selected = draft.status
    draft.status = { value: 'Confirmed', selectedIndex: 2 }
    if (state === 'changed') {
      bugs.revise('player', original, 1, bugInput.parse({ title: 'Blank orchard map', steps: 'Press M twice' }))
    } else if (state === 'unavailable') {
      bugs.submit('player', bugInput.parse({ title: 'Missing trail marker' }))
      bugs.transition('helper', original, 1, 'Rejected', 'Expected behavior.')
      // Another input can save a missing option as the empty placeholder.
      draft.target = { value: '', selectedIndex: 0 }
    }
    const saved = progress.serialize()
    assert.equal(restoreBugDecision(draft, 1, targets()), undefined)
    assert.equal(draft.explanations.Confirmed.value, 'Reproduced.')
    draft.status = selected
    const notice = restoreBugDecision(draft, 1, targets(), 'switch')
    if (state === 'unchanged') {
      assert.equal(notice, undefined)
      assert.equal(draft.target.value, String(original))
      assert.equal(draft.targetRevision.value, '1')
      assert.equal(draft.explanations.Duplicate.value, 'Already under review.')
    } else {
      assert.match(notice!, state === 'changed' ? /original report changed/ : /no longer available/)
      assert.equal(draft.target.selectedIndex, 0)
      assert.equal(draft.targetRevision.value, '')
      assert.equal(draft.explanations.Duplicate.value, '')
    }
    assert.equal(draft.status.selectedIndex, 3)
    assert.equal(draft.explanations.Confirmed.value, 'Reproduced.')
    assert.equal(progress.serialize(), saved)
  })
}

test('a disabled Duplicate option drops its stale draft without resetting the selected status', () => {
  const { bugs, original, draft, targets } = pending()
  draft.status = { value: 'Confirmed', selectedIndex: 2 }
  bugs.transition('helper', original, 1, 'Rejected', 'Expected behavior.')
  assert.match(restoreBugDecision(draft, 1, targets())!, /no longer available/)
  assert.equal(draft.status.selectedIndex, 2)
  assert.equal(draft.explanations.Confirmed.value, 'Reproduced.')
  assert.equal(draft.explanations.Duplicate.value, '')
  assert.equal(draft.targetRevision.value, '')
})

test('only historical replay accepts a five-argument duplicate decision', () => {
  const { bugs, progress, original, copy } = pending()
  bugs.revise('player', original, 1, bugInput.parse({ title: 'Blank orchard after loading' }))
  const args = ['helper', copy, 1, original, 'Already under review.'] as const
  const before = progress.serialize()
  assert.throws(() => Reflect.apply(bugs.duplicate, bugs, args), /Invalid offline simulation/)
  assert.throws(() => bugs.duplicate(...args, 1), /latest target/)
  assert.equal(progress.serialize(), before)
  bugs.duplicate(...args, 2)
  bugs.note('helper', original, 2, 'Reviewed later')
  const saved = progress.serialize()
  const reload = (source: string) => practiceSession('Orchard', profiles, source)
  assert.equal(reload(saved).progress.serialize(), saved)
  const data = JSON.parse(saved)
  const decision = data.actions[3]
  assert.deepEqual(decision, ['bug.duplicate', ...args, 2])
  decision[6] = 1
  assert.throws(() => reload(JSON.stringify(data)), /Invalid offline simulation/)
  decision.pop()
  const restored = reload(JSON.stringify(data))
  assert.equal(restored.progress.serialize(), JSON.stringify(data))
  assert.equal(restored.bugs.track('visitor', copy).status, 'Duplicate')
  assert.equal(restored.bugsEnabled, false)
  decision[1] = 'visitor'
  assert.throws(() => reload(JSON.stringify(data)), /Invalid offline simulation/)
})
