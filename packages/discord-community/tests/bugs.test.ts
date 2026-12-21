import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ModuleDisabled, parseExtensions, SetupError } from '@reaperdxni/discord-core'
import { createKnowledgeBase, type KnowledgeInput } from '../src/knowledge.ts'
import { bugInput, type BugInput } from '../src/bug-triage.ts'
import {
  bugLabel, bugStatuses, bugTransitions, createBugReports, restoreBugReports,
  type BugOptions, type BugPriority, type BugReports, type BugState, type BugStatus,
} from '../src/bugs.ts'

const people = ['staff', 'helper', 'player', 'visitor', 'member'].map(id => ({
  id, staff: id === 'staff' || id === 'helper',
}))
const enabled = { ...parseExtensions(), bugs: true, knowledgeBase: true }
const map: BugInput = {
  title: 'Blank map', description: 'Map blank at dawn', version: '1.2', platform: 'PC',
  steps: 'Press M', expected: 'Map', actual: 'Blank', frequency: 'Always', evidence: ['Image A'],
}
const urgent = bugInput.parse({ actual: 'Save corrupted' })
const empty = { version: 1, events: [] }

function setup(state: unknown = empty, extensions = enabled, options: BugOptions = {}) {
  const muted = new Set<string>()
  const clock = { minute: 5 }
  const { service, snapshot } = restoreBugReports(people, id => muted.has(id), () => clock.minute, extensions, state, options)
  return { bugs: service, snapshot, muted, clock }
}

function review(bugs: BugReports, id: number, status: BugStatus) {
  const revision = bugs.history('staff', id).length
  if (status === 'Duplicate') bugs.duplicate('staff', id, revision, 2, 'The same issue is under review.', 1)
  else bugs.transition('staff', id, revision, status, 'Review result for the player.')
}

test('stable labels, revisions and notifications keep private staff changes invisible', () => {
  const { bugs, clock } = setup()
  const id = bugs.submit('player', bugInput.parse({ title: 'Map broken' }))
  const first = bugs.track('player', id)
  assert.equal(first.label, 'BUG-0001')
  assert.equal(bugLabel(10000), 'BUG-10000')
  assert.equal(first.status, 'Submitted')
  assert.equal(first.assessment.ready, false)
  assert.equal(first.canRevise, true)
  clock.minute++
  bugs.assign('staff', id, 1, 'helper')
  bugs.prioritize('helper', id, 2, 'High')
  bugs.note('helper', id, 3, 'Private observations')
  assert.deepEqual(bugs.mine('player'), [first])
  bugs.transition('staff', id, 4, 'Needs Information', 'Which key opens the map?')
  const request = bugs.track('player', id)
  assert.equal(request.revision, 2)
  assert.equal(request.notifications.at(-1)?.message, 'Which key opens the map?')
  assert.equal(bugs.revise('player', id, 2, map), 3)
  const updated = bugs.track('player', id)
  assert.equal(updated.label, first.label)
  assert.equal(updated.assessment.ready, true)
  assert.equal(updated.status, 'Submitted')
  assert.equal(bugs.mine('player').length, 1)
  assert.deepEqual(updated.notifications.map(item => item.status), ['Submitted', 'Needs Information', 'Submitted'])
  const [staff] = bugs.manage('helper')
  assert.equal(staff.revision, 6)
  assert.equal(staff.priority, 'High')
  assert.equal(staff.assignee, 'helper')
  assert.equal(staff.review, true)
  assert.doesNotMatch(JSON.stringify(updated), /Private|helper|staff|assignee|priority|duplicateOf|confirmations/)
  assert.deepEqual(bugs.history('helper', id).map(row => row.type), ['submit', 'assign', 'prioritize', 'note', 'transition', 'revise'])
  bugs.assign('staff', id, 6, null)
  assert.equal(bugs.manage('staff')[0].assignee, null)
  assert.equal(bugs.submit('visitor', map), 2)
})

const paths: Record<BugStatus, BugStatus[]> = {
  Submitted: [],
  'Needs Information': ['Needs Information'],
  'Ready for Review': ['Ready for Review'],
  Confirmed: ['Confirmed'],
  Investigating: ['Confirmed', 'Investigating'],
  Fixed: ['Confirmed', 'Investigating', 'Fixed'],
  Duplicate: ['Duplicate'],
  'Unable to Reproduce': ['Unable to Reproduce'],
  Rejected: ['Rejected'],
  Closed: ['Confirmed', 'Fixed', 'Closed'],
}

