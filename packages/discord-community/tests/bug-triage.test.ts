import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SetupError } from '@reaperdxni/discord-core'
import type { PublishedArticle } from '../src/knowledge.ts'
import {
  assessBug, assessBugForStaff, bugInput, triageCriteria, type BugInput, type TriageCriteria,
} from '../src/bug-triage.ts'

const precise: BugInput = {
  title: 'Map blank', description: 'Map blank', steps: 'Press M',
  expected: 'Map', actual: 'Blank', version: '1.2', platform: 'PC', frequency: 'Always',
}

const known: PublishedArticle = {
  id: 8, revision: 3, kind: 'Known bug', title: 'Blank map', category: 'Navigation',
  tags: [], affectedVersions: ['1.2'], body: 'Try the journal.', rating: null,
}

test('structured input permits partial reports, trims fields and bounds optional inert evidence', () => {
  const report = bugInput.parse({ title: '  Map blank  ' })
  assert.equal(report.title, 'Map blank')
  assert.equal(report.frequency, 'Unknown')
  assert.equal(report.steps, '')
  const evidence = [' screenshot A ', 'clip 2']
  const withEvidence = bugInput.parse({ ...precise, evidence, steps: 'Open journal\nPress M' })
  assert.deepEqual(withEvidence.evidence, ['screenshot A', 'clip 2'])
  assert.deepEqual(evidence, [' screenshot A ', 'clip 2'])
  for (const invalid of [
    {}, { platform: 'Switch' }, { title: '?!' }, { actual: ' ' }, { title: 'x'.repeat(121) },
    { ...precise, evidence: [''] }, { ...precise, evidence: ['x'.repeat(241)] },
    { ...precise, evidence: Array(6).fill('image') }, { ...precise, frequency: 'Never' },
    { ...precise, title: 'line\nbreak' }, { ...precise, description: 'hidden\u202e' },
    { ...precise, version: 1.2 }, { ...precise, staff: true }, { ...precise, steps: 'a'.repeat(1001) },
  ]) {
    assert.equal(bugInput.safeParse(invalid).success, false)
    assert.throws(() => assessBug(invalid as BugInput), SetupError)
  }
})

test('short, precise reports and diagnostic codes need no evidence or polished grammar', () => {
  const result = assessBug(precise)
  assert.equal(result.outcome, 'Ready for Review')
  assert.equal(result.ready, true)
  assert.equal(result.quality, 100)
  assert.equal(result.confidence, 'High')
  assert.equal(result.urgent, false)
  assert.deepEqual(result.requests, [])
  assert.deepEqual(assessBug({ ...precise, evidence: ['clip'] }), result)
  for (const data of [
    { title: 'map e7', description: 'UI E7', expected: '1', actual: '0' },
    { title: '地図', description: '空白', expected: '地図', actual: '空白' },
    { title: 'Mäp', description: 'blank map!!!', expected: '+1', actual: '-1' },
  ]) assert.equal(assessBug({ ...precise, ...data }).ready, true)
})

test('vague, repeated text is never rewarded for length and requests specify what to improve', () => {
  const vague = bugInput.parse({
    title: 'Bug', description: "It doesn't work", version: 'latest', platform: 'unknown',
    actual: 'Broken', expected: 'Works', steps: 'I don’t know',
  })
  const result = assessBug(vague)
  assert.equal(result.outcome, 'Low Information Value')
  assert.equal(result.confidence, 'Low')
  assert.equal(result.ready, false)
  assert.deepEqual(assessBug({ ...vague, description: 'It does not work! '.repeat(80) }), result)
  for (const phrase of ['version', 'platform', 'how often', 'actions', 'feature', 'expected', 'instead']) {
    assert.ok(result.requests.some(request => request.includes(phrase)), phrase)
  }
  assert.equal(assessBug({ ...precise, frequency: 'Unknown' }).outcome, 'Additional Information Required')
})

