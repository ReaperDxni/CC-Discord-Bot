import { z } from 'zod'
import { requireExtensionWrite, SetupError, type Extensions } from '@reaperdxni/discord-core'

export const knowledgeKinds = [
  'FAQ', 'Known bug', 'Troubleshooting guide', 'Workaround', 'Resolved issue',
] as const

function text(max: number, multiline = false) {
  return z.string().trim().min(1).max(max).refine(value =>
    !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(multiline ? value.replaceAll('\n', '') : value))
}

const labels = z.array(text(40)).max(20).refine(values =>
  new Set(values.map(value => value.normalize('NFKC').toLowerCase())).size === values.length)
const content = z.strictObject({
  kind: z.enum(knowledgeKinds),
  title: text(120),
  body: text(4000, true),
  category: text(60),
  tags: labels,
  affectedVersions: labels,
})
const rating = z.enum(['helpful', 'unhelpful'])
const profileId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const sequence = z.int().positive()
const timestamp = z.int().nonnegative()
const revision = z.strictObject({
  revision: sequence,
  content,
  author: profileId,
  createdAt: timestamp,
  recoveredFrom: sequence.nullable(),
  publication: z.strictObject({ by: profileId, at: timestamp }).nullable(),
  feedback: z.array(z.strictObject({ actor: profileId, rating, at: timestamp })),
})
const storage = z.strictObject({
  version: z.literal(1),
  articles: z.array(z.strictObject({ id: sequence, revisions: z.array(revision).min(1) })),
})

export type KnowledgeInput = z.infer<typeof content>
export type KnowledgeRating = z.infer<typeof rating>
export type KnowledgeState = z.infer<typeof storage>
type Article = KnowledgeState['articles'][number]
type Revision = Article['revisions'][number]
type Profile = { id: string, staff: boolean }
export type PublishedArticle = KnowledgeInput & {
  id: number, revision: number, rating: KnowledgeRating | null
}

function sameContent(left: KnowledgeInput, right: KnowledgeInput) {
  // Both objects have been parsed by the same strict schema in canonical key order.
  return JSON.stringify(left) === JSON.stringify(right)
}

function validateArticle({ id, revisions }: Article, index: number) {
  if (id !== index + 1) return false
  let lastChange = 0
  let lastRating = 0
  for (const [i, item] of revisions.entries()) {
    const { createdAt, recoveredFrom, publication, feedback } = item
    if (item.revision !== i + 1 || createdAt < lastChange) return false
    if (i && sameContent(revisions[i - 1].content, item.content)) return false
    if (recoveredFrom !== null && (recoveredFrom >= item.revision ||
        !sameContent(revisions[recoveredFrom - 1].content, item.content))) return false
    lastChange = createdAt
    if (!publication) {
      if (feedback.length) return false
      continue
    }
    // Ratings on the public revision can continue while later drafts are in progress.
    if (publication.at < Math.max(lastChange, lastRating)) return false
    lastChange = publication.at
    const voters = new Set<string>()
    for (const vote of feedback) {
      if (vote.at < publication.at || voters.has(vote.actor)) return false
      voters.add(vote.actor)
      lastRating = Math.max(lastRating, vote.at)
    }
  }
  return true
}

function restore(state: unknown): KnowledgeState {
  const result = storage.safeParse(state)
  if (!result.success || !result.data.articles.every(validateArticle)) {
    throw new SetupError('Invalid knowledge base history.')
  }
  return result.data
}

function publishedRevision(article: Article) {
  return article.revisions.findLast(item => item.publication !== null)
}

function staffView(id: number, item: Revision) {
  const { content, feedback, ...metadata } = item
  const helpful = feedback.filter(vote => vote.rating === 'helpful').length
  return structuredClone({ id, ...content, ...metadata, helpful, unhelpful: feedback.length - helpful })
}

function parseContent(input: KnowledgeInput) {
  const result = content.safeParse(input)
  if (!result.success) {
    throw new SetupError('Check the article type, title (1–120), body (1–4,000) and category (1–60). Use up to 20 distinct tags and versions of 1–40 characters each.')
  }
  return result.data
}