test('all ten statuses permit only declared transitions and preserve reasoned resolution history', () => {
  assert.deepEqual(Object.keys(paths), [...bugStatuses])
  for (const from of bugStatuses) {
    const { bugs, snapshot } = setup()
    const id = bugs.submit('player', map)
    bugs.submit('visitor', map)
    for (const step of paths[from]) review(bugs, id, step)
    assert.equal(bugs.track('player', id).status, from)
    const saved = snapshot()
    for (const to of bugStatuses) {
      const session = setup(saved)
      if (bugTransitions[from].includes(to)) {
        review(session.bugs, id, to)
        const result = session.bugs.track('player', id)
        assert.equal(result.status, to)
        assert.equal(result.notifications.at(-1)?.status, to)
        assert.ok(result.notifications.at(-1)?.message)
        assert.deepEqual(setup(session.snapshot()).bugs.track('player', id), result)
      } else {
        assert.throws(() => review(session.bugs, id, to), SetupError, from + ' to ' + to)
        assert.deepEqual(session.snapshot(), saved)
      }
    }
    const current = bugs.track('player', id)
    if (['Submitted', 'Ready for Review', 'Needs Information'].includes(from)) {
      bugs.revise('player', id, current.revision, urgent)
      assert.equal(bugs.track('player', id).status, 'Submitted')
    } else assert.throws(() => bugs.revise('player', id, current.revision, urgent), SetupError)
  }
})

test('urgent queues include incomplete loss and crash reports and exclude denials after replay', () => {
  const { bugs, snapshot } = setup()
  for (const title of [
    'My progress resets every time', 'Game is deleting my saves', 'Select No. Crashes instantly.',
    'No crash', 'No data loss. No save corruption.',
  ]) bugs.submit('player', bugInput.parse({ title }))
  bugs.submit('player', bugInput.parse({ steps: 'Choose No', expected: 'No crash', actual: 'Crashes' }))
  for (const service of [bugs, setup(snapshot()).bugs]) {
    assert.deepEqual(service.queue('staff').filter(row => row.urgent).map(row => row.id), [1, 2, 3, 6])
    assert.deepEqual(service.manage('staff').filter(row => row.assessment.urgent).map(row => row.id), [1, 2, 3, 6])
  }
})

test('critical history stays visible after edits, reassignment, priority changes and restart until resolution', () => {
  const { bugs, snapshot } = setup()
  const id = bugs.submit('player', urgent)
  assert.equal(bugs.manage('staff')[0].urgent, true)
  review(bugs, id, 'Needs Information')
  assert.equal(bugs.manage('staff')[0].urgent, true)
  bugs.revise('player', id, 2, map)
  bugs.prioritize('staff', id, 3, 'Low')
  bugs.assign('staff', id, 4, 'helper')
  const restored = setup(snapshot()).bugs
  const [item] = restored.manage('staff')
  assert.equal(item.assessment.urgent, false)
  assert.equal(item.urgent, true)
  assert.match(item.assessment.reasons.join(' '), /earlier revision/)
  assert.equal(item.review, true)
  review(restored, id, 'Confirmed')
  assert.equal(restored.manage('staff')[0].review, false)
  assert.equal(restored.manage('staff')[0].urgent, true)
  review(restored, id, 'Fixed')
  assert.equal(restored.manage('staff')[0].urgent, false)
  const other = restored.submit('visitor', map)
  restored.prioritize('staff', other, 1, 'Urgent')
  assert.equal(restored.manage('staff')[1].urgent, true)
  const custom = setup(empty, enabled, { criteria: { urgentTerms: ['Blank map'] } }).bugs
  custom.submit('player', map)
  assert.equal(custom.manage('helper')[0].urgent, true)
  assert.throws(() => setup(empty, enabled, { criteria: { readyQuality: 0 } }), SetupError)
})