test('contradictions lower confidence independently of completeness and impact', () => {
  for (const patch of [
    { actual: 'MAP.' }, { description: 'Map blank only once' }, { description: 'Sometimes blank' },
    { description: 'Blank every time', frequency: 'Once' as const },
  ]) {
    const result = assessBug({ ...precise, ...patch })
    assert.equal(result.quality, 100)
    assert.equal(result.confidence, 'Low')
    assert.equal(result.ready, false)
    assert.equal(result.outcome, 'Additional Information Required')
    assert.match(result.requests.join(' '), /differed|attempts/)
  }
  const once = assessBug({ ...precise, frequency: 'Once', actual: 'UI stuck' })
  assert.equal(once.severity, 'Disruptive')
  assert.equal(once.confidence, 'Medium')
})

test('urgent impact survives missing information, contradictions, known bugs and duplicates', () => {
  for (const patch of [
    { title: 'Lost all my data' }, { description: 'Data loss' }, { actual: 'Save file corrupted' },
    { title: 'Save', description: 'Corrupt' }, { steps: 'My autosaves disappeared' },
    { title: 'Lost progress' }, { title: 'SAVE CORRUPTION' }, { title: 'Critical crash' },
    { title: 'CTD' }, { title: 'Crashes' }, { title: 'Game crashed on launch' },
  ]) {
    const report = bugInput.parse(patch)
    const result = assessBug(report)
    assert.equal(result.outcome, 'Potentially Critical')
    assert.equal(result.severity, 'Potentially Critical')
    assert.equal(result.urgent, true)
    assert.equal(result.confidence, 'Low')
    assert.ok(result.quality < 35)
    assert.ok(result.requests.length)
  }
  const input = { ...precise, description: 'Crashes only once' }
  const result = assessBugForStaff(input, { currentId: 2, reports: [{ id: 1, input }], articles: [known] })
  assert.equal(result.urgent, true)
  assert.equal(result.outcome, 'Potentially Critical')
  assert.equal(result.confidence, 'Low')
  assert.equal(result.duplicates.length, 1)
  assert.equal(result.knownIssues.length, 1)
})

test('misleading urgency labels and explicit denials do not override the observations', () => {
  const report = { ...precise, title: 'URGENT!!!', description: 'No data loss. No crash. Map blank.' }
  assert.equal(assessBug(report).urgent, false)
  assert.equal(assessBug({ ...report, actual: 'Crashed' }).urgent, true)
  assert.equal(assessBug({ ...report, actual: 'Save file corrupted' }).urgent, true)
  assert.equal(assessBug({ ...precise, expected: 'Open without crashing' }).urgent, false)
})

test('only matching current publications of known bugs contribute minimal metadata', () => {
  const draft = { ...known, id: 9, author: 'staff', publication: null, body: 'Private draft' }
  const articles: PublishedArticle[] = [
    { ...known, id: 1, kind: 'Resolved issue' }, { ...known, id: 2, kind: 'FAQ' },
    { ...known, id: 3, affectedVersions: ['1.20'] }, draft, known,
  ]
  const result = assessBug(precise, { articles })
  assert.equal(result.outcome, 'Known Issue')
  assert.equal(result.ready, true)
  assert.deepEqual(result.knownIssues, [{ id: 8, revision: 3, explanation: 'Matches the title and affected version.' }])
  assert.deepEqual(assessBug(precise, { articles: [draft] }), assessBug(precise))
  assert.deepEqual(assessBug({ ...precise, version: '2' }, { articles }).knownIssues, [])
  assert.ok(!JSON.stringify(result).includes('Private draft'))
})

