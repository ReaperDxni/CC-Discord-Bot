import { z } from 'zod'
import { knowledgeKinds, type PublishedArticle } from './knowledge.ts'

const context = { version: z.string().max(40).optional(), category: z.string().max(60).optional() }
const query = z.string().max(4000)
const subject = z.string().max(120)
const request = z.union([
  query.transform(query => ({ query })),
  z.strictObject({ query, ...context }),
  z.strictObject({ subject, description: query, ...context }),
  z.strictObject({ subject, message: query, ...context }),
])

// Only accept the member projection. Reject staff views and transcripts even
// when called from untyped JavaScript. Never spread the caller's objects.
const published: z.ZodType<PublishedArticle> = z.strictObject({
  id: z.int().positive(), revision: z.int().positive(),
  kind: z.enum(knowledgeKinds), title: z.string(), body: z.string(),
  category: z.string(), tags: z.array(z.string()), affectedVersions: z.array(z.string()),
  rating: z.enum(['helpful', 'unhelpful']).nullable(),
})

export type KnowledgeQuery = z.input<typeof request>
export type KnowledgeMatch = { article: PublishedArticle, explanation: string }

const filler = new Set(`
  after again am an and any anyone are as at be been before but by can cant could did do does doesnt
  dont for from had has have he her here him his how if im in into is isnt it its ive just latest me
  my no not of on or our out she so some someone that the their them then there they this to up us
  was we were what when where which who why will with wont would you your
  bug bugs broken error errors fix game happening happens help hi hello issue issues keep keeps need
  please problem problems report something still support thanks trouble version work working works wrong
`.trim().split(/\s+/))
const instructions = new Set(['check', 'choose', 'click', 'open', 'press', 'select', 'try', 'use'])