test('IDs, similarity, confirmations and duplicate links disclose no private record or participant', () => {
  const { bugs, snapshot } = setup()
  const original = bugs.submit('player', { ...map, evidence: ['Secret screenshot'] })
  const before = bugs.track('player', original)
  const copy = bugs.submit('visitor', map)
  const third = bugs.submit('member', map)
  assert.deepEqual(bugs.track('player', original), before)
  assert.deepEqual(bugs.mine('helper'), [])
  assert.deepEqual(bugs.manage('staff')[1].assessment.duplicates.map(row => row.id), [original, third])
  for (const id of [original, 0, 999, 1.5, NaN, '1' as unknown as number]) {
    assert.throws(() => bugs.track('visitor', id), /^SetupError: Report unavailable\.$|^Error: Report unavailable\.$/)
    assert.throws(() => bugs.revise('visitor', id, 99, map), /Report unavailable/)
    assert.throws(() => bugs.confirm('visitor', id, 99), /Report unavailable/)
  }
  assert.throws(() => bugs.confirm('visitor', copy, 1), SetupError)
  for (const id of [copy, 100, -1]) assert.throws(() => bugs.duplicate('helper', copy, 1, id, 'Same issue.', 1), SetupError)
  for (const reason of ['See BUG-0001', 'Bug #1', 'ＢＵＧ－１', 'Bug\u200b-1']) {
    assert.throws(() => bugs.duplicate('staff', copy, 1, original, reason, 1), SetupError)
  }
  bugs.duplicate('staff', copy, 1, original, 'The issue is already under review.', 1)
  assert.throws(() => bugs.duplicate('staff', third, 1, copy, 'Same issue.', 2), SetupError)
  assert.throws(() => bugs.duplicate('staff', original, 1, third, 'Same issue.', 1), SetupError)
  bugs.duplicate('staff', third, 1, original, 'Same issue.', 1)
  assert.equal(bugs.track('visitor', copy).canConfirm, true)
  bugs.confirm('visitor', copy, 2)
  bugs.confirm('member', third, 2)
  assert.equal(bugs.track('visitor', copy).canConfirm, false)
  assert.throws(() => bugs.confirm('visitor', copy, 3), SetupError)
  assert.throws(() => bugs.confirm('member', third, 2), /latest/)
  assert.deepEqual(bugs.track('player', original), before)
  const visible = JSON.stringify(bugs.mine('visitor'))
  assert.doesNotMatch(visible, /BUG-0001|Secret|staff|player|member|duplicates|duplicateOf|target|confirmations/)
  assert.deepEqual(bugs.manage('helper')[0].confirmations, ['visitor', 'member'])
  assert.equal(bugs.manage('helper')[1].duplicateOf, original)
  const other = bugs.submit('visitor', { ...map, version: '2.0' })
  assert.throws(() => bugs.duplicate('staff', other, 1, original, 'Already known.', 1), SetupError)
  assert.throws(() => bugs.duplicateTargets('visitor', other), /staff/)
  assert.deepEqual(bugs.duplicateTargets('staff', other), [])
  assert.deepEqual(bugs.duplicateTargets('staff', original), [])
  const own = bugs.submit('visitor', urgent)
  assert.deepEqual(bugs.duplicateTargets('staff', other).map(row => row.id), [own])
  bugs.duplicate('staff', other, 1, own, 'Same issue.', 1)
  assert.equal(bugs.track('visitor', other).canConfirm, false)
  assert.throws(() => bugs.confirm('visitor', other, 2), SetupError)
  const recovered = setup(snapshot()).bugs
  assert.deepEqual(recovered.manage('staff'), bugs.manage('staff'))
})

test('duplicate decisions require both reviewed revisions without exposing private target changes', () => {
  const { bugs, snapshot } = setup()
  const original = bugs.submit('player', map)
  const copy = bugs.submit('visitor', map)
  const [reviewed] = bugs.duplicateTargets('helper', copy)
  assert.deepEqual(reviewed, { id: original, label: 'BUG-0001', title: map.title, revision: 1 })
  bugs.revise('player', original, 1, { ...map, actual: 'Blank for a minute' })
  const [edited] = bugs.duplicateTargets('helper', copy)
  assert.equal(edited.revision, 2)
  const owner = bugs.track('player', original)
  bugs.note('staff', original, 2, 'Private details')
  bugs.assign('staff', copy, 1, 'helper')
  const [current] = bugs.duplicateTargets('helper', copy)
  assert.equal(current.revision, 3)
  const before = snapshot()
  const reporter = bugs.track('visitor', copy)
  for (const actor of ['player', 'visitor']) {
    assert.throws(() => bugs.duplicateTargets(actor, copy), /staff/)
    assert.throws(() => bugs.duplicate(actor, copy, 2, original, 'Same.', reviewed.revision), /staff/)
  }
  for (const stale of [reviewed, edited]) {
    assert.throws(() => bugs.duplicate('helper', copy, 2, original, 'Same.', stale.revision), /latest target/)
  }
  assert.throws(() => Reflect.apply(bugs.duplicate, bugs, ['helper', copy, 2, original, 'Same.']), /latest target/)
  assert.throws(() => bugs.duplicate('helper', copy, 1, original, 'Same.', current.revision), /latest report/)
  assert.deepEqual(snapshot(), before)
  assert.deepEqual(bugs.track('visitor', copy), reporter)
  assert.equal(bugs.manage('staff', copy)[0].duplicateOf, null)

  bugs.duplicate('helper', copy, 2, original, 'Same.', current.revision)
  assert.deepEqual(bugs.track('player', original), owner)
  assert.doesNotMatch(JSON.stringify(bugs.track('visitor', copy)), /target|BUG-0001|Private details/)
  const restored = setup(snapshot()).bugs
  assert.equal(restored.manage('staff', copy)[0].duplicateOf, original)
  assert.equal(restored.track('visitor', copy).notifications.length, reporter.notifications.length + 1)
})

