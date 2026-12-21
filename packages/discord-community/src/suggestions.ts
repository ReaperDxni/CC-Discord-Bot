import { z } from 'zod'
import { requireExtensionWrite, SetupError, type Extensions } from '@reaperdxni/discord-core'

export const suggestionStatuses = [
  'Pending Review', 'Published', 'Under Consideration', 'Planned', 'In Progress', 'Implemented', 'Declined', 'Duplicate',
] as const
export type SuggestionStatus = typeof suggestionStatuses[number]

export const suggestionTransitions: Readonly<Record<SuggestionStatus, readonly SuggestionStatus[]>> = {
  'Pending Review': ['Published', 'Declined', 'Duplicate'],
  Published: ['Under Consideration', 'Planned', 'Declined', 'Duplicate'],
  'Under Consideration': ['Planned', 'Declined', 'Duplicate'],
  Planned: ['In Progress', 'Declined', 'Duplicate'],
  'In Progress': ['Implemented', 'Declined', 'Duplicate'],
  Implemented: [],
  Declined: [],
  Duplicate: [],
}
for (const transitions of Object.values(suggestionTransitions)) Object.freeze(transitions)
Object.freeze(suggestionTransitions)

function normalize(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ').trim()
}

function text(max: number, multiline = false) {
  return z.string().trim().min(1).max(max).refine(value =>
    !!normalize(value) && !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(multiline ? value.replaceAll('\n', '') : value))
}