test('private similarity changes only staff results, excludes self and sorts ties by numeric ID', () => {
  const reports = [
    { id: 3, input: { ...precise, actual: 'Blank journal', evidence: ['private clip'] } },
    { id: 11, input: { ...precise, title: 'BLANK! Máp' } },
    { id: 4, input: precise },
    { id: 2, input: precise },
    { id: 1, input: { ...precise, title: 'Barn', actual: 'E7', description: 'Barn stuck' } },
  ]
  const options = { currentId: 4, reports, articles: [] }
  const result = assessBugForStaff(precise, options)
  assert.equal(result.outcome, 'Possible Duplicate')
  assert.deepEqual(result.duplicates.map(match => [match.id, match.similarity]), [[2, 100], [11, 100], [3, 67]])
  assert.match(result.duplicates[2].explanation, /2 of 3/)
  assert.deepEqual(assessBugForStaff(precise, { ...options, reports: reports.toReversed() }), result)
  assert.equal(reports[0].id, 3)
  assert.doesNotMatch(JSON.stringify(result), /journal|private clip/)
  assert.deepEqual(assessBug(precise, options), assessBug(precise))
  assert.equal('duplicates' in assessBug(precise, options), false)
})

test('low-information matches and shared metadata alone do not link private reports', () => {
  const vague = bugInput.parse({ title: 'Bug', description: 'Game broken' })
  const options = { currentId: 20, reports: [{ id: 1, input: vague }] }
  assert.deepEqual(assessBugForStaff(vague, options).duplicates, [])
  const many = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, input: precise }))
  const result = assessBugForStaff(precise, { ...options, reports: many.toReversed() })
  assert.deepEqual(result.duplicates.map(match => match.id), [1, 2, 3, 4, 5])
})

test('validated thresholds change routing without suppressing urgent defaults', () => {
  const input = { ...precise, version: '' }
  assert.equal(assessBug(input).ready, true)
  assert.equal(assessBug(input, { criteria: { readyQuality: 91 } }).ready, false)
  assert.equal(assessBug(input, { criteria: { minimumTerms: 3 } }).ready, false)
  assert.equal(assessBug(input, { criteria: { readyQuality: 99, lowQuality: 95 } }).outcome, 'Low Information Value')
  const criteria = { urgentTerms: ['MÁP blank'], duplicateSimilarity: 67 }
  assert.equal(assessBug(input, { criteria }).urgent, true)
  assert.equal(assessBug({ ...input, title: 'Critical crash' }, { criteria: { urgentTerms: [] } }).urgent, true)
  const reports = [{ id: 3, input: { ...precise, actual: 'Blank journal' } }]
  const options = { currentId: 1, reports, criteria }
  assert.deepEqual(assessBugForStaff(precise, options).duplicates, [])
  for (const invalid of [
    { minimumTerms: 0 }, { readyQuality: 40, lowQuality: 40 }, { lowQuality: -1 }, { duplicateSimilarity: 101 },
    { minimumTerms: 1.5 }, { urgentTerms: [' .* '] }, { readyQuality: NaN }, { disableUrgency: true },
  ]) {
    assert.equal(triageCriteria.safeParse(invalid).success, false)
    assert.throws(() => assessBug(input, { criteria: invalid as TriageCriteria }), SetupError)
  }
})

test('incomplete damage, overwrite and disappearance reports stay urgent', () => {
  for (const title of [
    'Patch overwrote my save', 'Save file damaged', 'All my saves vanished',
    'My progress resets every time', 'Game is deleting my saves', 'Progress keeps resetting',
    'Loading is wiping my save', 'My saves are disappearing', 'Cloud save deletion',
    'Update is erasing all progress', 'Save files keep vanishing', 'Patch is destroying my data',
  ]) {
    const assessment = assessBug(bugInput.parse({ title }))
    assert.equal(assessment.urgent, true, title)
    assert.equal(assessment.severity, 'Potentially Critical')
    assert.equal(assessment.confidence, 'Low')
    assert.ok(assessment.quality < 35)
    assert.ok(assessment.requests.length)
  }
})

