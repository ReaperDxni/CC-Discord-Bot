import { z } from 'zod'
import { SetupError } from '@reaperdxni/discord-core'
import type { PublishedArticle } from './knowledge.ts'
import { searchKnowledge } from './knowledge-search.ts'

export const bugFrequencies = ['Always', 'Often', 'Sometimes', 'Rarely', 'Once', 'Unknown'] as const

function text(max: number, multiline = false) {
  return z.string().trim().max(max).refine(value =>
    !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(multiline ? value.replaceAll('\n', '') : value))
}

// Missing details can be supplied on revision. Evidence is inert text, never fetched.
export const bugInput = z.strictObject({
  title: text(120).default(''),
  description: text(2000, true).default(''),
  version: text(40).default(''),
  platform: text(60).default(''),
  steps: text(1000, true).default(''),
  expected: text(800, true).default(''),
  actual: text(800, true).default(''),
  frequency: z.enum(bugFrequencies).default('Unknown'),
  evidence: z.array(text(240).refine(value => value.length > 0)).max(5).optional(),
}).refine(value => [value.title, value.description, value.actual, value.steps, value.expected]
  .some(field => /[\p{L}\p{N}]/u.test(field)))

export type BugInput = z.infer<typeof bugInput>

export const triageCriteria = z.strictObject({
  readyQuality: z.int().min(1).max(100).default(85),
  lowQuality: z.int().min(0).max(99).default(35),
  minimumTerms: z.int().min(1).max(10).default(2),
  duplicateSimilarity: z.int().min(1).max(100).default(60),
  urgentTerms: z.array(text(60).refine(value => /[\p{L}\p{N}]/u.test(value))).max(20).default([]),
}).refine(value => value.lowQuality < value.readyQuality)

export type TriageCriteria = z.input<typeof triageCriteria>
export type BugCandidate = { id: number, input: BugInput }
export type BugAssessment = {
  outcome: 'Potentially Critical' | 'Known Issue' | 'Ready for Review' | 'Additional Information Required' | 'Low Information Value'
  urgent: boolean
  ready: boolean
  quality: number
  severity: 'Potentially Critical' | 'Disruptive' | 'Unclear'
  confidence: 'Low' | 'Medium' | 'High'
  reasons: string[]
  requests: string[]
  knownIssues: { id: number, revision: number, explanation: string }[]
}
export type StaffBugAssessment = Omit<BugAssessment, 'outcome'> & {
  outcome: BugAssessment['outcome'] | 'Possible Duplicate'
  duplicates: { id: number, similarity: number, explanation: string }[]
}

type Options = { articles?: readonly PublishedArticle[], criteria?: TriageCriteria }
type StaffOptions = Options & { currentId: number, reports: readonly BugCandidate[] }

type Criteria = z.output<typeof triageCriteria>

function validate(input: BugInput, criteria: TriageCriteria = {}) {
  const report = bugInput.safeParse(input)
  if (!report.success) throw new SetupError('Describe the bug and check the report fields and evidence references.')
  const settings = triageCriteria.safeParse(criteria)
  if (!settings.success) throw new SetupError('Check the bug triage thresholds and urgent terms.')
  return { report: report.data, settings: settings.data }
}

function normalize(text: string) {
  return text.normalize('NFKD').toLowerCase().replace(/\p{M}+/gu, '')
    .replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

const filler = new Set(`
  a after am an and are as at bad be before broken bug bugs by can cant did didnt do does doesnt
  dont error everything fix for from game games happening happens have help i if in into is isnt
  it its just me my no not nothing of on or please problem problems really report so something
  still that the there this to unknown very was when with wont work working works wrong you
`.trim().split(/\s+/))

function terms(input: BugInput) {
  const tokens = normalize([input.title, input.description, input.actual].filter(supplied).join(' ')).split(' ')
  return new Set(tokens.filter(word => word && !filler.has(word)))
}

const prompts = {
  title: 'Give the affected feature and symptom a short title.',
  description: 'Describe where the problem occurred.',
  version: 'Provide the affected game version or build number.',
  platform: 'Name the device or platform.',
  steps: 'List the actions leading up to the problem.',
  expected: 'Describe what you expected to happen.',
  actual: 'Describe what happened instead or give the exact error code.',
  frequency: 'Indicate how often you saw the problem.',
}

const vague = new Set('bug problem game help please broken it does doesnt work working not works something wrong is'.split(' '))

function supplied(value: string) {
  const words = normalize(value)
  return words !== '' && !/^(?:unknown|unsure|n a|na|idk|dont know|i dont know|not sure|latest|test|tbd)$/.test(words)
    && !words.split(' ').every(word => vague.has(word))
}

// Draft suggestions and submitted assessments use identical version and text rules.
export function bugKnowledgeQuery(input: Pick<BugInput, 'title' | 'description' | 'actual' | 'steps' | 'version'>) {
  return {
    subject: input.title.trim(),
    description: [input.description, input.actual, input.steps].map(value => value.trim()).join('\n'),
    version: supplied(input.version) ? input.version.trim() : '',
  }
}

function contradictions(input: BugInput) {
  const conflicts = []
  // Keep meaningful signs, for example +1 versus -1.
  const comparable = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/, '')
  if (supplied(input.actual) && comparable(input.actual) === comparable(input.expected)) {
    conflicts.push('Expected and actual behavior match. Explain how the result differed.')
  }
  const observation = normalize(input.description + ' ' + input.actual)
  const always = /\b(?:every time|every attempt|always)\b/.test(observation.replace(/\bnot (?:always|every time)\b/g, ''))
  const intermittent = /\b(?:only once|just once|not always|sometimes|intermittently|cannot reproduce|cant reproduce|never happens)\b/.test(observation)
  if ((input.frequency === 'Always' && intermittent) ||
      (always && !['Always', 'Unknown'].includes(input.frequency))) {
    conflicts.push('The selected frequency conflicts with the observation. Give the number of attempts and failures.')
  }
  return conflicts
}