test('only published revisions link to confirmed bugs and later drafts stay private', () => {
  const kb = createKnowledgeBase(people, () => false, () => 1, enabled)
  const article: KnowledgeInput = {
    title: 'Blank map', body: 'Open the journal.', category: 'Exploration',
    kind: 'Known bug', affectedVersions: ['1.2'], tags: [],
  }
  const link = kb.create('helper', article)
  const { bugs, snapshot } = setup(empty, enabled, { published: kb.published })
  const id = bugs.submit('player', map)
  assert.deepEqual(bugs.track('player', id).assessment.knownIssues, [])
  assert.throws(() => bugs.linkArticle('helper', id, 1, link, 1), /unavailable/)
  kb.publish('staff', link, 1)
  assert.throws(() => bugs.linkArticle('helper', id, 1, link, 1), /Confirm/)
  review(bugs, id, 'Confirmed')
  assert.throws(() => bugs.linkArticle('player', id, 2, link, 1), /staff/)
  assert.throws(() => bugs.linkArticle('helper', id, 2, 99, 1), /unavailable/)
  bugs.linkArticle('helper', id, 2, link, 1)
  assert.throws(() => bugs.linkArticle('helper', id, 3, link, 1), /already/)
  const linked = bugs.track('player', id)
  assert.equal(linked.assessment.knownIssues[0].id, link)
  assert.deepEqual(linked.articles, [{ id: link, revision: 1 }])
  kb.revise('helper', link, 1, { ...article, body: 'Confidential draft' })
  assert.deepEqual(bugs.track('player', id), linked)
  assert.throws(() => bugs.linkArticle('staff', id, 3, link, 2), /unavailable/)
  kb.publish('helper', link, 2)
  assert.deepEqual(bugs.track('player', id).articles, [])
  assert.throws(() => bugs.linkArticle('staff', id, 3, link, 1), /unavailable/)
  bugs.linkArticle('helper', id, 3, link, 2)
  assert.deepEqual(bugs.track('player', id).articles, [{ id: link, revision: 2 }])
  assert.deepEqual(setup(snapshot()).bugs.track('player', id).articles, [])
  assert.doesNotMatch(JSON.stringify(kb.published('visitor')), /BUG-|player|Image A/)
})