// Keep the storage capability outside the actor-facing service. Archived identities
// describe past actions only. The current roster alone can grant access.
export function restoreKnowledgeBase(profiles: readonly Profile[], muted: (actor: string) => boolean,
  now: () => number, extensions: Extensions | undefined, state: unknown) {
  const data = restore(state)
  const members = new Map<string, boolean>()
  for (const profile of profiles) {
    if (!profileId.safeParse(profile.id).success || typeof profile.staff !== 'boolean' || members.has(profile.id)) {
      throw new SetupError('Invalid or duplicate knowledge base profile.')
    }
    members.set(profile.id, profile.staff)
  }

  function authorize(actor: string, action: 'read' | 'manage' | 'edit' | 'rate') {
    if (!members.has(actor)) throw new SetupError('Unknown knowledge base profile.')
    if (action !== 'read' && muted(actor)) throw new SetupError('This profile is read-only during a timeout.')
    if ((action === 'manage' || action === 'edit') && !members.get(actor)) {
      throw new SetupError('Choose an active staff profile.')
    }
    if (action === 'edit' || action === 'rate') requireExtensionWrite(extensions, 'knowledgeBase')
  }

  function time(minimum = 0) {
    const value = now()
    if (!timestamp.safeParse(value).success || value < minimum) throw new SetupError('Check the knowledge base clock.')
    return value
  }

  function articleById(id: number) {
    if (!Number.isSafeInteger(id) || id < 1 || id > data.articles.length) throw new SetupError('Article unavailable.')
    return data.articles[id - 1]
  }

  function editable(actor: string, id: number, expectedRevision: number) {
    authorize(actor, 'edit')
    const article = articleById(id)
    if (article.revisions.length !== expectedRevision) throw new SetupError('Review the latest article revision first.')
    return article
  }

  function draft(actor: string, article: Article, input: KnowledgeInput, recoveredFrom: number | null) {
    for (const other of data.articles) {
      if (other.id === article.id) continue
      const head = other.revisions.at(-1)!
      const visible = publishedRevision(other)
      if (sameContent(head.content, input) || (visible && visible !== head && sameContent(visible.content, input))) {
        throw new SetupError('This article already exists.')
      }
    }
    const latest = article.revisions.at(-1)
    if (latest && sameContent(input, latest.content)) throw new SetupError('This revision already has that content.')
    const revision = article.revisions.length + 1
    article.revisions.push({
      revision, content: input, author: actor, createdAt: time(latest?.publication?.at ?? latest?.createdAt),
      recoveredFrom, publication: null, feedback: [],
    })
    return revision
  }

  const service = {
    create(actor: string, input: KnowledgeInput) {
      authorize(actor, 'edit')
      const parsed = parseContent(input)
      const article: Article = { id: data.articles.length + 1, revisions: [] }
      draft(actor, article, parsed, null)
      data.articles.push(article)
      return article.id
    },

    revise(actor: string, id: number, expectedRevision: number, input: KnowledgeInput) {
      const article = editable(actor, id, expectedRevision)
      return draft(actor, article, parseContent(input), null)
    },

    recover(actor: string, id: number, expectedRevision: number, sourceRevision: number) {
      const article = editable(actor, id, expectedRevision)
      if (!Number.isSafeInteger(sourceRevision) || sourceRevision < 1 || sourceRevision >= expectedRevision) {
        throw new SetupError('Choose an earlier revision to recover.')
      }
      return draft(actor, article, structuredClone(article.revisions[sourceRevision - 1].content), sourceRevision)
    },

    publish(actor: string, id: number, expectedRevision: number) {
      const article = editable(actor, id, expectedRevision)
      const latest = article.revisions.at(-1)!
      if (latest.publication) throw new SetupError('This revision is already published.')
      const previous = publishedRevision(article)
      const minimum = previous?.feedback.reduce((time, vote) => Math.max(time, vote.at), latest.createdAt)
      latest.publication = { by: actor, at: time(minimum ?? latest.createdAt) }
    },

    rate(actor: string, id: number, revision: number, choice: KnowledgeRating) {
      authorize(actor, 'rate')
      const item = publishedRevision(articleById(id))
      if (!item?.publication || item.revision !== revision) throw new SetupError('Article unavailable.')
      if (!rating.safeParse(choice).success) throw new SetupError('Choose helpful or unhelpful.')
      const previous = item.feedback.find(vote => vote.actor === actor)
      if (previous?.rating === choice) throw new SetupError('You already gave this rating.')
      const at = time(previous?.at ?? item.publication.at)
      if (previous) Object.assign(previous, { rating: choice, at })
      else item.feedback.push({ actor, rating: choice, at })
    },

    published(actor: string): PublishedArticle[] {
      authorize(actor, 'read')
      const results: PublishedArticle[] = []
      for (const article of data.articles) {
        const item = publishedRevision(article)
        if (!item) continue
        const rating = item.feedback.find(vote => vote.actor === actor)?.rating ?? null
        results.push({ id: article.id, revision: item.revision, ...structuredClone(item.content), rating })
      }
      return results
    },

    manage(actor: string) {
      authorize(actor, 'manage')
      return data.articles.map(article => ({
        ...staffView(article.id, article.revisions.at(-1)!),
        publishedRevision: publishedRevision(article)?.revision ?? null,
      }))
    },

    history(actor: string, id: number) {
      authorize(actor, 'manage')
      return articleById(id).revisions.map(item => staffView(id, item))
    },
  }
  return { service, snapshot: () => structuredClone(data) }
}

export function createKnowledgeBase(profiles: readonly Profile[], muted: (actor: string) => boolean,
  now: () => number, extensions?: Extensions) {
  return restoreKnowledgeBase(profiles, muted, now, extensions, { version: 1, articles: [] }).service
}

export type KnowledgeBase = ReturnType<typeof createKnowledgeBase>