// Member-facing text uses structured links so a private target cannot appear in a decision or response.
function visibleText(max: number, multiline = false) {
  return text(max, multiline).refine(value => !/sug[\s\p{Pd}#_]*\d/u.test(normalize(value)))
}

export const suggestionInput = z.strictObject({
  title: visibleText(120),
  description: visibleText(2000, true),
  problem: visibleText(1000, true),
  improvement: visibleText(1000, true),
  category: visibleText(60).optional(),
})
export const suggestionVote = z.enum(['up', 'down'])
export const suggestionQuery = z.strictObject({
  query: z.string().trim().max(200).optional(),
  category: text(60).optional(),
  status: z.enum(suggestionStatuses).optional(),
})
const profileId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const sequence = z.int().positive()
const timestamp = z.int().nonnegative()
const explanation = visibleText(1000, true)
const metadata = { id: sequence, revision: sequence, at: timestamp, actor: profileId }
export const suggestionEvent = z.discriminatedUnion('type', [
  z.strictObject({ ...metadata, type: z.literal('submit'), input: suggestionInput }),
  z.strictObject({ ...metadata, type: z.literal('revise'), input: suggestionInput }),
  z.strictObject({ ...metadata, type: z.literal('clarify'), explanation }),
  z.strictObject({ ...metadata, type: z.literal('transition'), status: z.enum(suggestionStatuses), explanation }),
  z.strictObject({ ...metadata, type: z.literal('duplicate'), targetRevision: sequence, target: sequence, explanation }),
  z.strictObject({ ...metadata, type: z.literal('link'), targetRevision: sequence, target: sequence }),
  z.strictObject({ ...metadata, type: z.literal('note'), note: text(1000, true) }),
  z.strictObject({ ...metadata, type: z.literal('respond'), response: visibleText(1000, true) }),
  z.strictObject({
    ...metadata, type: z.literal('vote'), choice: suggestionVote, publicRevision: sequence, voteRevision: sequence,
  }),
])
export const suggestionState = z.strictObject({ version: z.literal(1), events: z.array(suggestionEvent) })
export type SuggestionInput = z.infer<typeof suggestionInput>
export type SuggestionVote = z.infer<typeof suggestionVote>
export type SuggestionQuery = z.infer<typeof suggestionQuery>
export type SuggestionState = z.infer<typeof suggestionState>
export type SuggestionEvent = z.infer<typeof suggestionEvent>
type Action<T = SuggestionEvent> = T extends SuggestionEvent ? Omit<T, keyof typeof metadata> : never
type Profile = { id: string, staff: boolean }
type StatusChange = { at: number, status: SuggestionStatus }
type Suggestion = {
  id: number
  input: SuggestionInput
  author: string
  status: SuggestionStatus
  awaitingClarification: boolean
  duplicateOf: number | null
  related: number[]
  sequence: number
  history: Exclude<SuggestionEvent, { type: 'vote' }>[]
  notifications: (StatusChange & { message: string })[]
  published: StatusChange[]
  responses: { at: number, message: string }[]
  votes: Map<string, { choice: SuggestionVote, revision: number }>
  upvotes: number
}

export function suggestionLabel(id: number) {
  if (!sequence.safeParse(id).success) throw new SetupError('Suggestion unavailable.')
  return 'SUG-' + String(id).padStart(4, '0')
}

function inputKey(input: SuggestionInput) {
  return JSON.stringify([input.title, input.description, input.problem, input.improvement, input.category ?? ''].map(normalize))
}

function publicRevision(item: Suggestion) {
  return item.published.length + item.responses.length
}

function openForVoting(item: Suggestion) {
  return item.published.length > 0 && suggestionTransitions[item.status].length > 0
}

export function restoreSuggestions(profiles: readonly Profile[], muted: (actor: string) => boolean,
  now: () => number, extensions: Extensions | undefined, state: unknown) {
  const members = new Map<string, boolean>()
  for (const profile of profiles) {
    if (!profileId.safeParse(profile.id).success || typeof profile.staff !== 'boolean' || members.has(profile.id)) {
      throw new SetupError('Invalid or duplicate suggestion profile.')
    }
    members.set(profile.id, profile.staff)
  }
  const items: Suggestion[] = []
  const events: SuggestionEvent[] = []
  const submissions = new Map<string, number>()
  const originals = new Set<number>()

  function authorize(actor: string, action: 'read' | 'manage' | 'write' | 'edit') {
    if (!members.has(actor)) throw new SetupError('Unknown suggestion profile.')
    if (action !== 'read' && muted(actor)) throw new SetupError('This profile is read-only during a timeout.')
    if ((action === 'manage' || action === 'edit') && !members.get(actor)) {
      throw new SetupError('Choose an active staff profile.')
    }
    if (action === 'write' || action === 'edit') requireExtensionWrite(extensions, 'suggestions')
  }

  function lookup(id: number, owner?: string) {
    const item = Number.isSafeInteger(id) && id > 0 ? items[id - 1] : undefined
    if (!item || (owner !== undefined && owner !== item.author)) throw new SetupError('Suggestion unavailable.')
    return item
  }

  // Retain every submitted version to reject delayed retries without comparing private records across authors.
  function remember(actor: string, input: SuggestionInput, previous?: Suggestion) {
    const key = actor + ':' + inputKey(input)
    const existing = submissions.get(key)
    if (existing && (existing !== previous?.id || inputKey(previous.input) === inputKey(input))) {
      throw new SetupError('You already submitted these details in ' + suggestionLabel(existing) + '. Check My suggestions.')
    }
    submissions.set(key, previous?.id ?? items.length + 1)
  }

  function canDuplicate(item: Suggestion, target: Suggestion) {
    return item !== target && suggestionTransitions[item.status].includes('Duplicate') && !originals.has(item.id)
      && target.status !== 'Duplicate' && target.status !== 'Declined'
  }

  function canLink(item: Suggestion, target: Suggestion) {
    return item !== target && target.id !== item.duplicateOf && !item.related.includes(target.id)
  }

  function applyVote(item: Suggestion, event: Extract<SuggestionEvent, { type: 'vote' }>) {
    if (!item.published.length) throw new SetupError('Suggestion unavailable.')
    if (!openForVoting(item)) throw new SetupError('Voting is closed.')
    const previous = item.votes.get(event.actor)
    if (event.publicRevision !== publicRevision(item) || event.voteRevision !== (previous?.revision ?? 0) + 1) {
      throw new SetupError('Review the latest suggestion and your vote first.')
    }
    if (previous?.choice === event.choice) throw new SetupError('You already cast this vote.')
    if (previous?.choice === 'up') item.upvotes--
    if (event.choice === 'up') item.upvotes++
    item.votes.set(event.actor, { choice: event.choice, revision: event.voteRevision })
  }

  function applyChange(item: Suggestion, event: Exclude<SuggestionEvent, { type: 'submit' | 'vote' }>) {
    const { at, actor } = event
    if ('target' in event && lookup(event.target).history.length !== event.targetRevision) {
      throw new SetupError('Review the latest target suggestion first.')
    }
    switch (event.type) {
      case 'revise':
        if (actor !== item.author || item.status !== 'Pending Review') throw new SetupError('This suggestion cannot be revised.')
        remember(actor, event.input, item)
        item.input = event.input
        item.awaitingClarification = false
        item.notifications.push({ at, status: item.status, message: 'Revised suggestion received.' })
        break
      case 'clarify':
        if (item.status !== 'Pending Review' || item.awaitingClarification) {
          throw new SetupError('Clarification is unavailable for this suggestion.')
        }
        item.awaitingClarification = true
        item.notifications.push({ at, status: item.status, message: event.explanation })
        break
      case 'duplicate':
      case 'transition': {
        const status = event.type === 'duplicate' ? 'Duplicate' : event.status
        if (!suggestionTransitions[item.status].includes(status) || (status === 'Duplicate' && event.type !== 'duplicate')) {
          throw new SetupError('Choose an available status transition.')
        }
        if (item.awaitingClarification && status === 'Published') throw new SetupError('Wait for the author to revise first.')
        if (event.type === 'duplicate') {
          if (!canDuplicate(item, lookup(event.target))) throw new SetupError('Choose a valid original without duplicate chains.')
          item.duplicateOf = event.target
          originals.add(event.target)
          item.related = item.related.filter(id => id !== event.target)
        }
        item.awaitingClarification = false
        item.status = status
        item.notifications.push({ at, status, message: event.explanation })
        if (status === 'Published' || item.published.length) item.published.push({ at, status })
        break
      }
      case 'link':
        if (!canLink(item, lookup(event.target))) throw new SetupError('Choose a different suggestion that is not already linked.')
        item.related.push(event.target)
        break
      case 'note':
        break
      case 'respond':
        if (!item.published.length) throw new SetupError('Publish the suggestion before posting a public response.')
        item.responses.push({ at, message: event.response })
        break
    }
    // Vote events have their own revisions and never appear in staff history.
    item.history.push({ ...event, revision: item.history.length + 1 })
  }

  // The storage sequence orders all events, including independent votes. Rebuild projections on replay.
  function apply(event: SuggestionEvent) {
    const { id, actor, at, revision } = event
    if (at < (events.at(-1)?.at ?? 0)) throw new SetupError('Check the suggestions clock.')
    if (event.type === 'submit') {
      if (id !== items.length + 1 || revision !== 1) throw new SetupError('Invalid submission sequence.')
      remember(actor, event.input)
      items.push({
        id, author: actor, input: event.input, status: 'Pending Review', awaitingClarification: false,
        duplicateOf: null, related: [], sequence: 1, history: [event], votes: new Map(), upvotes: 0,
        notifications: [{ at, status: 'Pending Review', message: 'Suggestion received.' }],
        published: [], responses: [],
      })
    } else {
      const item = lookup(id)
      if (revision !== item.sequence + 1) throw new SetupError('Invalid suggestion revision.')
      if (event.type === 'vote') applyVote(item, event)
      else applyChange(item, event)
      item.sequence = revision
    }
    events.push(event)
  }

  const parsed = suggestionState.safeParse(state)
  if (!parsed.success) throw new SetupError('Invalid suggestion history.')
  try {
    for (const event of parsed.data.events) apply(event)
  } catch {
    throw new SetupError('Invalid suggestion history.')
  }

  function record(actor: string, id: number, revision: number, action: Action) {
    const at = now()
    if (!timestamp.safeParse(at).success) throw new SetupError('Check the suggestions clock.')
    const result = suggestionEvent.safeParse({ ...action, id, revision, actor, at })
    if (!result.success) {
      if (action.type === 'submit' || action.type === 'revise') {
        throw new SetupError('Check title (1–120), description (1–2,000), problem and improvement (1–1,000 each) and optional category (1–60). Omit suggestion IDs.')
      }
      if (action.type === 'vote') throw new SetupError('Choose an upvote or downvote on the latest suggestion.')
      throw new SetupError('Check the suggestion action. Use 1–1,000 characters for messages and omit suggestion IDs from member-facing text.')
    }
    apply(result.data)
  }

  function edit(actor: string, id: number, expectedRevision: number, action: Action) {
    const author = action.type === 'revise'
    authorize(actor, author ? 'write' : 'edit')
    const item = lookup(id, author ? actor : undefined)
    if (expectedRevision !== (author ? item.notifications.length : item.history.length)) {
      throw new SetupError('Review the latest suggestion first.')
    }
    record(actor, id, item.sequence + 1, action)
  }

  function summary(item: Suggestion) {
    const { id, input, author, history, status, awaitingClarification } = item
    return {
      id, label: suggestionLabel(id), title: input.title, author, status, awaitingClarification,
      review: status === 'Pending Review' && !awaitingClarification, published: !!item.published.length,
      revision: history.length, createdAt: history[0].at, updatedAt: history.at(-1)!.at,
    }
  }

  function visibleLinks(item: Suggestion) {
    const visible = (id: number) => lookup(id).published.length > 0
    return {
      related: item.related.filter(visible),
      duplicateOf: item.duplicateOf && visible(item.duplicateOf) ? item.duplicateOf : null,
    }
  }

  function authorView(item: Suggestion) {
    const { id, input, status, notifications, awaitingClarification, responses } = item
    return structuredClone({
      id, label: suggestionLabel(id), input, status, notifications, awaitingClarification, responses,
      canRevise: status === 'Pending Review', revision: notifications.length,
      createdAt: notifications[0].at, updatedAt: notifications.at(-1)!.at, ...visibleLinks(item),
    })
  }

  function totals(item: Suggestion) {
    return { upvotes: item.upvotes, downvotes: item.votes.size - item.upvotes }
  }

  function publicView(item: Suggestion, actor: string) {
    const { id, input, status, published, responses } = item
    const vote = item.votes.get(actor)
    return structuredClone({
      id, label: suggestionLabel(id), input, status, revision: publicRevision(item),
      publishedAt: published[0].at, history: published, responses, ...visibleLinks(item),
      ...totals(item), vote: vote?.choice ?? null, voteRevision: vote?.revision ?? 0, canVote: openForVoting(item),
    })
  }

  function targets(actor: string, id: number, allowed: (item: Suggestion, target: Suggestion) => boolean) {
    authorize(actor, 'manage')
    const item = lookup(id)
    return items.filter(target => allowed(item, target)).map(({ id, input, history }) => ({
      id, label: suggestionLabel(id), title: input.title, revision: history.length,
    }))
  }

  const service = {
    submit(actor: string, input: SuggestionInput) {
      authorize(actor, 'write')
      const id = items.length + 1
      record(actor, id, 1, { type: 'submit', input })
      return id
    },

    revise(actor: string, id: number, expectedRevision: number, input: SuggestionInput) {
      edit(actor, id, expectedRevision, { type: 'revise', input })
      return expectedRevision + 1
    },

    clarify(actor: string, id: number, expectedRevision: number, explanation: string) {
      edit(actor, id, expectedRevision, { type: 'clarify', explanation })
    },

    transition(actor: string, id: number, expectedRevision: number, status: SuggestionStatus, explanation: string) {
      edit(actor, id, expectedRevision, { type: 'transition', status, explanation })
    },

    duplicate(actor: string, id: number, expectedRevision: number, target: number, explanation: string, targetRevision: number) {
      edit(actor, id, expectedRevision, { type: 'duplicate', target, explanation, targetRevision })
    },

    link(actor: string, id: number, expectedRevision: number, target: number, targetRevision: number) {
      edit(actor, id, expectedRevision, { type: 'link', target, targetRevision })
    },

    note(actor: string, id: number, expectedRevision: number, note: string) {
      edit(actor, id, expectedRevision, { type: 'note', note })
    },

    respond(actor: string, id: number, expectedRevision: number, response: string) {
      edit(actor, id, expectedRevision, { type: 'respond', response })
    },

    vote(actor: string, id: number, expectedRevision: number, expectedVoteRevision: number, choice: SuggestionVote) {
      authorize(actor, 'write')
      const item = lookup(id)
      if (!item.published.length) throw new SetupError('Suggestion unavailable.')
      if (expectedVoteRevision !== (item.votes.get(actor)?.revision ?? 0)) {
        throw new SetupError('Review the latest suggestion and your vote first.')
      }
      record(actor, id, item.sequence + 1, {
        type: 'vote', publicRevision: expectedRevision, voteRevision: expectedVoteRevision + 1, choice,
      })
    },

    mine(actor: string) {
      authorize(actor, 'read')
      return items.filter(item => item.author === actor).map(authorView)
    },

    track(actor: string, id: number) {
      authorize(actor, 'read')
      return authorView(lookup(id, actor))
    },

    // Search only approved fields in stable ID order. A match never inspects staff or author messages.
    published(actor: string, filters: SuggestionQuery = {}) {
      authorize(actor, 'read')
      const parsed = suggestionQuery.safeParse(filters)
      if (!parsed.success) throw new SetupError('Check the suggestion search text, status and category.')
      const { query, status, category } = parsed.data
      const terms = normalize(query ?? '').split(' ').filter(Boolean)
      return items.filter(item => {
        if (!item.published.length || (status && status !== item.status)) return false
        const { input } = item
        if (category && normalize(category) !== normalize(input.category ?? '')) return false
        if (!terms.length) return true
        const content = normalize([suggestionLabel(item.id), input.title, input.description, input.problem,
          input.improvement, input.category, ...item.responses.map(response => response.message)].join(' '))
        return terms.every(term => content.includes(term))
      }).map(item => publicView(item, actor))
    },

    queue(actor: string) {
      authorize(actor, 'manage')
      return items.map(summary)
    },

    manage(actor: string, id?: number) {
      authorize(actor, 'manage')
      const selected = id === undefined ? items : [lookup(id)]
      return selected.map(item => structuredClone({
        ...summary(item), input: item.input, duplicateOf: item.duplicateOf, related: item.related, ...totals(item),
      }))
    },

    duplicateTargets(actor: string, id: number) {
      return targets(actor, id, canDuplicate)
    },

    relatedTargets(actor: string, id: number) {
      return targets(actor, id, canLink)
    },

    history(actor: string, id: number) {
      authorize(actor, 'manage')
      return structuredClone(lookup(id).history)
    },
  }

  return { service, snapshot: (): SuggestionState => structuredClone({ version: 1, events }) }
}

export function createSuggestions(profiles: readonly Profile[], muted: (actor: string) => boolean,
  now: () => number, extensions?: Extensions) {
  return restoreSuggestions(profiles, muted, now, extensions, { version: 1, events: [] }).service
}

export type Suggestions = ReturnType<typeof createSuggestions>
export type PublishedSuggestion = ReturnType<Suggestions['published']>[number]