test('denials apply only within their own statement and field', () => {
  for (const description of [
    'Select No. Crashes instantly.', 'Choose “No”?! Crashes.', 'Click No… CRASH!',
    'Press No; crashes on launch.', 'Select No\nCrashes instantly.', 'Choose No。Crashes.',
    'Select No. Data loss follows.', 'No crash here. Crashes after reloading.',
    'No crash and lost all progress', 'No crash and corrupted my save', 'No crash and deleted my save',
    'No crash, but my progress resets.', 'No data loss. Crashed twice.',
    'No crash or save corruption reported earlier. Game is deleting my saves now.',
  ]) {
    assert.equal(assessBug(bugInput.parse({ description })).urgent, true, description)
  }
  for (const description of [
    'No crash', 'No crashes! No data loss.', 'Game didn’t crash.', 'Opened without crashing.',
    'My progress does not reset.', 'The game is not deleting my saves.', 'No save deletion.',
    'My settings keep resetting.', 'Game is deleting my hotkeys.',
  ]) {
    assert.equal(assessBug(bugInput.parse({ description })).urgent, false, description)
  }
  for (const actual of ['Crashes instantly.', 'Data loss', 'Save corruption']) {
    const report = bugInput.parse({ title: 'Select No', actual, expected: 'No crash.' })
    assert.equal(assessBug(report).urgent, true, actual)
  }
})

test('a No selection does not negate an adjacent critical observation in a partial report', () => {
  for (const title of [
    'After the host clicks No - lost all progress', 'After Alex clicks No - lost all progress',
    'Click „No“ corrupts my save', 'Tap « No » crashes the game',
    'Press (No) corrupts my save', 'Click (No) crashes', 'Click No crashes', 'Click no crashes the game',
    'Click [No] crashes', 'Selecting the button No crashes', 'Click «No» corrupts save', 'The option No crashes',
    'Select No crashes instantly', 'Press "No" crash on exit', 'Clicking on No crashes the game',
    'Choosing “No” corrupts my save', 'Tapped No save corruption', 'Selected No lost progress',
    "Choose 'No' data loss", 'Hit No wipes my inventory', 'The dialog option “No” crashes',
    'Pick the option No loses all progress', 'Answering No crashes on exit',
  ]) {
    const result = assessBug(bugInput.parse({ title }))
    assert.equal(result.outcome, 'Potentially Critical', title)
    assert.equal(result.severity, 'Potentially Critical')
    assert.equal(result.urgent, true)
    assert.equal(result.confidence, 'Low')
    assert.ok(result.quality < 35)
    assert.ok(result.requests.length)
  }
})

test('descriptions of a click or option can still deny a crash or data loss', () => {
  for (const title of [
    'When I select this option no crash occurs', 'After the last click no data loss was observed',
    'After four clicks no crash', 'After two clicks no crash', 'When I click no fatal error occurs', 'No crash or data loss',
    'After one click no crash', 'When I click no crash occurs', 'With this button no save corruption',
  ]) {
    const report = bugInput.parse({ title })
    assert.equal(assessBug(report).urgent, false, title)
    assert.equal(assessBug({ ...report, actual: 'Click (No) crashes' }).urgent, true, title)
  }
})

test('No labels preserve separate denials and configured impact phrases', () => {
  for (const actual of [
    'Click No no crash', 'Select “No” no data loss', 'Press No without crashing',
    'Click (No) no crash', 'Press [No] no data loss', 'Click (No) does not corrupt my save',
    "Choosing 'No' does not corrupt my save", 'No crash after selecting No',
    'I can confirm no data loss', 'The dialog shows no crash', 'No save corruption',
  ]) assert.equal(assessBug(bugInput.parse({ actual })).urgent, false, actual)

  for (const actual of ['Select “No” locks controls', 'Select (No) locks controls']) {
    const result = assessBug({ ...precise, actual }, { criteria: { urgentTerms: ['select no locks controls'] } })
    assert.equal(result.outcome, 'Potentially Critical')
    assert.equal(result.quality, 100)
    assert.equal(result.confidence, 'High')
  }
})