function normalize(text: string) {
  return text.normalize('NFKD').toLowerCase().replace(/\p{M}+/gu, '').replace(/['’]/g, '')
}

// Keep dotted numbers intact so "1.2" and "1.20" cannot match on a shared digit.
const dotted = /\bv?\d+(?:\.\d+)+(?:-[a-z0-9]+(?:[.-][a-z0-9]+)*)?\b/g
const duration = /^(?:(?:in[- ]game|game|real[- ]world)\s+)?(?:ms|milliseconds?|s|sec(?:ond)?s?|min(?:ute)?s?|h|hrs?|hours?|days?|wks?|weeks?|months?|years?)\b/
const storage = /^(?:[kmgt]i?b(?:ps)?|(?:kilo|mega|giga|tera|kibi|mebi|gibi|tebi)?(?:bytes?|bits?))\b/
const distance = /^(?:[mck]?m|(?:kilo|centi|milli)?met(?:er|re)s?|miles?|feet|ft|px)\b/
const gameObject = /^(?:tiles?|pixels?)\b/
const scale = /^(?:%|×|(?:percent|times|x|fps|hz)\b)/

function measuredDecimal(before: string, afterNumber: string) {
  const trailing = afterNumber.trimStart()
  // In "version 1.2 tiles disappear", tiles are the subject of the report.
  if (/\bversion\s*$/.test(before)) {
    // A location can qualify the tiles in "game version 1.2 tiles above water".
    // A completed update phrase can instead precede a distance from spawn.
    if (/\b(?:new|latest|previous|current|old) version\s*$/.test(before) &&
        /^(?:tiles?|pixels?)\s+(?:from|away|to|above|below|outside|apart)\b/.test(trailing)) return true
    if (gameObject.test(trailing) || /^fps\s+(?:drops?|falls?|stutters?|is|was)\b/.test(trailing)) return false
  }
  // Look through a range or a hyphenated modifier to the shared unit,
  // e.g. "2.5 to 3.5GB" or "2.5-week seasons" after an update.
  const unit = trailing.replace(/^(?:to\b|[-–—])\s*\d+(?:\.\d+)?/, '')
    .trimStart().replace(/^[-–—]\s*/, '')
  return duration.test(unit) || storage.test(unit) || distance.test(unit) || gameObject.test(unit) || scale.test(unit)
}

function versionKey(value: string) {
  return normalize(value.trim()).replace(/^v(?=\d)/, '')
}

function inlineVersions(value: string) {
  // Keep compact release ranges separate from suffixes like "1.2-beta.1".
  const text = normalize(value).replace(/(?<!\.)\b(v?\d+(?:\.\d+)+)-(?=v?\d+(?:\.\d+)+\b)/g, '$1–')
  const releases: string[] = []
  let end = 0
  for (const match of text.matchAll(dotted)) {
    const token = match[0]
    const before = text.slice(end, match.index)
    // A bare decimal can be a measurement. Require a release marker or
    // recognizable version syntax, even for units we have never seen.
    const labeled = /\b(?:version|patch|build|release|update)\s*[:#=]?\s*$/.test(before)
    const release = /\b(?:(?:ver\.?|v)\s*[:#=]?|version\s*[:#=])\s*$/.test(before) ||
      /^v|^\d+\.\d+\.\d+(?:-|$)|-(?:alpha|beta|rc|preview)\d*(?:\.|$)/.test(token)
    const range = end > 0 && /^\s*(?:to|or|and|vs\.?|→|[-–—])\s*$/.test(before)
    if (!release && !labeled && !range) continue
    // "After the patch 2.5 hours ago" contains a marker but describes time.
    const number = token.split('-', 1)[0]
    if (!release && measuredDecimal(before, text.slice(match.index + number.length))) continue
    releases.push(versionKey(token))
    end = match.index + token.length
  }
  return releases
}

function terms(text: string) {
  const tokens = normalize(text).replace(dotted, ' ').match(/[\p{L}\p{N}]+/gu) ?? []
  return new Set(tokens.filter(word => word.length >= 2 && !filler.has(word) && !/^\d{1,2}$/.test(word)))
}

function prepare(input: z.output<typeof request>) {
  const title = 'query' in input ? input.query : input.subject
  const details = 'query' in input ? '' : 'description' in input ? input.description : input.message
  const primary = terms(title)
  const all = new Set([...primary, ...terms(details)])
  const explicit = 'version' in input && input.version ? versionKey(input.version) : ''
  const inline = new Set([...inlineVersions(title), ...inlineVersions(details)])
  // A ticket can describe an upgrade between two releases. Only infer a filter
  // when its text identifies one unambiguous release.
  const version = explicit || (inline.size === 1 ? [...inline][0] : '')
  const category = 'category' in input && input.category ? normalize(input.category.trim()) : ''
  return { primary, all, version, category }
}

function rank(article: PublishedArticle, input: ReturnType<typeof prepare>) {
  const version = !!input.version && article.affectedVersions.some(value => versionKey(value) === input.version)
  if (input.version && article.affectedVersions.length && !version) return

  const title = terms(article.title)
  const tags = terms(article.tags.join(' '))
  const body = terms(article.body)
  const fields = new Set<string>()
  let score = 0
  let hits = 0
  // Count each distinct term once in its strongest field. Repetitions in a
  // long description or article must not outrank a short, specific title.
  for (const word of input.all) {
    const field = title.has(word) ? 'title' : tags.has(word) ? 'tags' : body.has(word) ? 'body' : null
    if (!field) continue
    fields.add(field)
    hits++
    const weight = field === 'title' ? 5 : field === 'tags' ? 4 : 1
    score += weight * (input.primary.has(word) ? 2 : 1)
  }
  // An isolated instruction in the body (e.g. "open") says little about
  // the topic. A specific single-word search can still match body text.
  if (!hits) return
  if (hits === 1 && fields.has('body') && (input.all.size > 1 || instructions.has([...input.all][0]))) return
  const category = !!input.category && input.category === normalize(article.category.trim())
  if (version) score += 3
  if (category) score += 1
  const reasons = ['title', 'tags', 'body'].filter(field => fields.has(field))
  if (version) reasons.push('affected version')
  if (category) reasons.push('category')
  const last = reasons.pop()!
  const explanation = 'Matches the ' + (reasons.length ? reasons.join(', ') + ' and ' : '') + last + '.'
  return { article, explanation, score }
}

// Pass only knowledge.published(actor) and unsent form fields. Suggestions
// are optional, so invalid or incomplete inputs never prevent submission.
export function searchKnowledge(articles: readonly PublishedArticle[], input: KnowledgeQuery, limit = 5): KnowledgeMatch[] {
  const result = request.safeParse(input)
  if (!result.success || !Number.isSafeInteger(limit) || limit < 1) return []
  const prepared = prepare(result.data)
  if (!prepared.all.size) return []
  const matches = []
  for (const item of articles) {
    const parsed = published.safeParse(item)
    if (!parsed.success) continue
    const match = rank(parsed.data, prepared)
    if (match) matches.push(match)
  }
  return matches.sort((a, b) => b.score - a.score || a.article.id - b.article.id)
    .slice(0, Math.min(10, limit))
    .map(({ article, explanation }) => ({ article, explanation }))
}