test('authority comes from the current roster, with timeouts and disabled writes enforced', () => {
  const { bugs, snapshot, muted } = setup()
  const id = bugs.submit('player', map)
  const saved = snapshot()
  muted.add('player')
  muted.add('helper')
  for (const actor of ['player', 'helper', 'absent']) {
    assert.throws(() => bugs.submit(actor, urgent), SetupError)
    assert.throws(() => bugs.revise(actor, id, 1, urgent), SetupError)
    assert.throws(() => bugs.confirm(actor, id, 1), SetupError)
  }
  for (const actor of ['player', 'absent', 'helper', 'visitor']) {
    assert.throws(() => bugs.manage(actor), SetupError)
    assert.throws(() => bugs.history(actor, id), SetupError)
    assert.throws(() => bugs.note(actor, id, 1, 'secret'), SetupError)
    assert.throws(() => bugs.prioritize(actor, id, 1, 'Urgent'), SetupError)
    assert.throws(() => bugs.assign(actor, id, 1, 'staff'), SetupError)
    assert.throws(() => bugs.transition(actor, id, 1, 'Confirmed', 'Reproduced.'), SetupError)
    assert.throws(() => bugs.duplicate(actor, id, 1, 2, 'Same.', 1), SetupError)
    assert.throws(() => bugs.linkArticle(actor, id, 1, 1, 1), SetupError)
  }
  for (const actor of ['helper', 'visitor', 'absent']) assert.throws(() => bugs.assign('staff', id, 1, actor), /assignee/)
  assert.throws(() => bugs.mine('absent'), /Unknown/)
  assert.deepEqual(snapshot(), saved)
  const disabled = setup(saved, parseExtensions())
  const service = disabled.bugs
  assert.deepEqual(service.mine('player'), bugs.mine('player'))
  assert.deepEqual(service.history('staff', id), bugs.history('staff', id))
  assert.deepEqual(service.manage('staff'), bugs.manage('staff'))
  assert.throws(() => service.submit('player', urgent), ModuleDisabled)
  assert.throws(() => service.revise('player', id, 1, urgent), ModuleDisabled)
  assert.throws(() => service.confirm('player', id, 1), ModuleDisabled)
  assert.throws(() => service.transition('staff', id, 1, 'Confirmed', 'Checked.'), ModuleDisabled)
  assert.throws(() => service.duplicate('staff', id, 1, 2, 'Same.', 1), ModuleDisabled)
  assert.throws(() => service.note('staff', id, 1, 'Internal.'), ModuleDisabled)
  assert.throws(() => service.manage('visitor'), /staff/)
  assert.throws(() => service.track('visitor', id), /unavailable/)
  assert.deepEqual(disabled.snapshot(), saved)
  assert.throws(() => createBugReports(people, () => false, () => 1).submit('player', map), ModuleDisabled)
  bugs.note('staff', id, 1, 'Internal.')
  const changed = people.filter(row => row.id !== 'helper').map(row => ({ ...row, staff: false }))
  const restored = restoreBugReports(changed, () => false, () => 5, enabled, snapshot()).service
  assert.throws(() => restored.history('staff', id), /staff/)
  assert.throws(() => restored.manage('helper'), /Unknown/)
  assert.deepEqual(restored.mine('staff'), [])
})

test('duplicate guidance names only the actor’s own report and recommends revision only while editable', () => {
  const { bugs, snapshot } = setup()
  const first = bugs.submit('player', map)
  const second = bugs.submit('visitor', map)
  review(bugs, first, 'Rejected')
  review(bugs, second, 'Needs Information')
  const before = snapshot()
  const editable = 'You already submitted these details in BUG-0002. Revise that report to add information.'
  const rejected = 'You already submitted these details in BUG-0001. Its status is Rejected. View the report for details.'
  assert.throws(() => bugs.submit('player', map), { message: rejected })
  assert.throws(() => bugs.submit('visitor', map), { message: editable })
  assert.deepEqual(snapshot(), before)
  bugs.revise('visitor', second, 2, urgent)
  const restored = setup(snapshot())
  const earlier = { ...map, title: '  BLANK MAP  ' }
  assert.throws(() => restored.bugs.submit('visitor', earlier), { message: editable })
  assert.throws(() => restored.bugs.submit('player', earlier), { message: rejected })
  assert.deepEqual(restored.snapshot(), snapshot())
  assert.equal(restored.bugs.submit('member', map), 3)
})

test('invalid input, duplicate retries, stale decisions and clock errors leave history unchanged', () => {
  const { bugs, clock, snapshot } = setup()
  const id = bugs.submit('player', map)
  bugs.revise('player', id, 1, urgent)
  const saved = snapshot()
  assert.throws(() => bugs.submit('player', { ...map, title: '  BLANK MAP ' }), /already/)
  assert.throws(() => bugs.submit('player', { ...urgent, evidence: [] }), /already/)
  assert.throws(() => bugs.revise('player', id, 2, urgent), /already/)
  assert.throws(() => bugs.revise('player', id, 1, map), /latest/)
  assert.throws(() => bugs.submit('player', { ...map, title: 'x'.repeat(121) }), SetupError)
  assert.throws(() => bugs.note('staff', id, 1, 'Private note'), /latest/)
  assert.throws(() => bugs.assign('staff', id, 1, 'helper'), /latest/)
  assert.throws(() => bugs.prioritize('helper', id, 1, 'Low'), /latest/)
  assert.throws(() => bugs.transition('staff', id, 1, 'Confirmed', 'Reproduced.'), /latest/)
  assert.throws(() => bugs.note('staff', id, 2, ' '), SetupError)
  assert.throws(() => bugs.prioritize('staff', id, 2, 'Other' as BugPriority), SetupError)
  assert.throws(() => bugs.transition('staff', id, 2, 'Duplicate', 'Another report.'), SetupError)
  assert.throws(() => bugs.transition('staff', id, 2, 'Rejected', ' '), SetupError)
  assert.throws(() => bugs.transition('staff', id, 2, 'Rejected', 'See BUG-0002.'), SetupError)
  for (const minute of [4, -1, 5.5, NaN, Infinity]) {
    clock.minute = minute
    assert.throws(() => bugs.submit('visitor', map), /clock/)
    assert.throws(() => bugs.note('staff', id, 2, 'New.'), /clock/)
  }
  assert.deepEqual(snapshot(), saved)
  assert.throws(() => createBugReports([...people, people[0]], () => false, () => 1), /duplicate/)
  assert.throws(() => createBugReports([{ id: '', staff: true }], () => false, () => 1), SetupError)
})