const damage = new Set(`
  corrupt corrupts corrupted corrupting corruption damage damages damaged damaging
  lose loses lost losing loss gone missing unreadable reset resets resetting
  wipe wipes wiped wiping erase erases erased erasing erasure delete deletes deleted deleting deletion
  disappear disappears disappeared disappearing vanish vanishes vanished vanishing
  destroy destroys destroyed destroying overwrite overwrites overwrote overwritten overwriting
`.trim().split(/\s+/))
const assets = /\b(?:data|(?:auto|cloud)?save(?:s|d|games?|files?)?|progress|world|profile|inventory)\b/
const crash = /\b(?:crash(?:es|ed|ing)?|ctd|fatal error|segmentation fault)\b/

const noCandidate = /(["'“‘„‚«‹`]\s*no\s*["'”’“‘»›`]|\[\s*no\s*\]|\(\s*no\s*\))|\bno\b/giu
const selectionAction = /\b(?:(?:select|click|press|pick|answer)(?:s|ed|ing)?|choos(?:es?|ing)|chose|tap(?:s|ped|ping)?|hit(?:s|ting)?)(?:\s+on)?(?:\s+the)?(?:\s+(?:option|button))?\s+$/iu
// In "the host clicks No", clicks is a verb. Only treat plural clicks
// as a count when the preceding word indicates a quantity.
const singleClick = /\b(?:a|the|one|each|every|my|your|this|that|another)(?:\s+\w+)?\s+click\s+$/i
const countedClicks = /\b(?:\d+|two|three|four|five|six|seven|eight|nine|ten|few|many|several|multiple|repeated)\s+clicks\s+$/i
const denialPredicate = /^\s+(?:crash(?:es)?|fatal error|segmentation fault|(?:data|save|progress) loss|save corruption|save deletion)\s+(?:occurs?|occurred|happens?|happened|was|were|is|are)\b/i

function isBareNoLabel(before: string, word: string, after: string) {
  // "When I click no crash occurs" denies the crash. A click can also be a noun.
  if (denialPredicate.test(after) || singleClick.test(before) || countedClicks.test(before)) return false
  // Without a selection verb, require a label cue such as "The option No".
  return selectionAction.test(before) || (word.startsWith('N') && /\b(?:button|option)\s+$/i.test(before))
}

function observationsIn(statement: string) {
  // Split after the label so "Click No no crash" retains the separate denial.
  // Keeping the label in the text preserves configured impact phrases.
  const parts: string[] = []
  let start = 0
  for (const match of statement.matchAll(noCandidate)) {
    const [word, wrapped] = match
    const end = match.index + word.length
    if (!wrapped && !isBareNoLabel(statement.slice(start, match.index), word, statement.slice(end))) continue
    parts.push(withoutDenials(statement.slice(start, end)))
    start = end
  }
  parts.push(withoutDenials(statement.slice(start)))
  return parts.filter(Boolean).join(' ')
}

// Only extend negation across incident nouns. In "no crash and lost my
// progress", the second clause still describes an urgent incident.
const incident = /(?:crash(?:es)?|fatal error|segmentation fault|(?:data|progress|save) loss|save corruption|save deletion)\b/
const deniedIncidents = new RegExp(
  String.raw`\b(?:no|without) (?:any )?${incident.source}(?: (?:or|and) ${incident.source})*`, 'g')

function withoutDenials(statement: string) {
  return normalize(statement)
    .replace(deniedIncidents, '')
    .replace(/\b(?:no|without) (?:any )?lost progress\b/g, '')
    .replace(/\b(?:no|never|not|doesnt|didnt|isnt|arent|without) (?:any )?(fatal error|segmentation fault|\w+)\b/g,
      (phrase, word: string) => crash.test(word) || damage.has(word) ? '' : phrase)
}

// These signals trigger human review even when no other fields are supplied.
// Additional literal phrases can extend the vocabulary without disabling the defaults.
function assessImpact(input: BugInput, settings: Criteria) {
  // Split before removing punctuation so "Select No. Crashes." keeps the crash.
  // Rejoin after handling denials because the asset and damage can be in separate fields.
  const observations = [input.title, input.description, input.actual, input.steps, input.expected]
    .flatMap(value => value.split(/[\p{Sentence_Terminal}\n,;:…—–]+/u))
    .map(observationsIn).join(' ')
  if (assets.test(observations) && observations.split(' ').some(word => damage.has(word))) {
    return 'Possible data loss or save corruption requires urgent review.'
  }
  if (crash.test(observations)) return 'A possible crash requires urgent review.'
  if (settings.urgentTerms.some(term => (' ' + observations + ' ').includes(' ' + normalize(term) + ' '))) {
    return 'A configured impact term requires urgent review.'
  }
}

function assess(report: BugInput, settings: Criteria, articles: readonly PublishedArticle[]): BugAssessment {
  const fields = Object.keys(prompts) as (keyof typeof prompts)[]
  const missing = fields.filter(key => !supplied(report[key]))
  const requests = missing.map(key => prompts[key])
  const termCount = terms(report).size
  const specific = termCount >= settings.minimumTerms
  const reproducible = !missing.includes('steps') && !missing.includes('frequency')
  const conflicts = contradictions(report)
  const impact = assessImpact(report, settings)
  const disruption = /\b(froze|freeze|freezes|freezing|hangs|blocked|unplayable|stuck|softlock|cannot load|cant load)\b/
  const disruptive = disruption.test(normalize(report.title + ' ' + report.description + ' ' + report.actual))
  const severity = impact ? 'Potentially Critical' : disruptive ? 'Disruptive' : 'Unclear'

  // One point per supplied field, plus specificity and reproducibility. Impact,
  // optional evidence, spelling, length and private matches never affect quality.
  const filled = fields.length - missing.length
  const quality = Math.round(100 * (filled + Number(specific) + Number(reproducible)) / (fields.length + 2))
  const ready = quality >= settings.readyQuality && specific && reproducible && !missing.includes('actual') && !conflicts.length
  const noReproduction = missing.includes('steps') && missing.includes('frequency')
  const confidence = conflicts.length || !specific || missing.includes('actual') || noReproduction ? 'Low'
    : reproducible && report.frequency !== 'Once' && !missing.includes('platform') && !missing.includes('version')
      ? 'High' : 'Medium'
  const reasons = [
    filled + ' of ' + fields.length + ' details supplied.',
    'The report contains ' + termCount + ' distinct topic ' + (termCount === 1 ? 'term.' : 'terms.') +
      ' The current minimum is ' + settings.minimumTerms + '.',
    reproducible ? 'Steps and frequency supplied.' : 'Reproduction details are incomplete.',
    impact ?? (disruptive ? 'The problem may block play.' : 'The impact on play is unclear.'),
  ]
  if (!specific) requests.push('Name a specific feature, location or error code and the observed symptom.')
  requests.push(...conflicts)
  if (conflicts.length) reasons.push('Conflicting details lower confidence.')
  else if (report.frequency === 'Once') reasons.push('A single occurrence limits confidence in reproduction.')

  const knownIssues = searchKnowledge(articles.filter(article => article?.kind === 'Known bug'), bugKnowledgeQuery(report)).map(({ article, explanation }) => ({ id: article.id, revision: article.revision, explanation }))
  if (knownIssues.length) reasons.push('A published known bug may be relevant. You can still submit this report.')
  const outcome = impact ? 'Potentially Critical' : knownIssues.length ? 'Known Issue'
    : ready ? 'Ready for Review' : quality < settings.lowQuality ? 'Low Information Value'
      : 'Additional Information Required'
  return { outcome, urgent: !!impact, ready, quality, severity, confidence, reasons, requests, knownIssues }
}

// Pass only knowledge.published(actor). Private reports cannot affect any member-facing field.
export function assessBug(input: BugInput, options: Options = {}): BugAssessment {
  const { report, settings } = validate(input, options.criteria)
  return assess(report, settings, options.articles ?? [])
}

// Compare distinct terms using Jaccard similarity. Shared platform, build, evidence
// or instructions alone cannot identify a duplicate.
function findDuplicates(input: BugInput, options: StaffOptions, settings: Criteria) {
  const subject = terms(input)
  const matches = []
  for (const candidate of options.reports) {
    if (candidate.id === options.currentId) continue
    const other = terms(candidate.input)
    let common = 0
    for (const word of other) if (subject.has(word)) common++
    if (common < settings.minimumTerms) continue
    const total = subject.size + other.size - common
    if (100 * common < settings.duplicateSimilarity * total) continue
    const similarity = Math.round(100 * common / total)
    matches.push({ id: candidate.id, similarity, explanation: common + ' of ' + total + ' distinct topic terms match.' })
  }
  return matches.sort((a, b) => b.similarity - a.similarity || a.id - b.id).slice(0, 5)
}

// Call only after staff authorization with validated candidates in the current scope.
export function assessBugForStaff(input: BugInput, options: StaffOptions): StaffBugAssessment {
  const { report, settings } = validate(input, options.criteria)
  const assessment = assess(report, settings, options.articles ?? [])
  const duplicates = findDuplicates(report, options, settings)
  const outcome = duplicates.length && !assessment.urgent ? 'Possible Duplicate' : assessment.outcome
  return { ...assessment, outcome, duplicates }
}
