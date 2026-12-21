import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defaultProtectionConfig } from '@reaperdxni/discord-moderation'
import { practiceSession } from '../src/practice-session.ts'
import { createProtectionExercise, protectionScenarios } from '../src/protection.ts'
import { managed } from './practice-actions.ts'

function exercise(source?: string, modules = managed().config.modules) {
  const profiles = ['guide', 'away', 'owner', 'fern', 'oak', 'ash', 'elm'].map(id => ({
    id, staff: ['guide', 'away'].includes(id), timedOut: id === 'away', protected: id === 'owner',
    rank: ['guide', 'away'].includes(id) ? 1 : 2, enrolled: false,
  }))
  const practice = { profiles, ...practiceSession('Garden', profiles, source, modules) }
  return { ...practice, ...createProtectionExercise(practice, modules) }
}

test('all presets use the current roster, compare isolated rule edits and never record previews', () => {
  const session = exercise()
  const draft = structuredClone(defaultProtectionConfig)
  draft.flood.threshold = 6
  const before = session.progress.serialize()
  for (const { id } of protectionScenarios) {
    const { baseline, edited, reviewTargets } = session.preview('guide', id, draft)
    if (id === 'normal' || id === 'expired' || id === 'exempt') {
      assert.deepEqual(baseline.findings, [])
      assert.ok(edited.outcomes.every(o => o.status === (id === 'exempt' ? 'exempt' : 'permitted')))
    } else {
      assert.deepEqual(baseline.findings.map(f => f.ruleId), [id])
      if (id === 'flood') assert.deepEqual(edited.findings, [])
      else {
        assert.deepEqual(edited, baseline)
        assert.ok(reviewTargets[0].includes('fern'))
      }
    }
  }
  assert.deepEqual(draft.exemptMemberIds, [])
  assert.equal(defaultProtectionConfig.flood.threshold, 5)
  assert.equal(session.progress.serialize(), before)
})

test('staff and moderation checks apply both before preview and on submission', () => {
  const modules = managed().config.modules
  const session = exercise(undefined, modules)
  for (const actor of ['away', 'owner', 'oak', 'unknown']) assert.throws(() => session.preview(actor, 'links'))
  const [finding] = session.preview('guide', 'links').edited.findings
  assert.throws(() => session.openReview('oak', finding))
  assert.throws(() => session.openReview('guide', finding, 'owner'))
  assert.throws(() => session.openReview('guide', finding, 'oak'))
  modules.moderation = false
  assert.throws(() => session.openReview('guide', finding), /disabled/)
  assert.throws(() => session.preview('guide', 'links'), /disabled/)
  assert.equal(session.progress.count, 0)
})

test('stale, forged and altered selections never create cases', () => {
  const session = exercise()
  const draft = structuredClone(defaultProtectionConfig)
  const run = () => session.preview('guide', 'repeat', draft).edited.findings[0]
  const first = run()
  const reject = (finding: typeof first) => assert.throws(() => session.openReview('guide', finding), /current/)
  const second = run()
  reject(first)
  reject({ ...second })
  second.explanation = 'Forged reason'
  reject(second)
  const third = run()
  draft.links.enabled = false
  reject(third)
  const fourth = run()
  session.cases.advance('guide', 1)
  reject(fourth)
  assert.deepEqual(session.cases.history('guide'), [])
})

test('explicit review records only an open unassigned redacted report, including after replay', () => {
  const session = exercise()
  const draft = structuredClone(defaultProtectionConfig)
  draft.links.blockedHostnames.push('private.example')
  const result = session.preview('guide', 'links', draft)
  assert.deepEqual(result.activity, [{ type: 'message', memberId: 'fern' }])
  assert.doesNotMatch(JSON.stringify(result), /https|\.example|sample|blockedHostnames/)
  const finding = result.edited.findings[0]
  assert.equal(session.openReview('guide', finding), 1)
  assert.throws(() => session.openReview('guide', finding))
  const saved = session.progress.serialize()
  const replay = exercise(saved)
  const [entry] = replay.cases.history('guide')
  assert.equal(entry.target, 'fern')
  assert.equal(entry.status, 'open')
  assert.equal(entry.assignee, undefined)
  assert.equal(replay.cases.muted('fern'), false)
  assert.match(entry.reason, /Blocked links/)
  assert.deepEqual(JSON.parse(saved).actions, [['case.report', 'guide', 'fern', entry.reason]])
  assert.doesNotMatch(saved, /https|\.example|sample|blockedHostnames|windowSeconds|content/)
  const again = replay.preview('guide', 'links').edited.findings[0]
  assert.throws(() => replay.openReview('guide', again), /already/)
  assert.equal(replay.progress.serialize(), saved)
})

test('review identity distinguishes scenarios and rules but survives replay and rule edits', () => {
  const session = exercise()
  const draft = structuredClone(defaultProtectionConfig)
  draft.flood.threshold = 1
  const first = session.preview('guide', 'normal', draft).edited.findings[0]
  assert.equal(session.openReview('guide', first), 1)
  const second = session.preview('guide', 'links', draft).edited.findings[0]
  assert.deepEqual(second, first)
  assert.equal(session.openReview('guide', second), 2)
  const link = session.preview('guide', 'links', draft).edited.findings[1]
  assert.equal(session.openReview('guide', link), 3)

  const replay = exercise(session.progress.serialize())
  for (const scenario of ['normal', 'links'] as const) {
    for (const seconds of [10, 15]) {
      draft.flood.windowSeconds = seconds
      const duplicate = replay.preview('guide', scenario, draft).edited.findings[0]
      assert.throws(() => replay.openReview('guide', duplicate), /already/)
    }
  }
  assert.equal(replay.progress.count, 3)
})

test('distinct findings with identical counts in successive windows can each be reviewed', () => {
  const session = exercise()
  const draft = structuredClone(defaultProtectionConfig)
  draft.flood.threshold = draft.flood.windowSeconds = 2
  for (const index of [0, 1]) {
    const finding = session.preview('guide', 'flood', draft).edited.findings[index]
    assert.equal(session.openReview('guide', finding), index + 1)
  }
  assert.deepEqual(session.cases.history('guide').map(c => c.status), ['open', 'open'])
})

test('join review requires explicit eligible participation in the current non-exempt window', () => {
  const session = exercise()
  const draft = structuredClone(defaultProtectionConfig)
  draft.joins.windowSeconds = 3
  draft.joins.threshold = 2
  draft.exemptMemberIds.push('oak')
  const preview = session.preview('guide', 'joins', draft)
  const finding = preview.edited.findings.at(-1)!
  assert.deepEqual(preview.reviewTargets.at(-1), ['ash', 'elm'])
  for (const id of [undefined, 'guide', 'owner', 'fern', 'oak', 'away'])
    assert.throws(() => session.openReview('guide', finding, id))
  assert.equal(session.openReview('guide', finding, 'elm'), 1)
  const [entry] = session.cases.history('guide')
  assert.equal(entry.target, 'elm')
  assert.match(entry.reason, /No individual fault established/)
})