test('restored history replays exact events while inputs, snapshots and views remain isolated', () => {
  const { bugs, snapshot } = setup()
  const input = structuredClone(map)
  const id = bugs.submit('player', input)
  input.evidence!.pop()
  bugs.note('helper', id, 1, 'Internal.')
  review(bugs, id, 'Confirmed')
  const saved = JSON.parse(JSON.stringify(snapshot())) as BugState
  const restored = setup(saved)
  saved.events.pop()
  restored.bugs.track('player', id).input.evidence!.pop()
  restored.bugs.mine('player')[0].notifications.pop()
  restored.bugs.manage('staff')[0].input.title = 'Changed'
  restored.bugs.history('helper', id).pop()
  restored.snapshot().events.pop()
  assert.deepEqual(restored.snapshot(), snapshot())
  assert.deepEqual(restored.bugs.history('staff', id), bugs.history('staff', id))
  assert.deepEqual(restored.bugs.track('player', id).input, map)
  assert.equal(restored.bugs.submit('visitor', map), 2)
})

test('restore rejects invalid identities, chronology, revisions, link targets, transitions and confirmations', () => {
  const { bugs, clock, snapshot } = setup()
  const id = bugs.submit('player', map)
  clock.minute++
  bugs.revise('player', id, 1, urgent)
  const other = bugs.submit('visitor', urgent)
  bugs.duplicate('staff', other, 1, id, 'Known issue.', 2)
  bugs.confirm('visitor', other, 2)
  review(bugs, id, 'Confirmed')
  const saved = snapshot()
  const rejected = (index: number, patch: object) => {
    const copy = snapshot()
    Object.assign(copy.events[index], patch)
    assert.throws(() => setup(copy), /Invalid bug report history/)
  }
  rejected(0, { id: 2 })
  rejected(0, { actor: 'bad id' })
  rejected(1, { input: map })
  rejected(1, { actor: 'visitor' })
  rejected(1, { revision: 3 })
  rejected(1, { at: 4 })
  rejected(2, { actor: 'player' })
  rejected(3, { target: 999 })
  rejected(3, { target: other })
  rejected(3, { targetRevision: 1 })
  rejected(3, { explanation: 'See BUG-0001' })
  rejected(4, { actor: 'staff' })
  rejected(5, { status: 'Closed' })
  rejected(5, { status: 'Duplicate' })
  rejected(5, { type: 'erase' })
  rejected(5, { staff: true })
  assert.throws(() => setup({ ...saved, events: [...saved.events, { ...saved.events[4], revision: 4 }] }), SetupError)
  assert.throws(() => setup({ ...saved, version: 2 }), SetupError)
  assert.throws(() => setup({ ...saved, reports: [] }), SetupError)
  assert.deepEqual(setup(saved).snapshot(), saved)
})

test('staff queues avoid full content and catalog reads while selected details retain all matches', () => {
  let reads = 0
  const { bugs } = setup(empty, enabled, { published() { reads++; return [] } })
  const id = bugs.submit('player', map)
  const copy = bugs.submit('visitor', map)
  bugs.submit('member', urgent)
  assert.throws(() => bugs.queue('visitor'), /staff/)
  assert.throws(() => bugs.manage('player', id), /staff/)
  const rows = bugs.queue('helper')
  assert.deepEqual(rows.map(row => row.urgent), [false, false, true])
  assert.deepEqual(rows.map(row => row.review), [true, true, true])
  assert.doesNotMatch(JSON.stringify(rows), /Image A|Press M|Save corrupted/)
  assert.equal(reads, 0)
  const details = bugs.manage('helper', copy)
  assert.equal(reads, 1)
  assert.equal(details.length, 1)
  assert.equal(details[0].assessment.duplicates[0].id, id)
  assert.deepEqual(details[0], bugs.manage('staff')[1])
  assert.throws(() => bugs.manage('staff', 999), /unavailable/)
})
