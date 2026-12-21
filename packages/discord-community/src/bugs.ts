import { z } from 'zod'
import { requireExtensionWrite, SetupError, type Extensions } from '@reaperdxni/discord-core'
import { assessBug, assessBugForStaff, bugInput, triageCriteria, type BugInput, type TriageCriteria } from './bug-triage.ts'
import type { PublishedArticle } from './knowledge.ts'

export const bugStatuses = [
  'Submitted', 'Needs Information', 'Ready for Review', 'Confirmed', 'Investigating',
  'Fixed', 'Duplicate', 'Unable to Reproduce', 'Rejected', 'Closed',
] as const
export const bugPriorities = ['Low', 'Normal', 'High', 'Urgent'] as const
export type BugStatus = typeof bugStatuses[number]
export type BugPriority = typeof bugPriorities[number]
export type BugOptions = {
  criteria?: TriageCriteria
  published?: (actor: string) => readonly PublishedArticle[]
}

// Duplicate requires a private target. Only reporter revisions return to Submitted.
export const bugTransitions: Readonly<Record<BugStatus, readonly BugStatus[]>> = {
  Submitted: ['Needs Information', 'Ready for Review', 'Confirmed', 'Duplicate', 'Unable to Reproduce', 'Rejected'],
  'Needs Information': ['Ready for Review', 'Confirmed', 'Duplicate', 'Unable to Reproduce', 'Rejected'],
  'Ready for Review': ['Needs Information', 'Confirmed', 'Duplicate', 'Unable to Reproduce', 'Rejected'],
  Confirmed: ['Investigating', 'Fixed', 'Duplicate'],
  Investigating: ['Fixed', 'Unable to Reproduce', 'Duplicate'],
  Fixed: ['Closed'],
  Duplicate: ['Closed'],
  'Unable to Reproduce': ['Closed'],
  Rejected: ['Closed'],
  Closed: [],
}
for (const transitions of Object.values(bugTransitions)) Object.freeze(transitions)
Object.freeze(bugTransitions)

const profileId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const sequence = z.int().positive()
const timestamp = z.int().nonnegative()
const message = z.string().trim().min(1).max(1000)
  .refine(text => !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(text.replaceAll('\n', '')))
// A reporter-facing decision must never include a reference to a private report.
const explanation = message.refine(text => !/bug[\s\p{Pd}#_]*\d/iu.test(text.normalize('NFKC').replace(/\p{Cf}/gu, '')))
const metadata = { id: sequence, revision: sequence, at: timestamp, actor: profileId }
const eventSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...metadata, type: z.literal('submit'), input: bugInput }),
  z.strictObject({ ...metadata, type: z.literal('revise'), input: bugInput }),
  z.strictObject({ ...metadata, type: z.literal('confirm') }),
  z.strictObject({ ...metadata, type: z.literal('assign'), assignee: profileId.nullable() }),
  z.strictObject({ ...metadata, type: z.literal('prioritize'), priority: z.enum(bugPriorities) }),
  z.strictObject({ ...metadata, type: z.literal('note'), note: message }),
  z.strictObject({ ...metadata, type: z.literal('transition'), status: z.enum(bugStatuses), explanation }),
  z.strictObject({ ...metadata, type: z.literal('duplicate'), target: sequence, targetRevision: sequence.optional(), explanation }),
  z.strictObject({ ...metadata, type: z.literal('linkArticle'), articleId: sequence, articleRevision: sequence }),
])
const storage = z.strictObject({ version: z.literal(1), events: z.array(eventSchema) })
export type BugState = z.infer<typeof storage>
type Event = BugState['events'][number]
type Action<T = Event> = T extends Event ? Omit<T, keyof typeof metadata> : never
type Profile = { id: string, staff: boolean }
type Notice = { at: number, status: BugStatus, message: string }
type Report = {
  id: number
  input: BugInput
  reporter: string
  history: Event[]
  notifications: Notice[]
  status: BugStatus
  priority: BugPriority
  assignee: string | null
  duplicateOf: number | null
  confirmationSent: boolean
  articles: { id: number, revision: number }[]
  critical: boolean
}

export function bugLabel(id: number) {
  if (!sequence.safeParse(id).success) throw new SetupError('Report unavailable.')
  return 'BUG-' + String(id).padStart(4, '0')
}

function canRevise(status: BugStatus) {
  return status === 'Submitted' || status === 'Needs Information' || status === 'Ready for Review'
}

function resolved(status: BugStatus) {
  return ['Fixed', 'Duplicate', 'Unable to Reproduce', 'Rejected', 'Closed'].includes(status)
}

// Only the caller's own submissions participate in exact duplicate rejection.
function inputKey(input: BugInput) {
  return JSON.stringify({ ...input, evidence: (input.evidence ?? []).toSorted() }).normalize('NFKC').toLowerCase()
}

export function restoreBugReports(profiles: readonly Profile[], muted: (actor: string) => boolean,
  now: () => number, extensions: Extensions | undefined, state: unknown, options: BugOptions = {}) {
  const members = new Map<string, boolean>()
  for (const profile of profiles) {
    if (!profileId.safeParse(profile.id).success || typeof profile.staff !== 'boolean' || members.has(profile.id)) {
      throw new SetupError('Invalid or duplicate bug reporting profile.')
    }
    members.set(profile.id, profile.staff)
  }
  const settings = triageCriteria.safeParse(options.criteria ?? {})
  if (!settings.success) throw new SetupError('Check the bug triage thresholds and urgent terms.')
  const criteria = settings.data
  const published = options.published ?? (() => [])
  const reports: Report[] = []
  const events: Event[] = []
  const submissions = new Map<string, number>()

  function authorize(actor: string, action: 'read' | 'manage' | 'write' | 'edit') {
    if (!members.has(actor)) throw new SetupError('Unknown bug reporting profile.')
    if (action !== 'read' && muted(actor)) throw new SetupError('This profile is read-only during a timeout.')
    if ((action === 'manage' || action === 'edit') && !members.get(actor)) {
      throw new SetupError('Choose an active staff profile.')
    }
    if (action === 'write' || action === 'edit') requireExtensionWrite(extensions, 'bugs')
  }

  function lookup(id: number, owner?: string) {
    const report = Number.isSafeInteger(id) && id > 0 ? reports[id - 1] : undefined
    if (!report || (owner !== undefined && owner !== report.reporter)) throw new SetupError('Report unavailable.')
    return report
  }

  function checkInput(actor: string, input: BugInput, previous?: Report) {
    // Include earlier versions so a delayed retry cannot create a new report.
    const key = actor + ':' + inputKey(input)
    const existing = submissions.get(key)
    if (existing && (existing !== previous?.id || inputKey(previous.input) === inputKey(input))) {
      const { id, status } = lookup(existing, actor)
      const guidance = canRevise(status) ? 'Revise that report to add information.'
        : 'Its status is ' + status + '. View the report for details.'
      throw new SetupError('You already submitted these details in ' + bugLabel(id) + '. ' + guidance)
    }
    const urgent = assessBug(input, { criteria }).urgent
    submissions.set(key, previous?.id ?? reports.length + 1)
    return urgent
  }

  function canConfirm(report: Report) {
    return report.status === 'Duplicate' && !report.confirmationSent && report.duplicateOf !== null &&
      lookup(report.duplicateOf).reporter !== report.reporter
  }

  // Closed copies still constrain links. Check the same rules on display and write.
  function originalAllowed(report: Report) {
    const linked = new Set<number>()
    for (const other of reports) {
      if (other.duplicateOf === report.id) return () => false
      if (other.duplicateOf !== null && other.reporter === report.reporter) linked.add(other.duplicateOf)
    }
    return (target: Report) => target !== report && !resolved(target.status) && !linked.has(target.id)
  }

  // Replay chronological events rather than trusting saved statuses, notification
  // text or queue flags. Historical identities confer no current permissions.
  function apply(event: Event, replay = false) {
    const { id, actor, at, revision } = event
    if (at < (events.at(-1)?.at ?? 0)) throw new SetupError('Check the bug reporting clock.')
    if (event.type === 'submit') {
      if (id !== reports.length + 1 || revision !== 1) throw new SetupError('Invalid submission sequence.')
      const critical = checkInput(actor, event.input)
      reports.push({
        id, reporter: actor, input: event.input, status: 'Submitted', priority: 'Normal',
        assignee: null, duplicateOf: null, confirmationSent: false, articles: [], critical,
        history: [event], notifications: [{ at, status: 'Submitted', message: 'Report received.' }],
      })
    } else {
      const report = lookup(id)
      if (revision !== report.history.length + 1) throw new SetupError('Review the latest report first.')
      if (report.status === 'Closed') throw new SetupError('This report is closed.')
      switch (event.type) {
        case 'revise':
          if (report.reporter !== actor || !canRevise(report.status)) throw new SetupError('This report cannot be revised.')
          report.critical = checkInput(actor, event.input, report) || report.critical
          report.input = event.input
          report.status = 'Submitted'
          report.notifications.push({ at, status: report.status, message: 'Updated report received.' })
          break
        case 'confirm': {
          if (report.reporter !== actor || !canConfirm(report)) {
            throw new SetupError('This report is unavailable for confirmation.')
          }
          report.confirmationSent = true
          report.notifications.push({ at, status: report.status, message: 'Your confirmation was recorded.' })
          break
        }
        case 'assign':
          if (report.assignee === event.assignee) throw new SetupError('This assignment is unchanged.')
          report.assignee = event.assignee
          break
        case 'prioritize':
          if (report.priority === event.priority) throw new SetupError('This priority is unchanged.')
          report.priority = event.priority
          break
        case 'note':
          break
        case 'transition':
        case 'duplicate': {
          const status = event.type === 'duplicate' ? 'Duplicate' : event.status
          if (!bugTransitions[report.status].includes(status) || (status === 'Duplicate' && event.type !== 'duplicate')) {
            throw new SetupError('Choose an available status transition.')
          }
          if (event.type === 'duplicate') {
            const target = lookup(event.target)
            // Older histories predate target revisions. New decisions always require one.
            const legacy = replay && event.targetRevision === undefined
            if (!legacy && event.targetRevision !== target.history.length) {
              throw new SetupError('Review the latest target report first.')
            }
            if (!originalAllowed(report)(target)) {
              throw new SetupError('Choose an active original without duplicate chains or repeated links from this reporter.')
            }
            report.duplicateOf = target.id
          }
          report.status = status
          report.notifications.push({ at, status, message: event.explanation })
          break
        }
        case 'linkArticle':
          if (!['Confirmed', 'Investigating', 'Fixed'].includes(report.status)) {
            throw new SetupError('Confirm the bug before linking an article.')
          }
          if (report.articles.some(article => article.id === event.articleId && article.revision >= event.articleRevision)) {
            throw new SetupError('This article revision is already linked.')
          }
          report.articles = report.articles.filter(article => article.id !== event.articleId)
          report.articles.push({ id: event.articleId, revision: event.articleRevision })
          break
      }
      report.history.push(event)
    }
    events.push(event)
  }

  const parsed = storage.safeParse(state)
  if (!parsed.success) throw new SetupError('Invalid bug report history.')
  try {
    for (const event of parsed.data.events) apply(event, true)
  } catch {
    throw new SetupError('Invalid bug report history.')
  }

  function record(actor: string, id: number, revision: number, action: Action) {
    const at = now()
    if (!timestamp.safeParse(at).success) throw new SetupError('Check the bug reporting clock.')
    const result = eventSchema.safeParse({ ...action, id, revision, actor, at })
    if (!result.success) {
      if (action.type === 'submit' || action.type === 'revise') {
        throw new SetupError('Describe the bug and check the report fields and evidence references.')
      }
      if (action.type === 'transition' || action.type === 'duplicate') {
        throw new SetupError('Check the status and supply a reporter-facing explanation without private report IDs (1–1,000 characters).')
      }
      throw new SetupError('Check the requested bug report action and its details.')
    }
    apply(result.data)
  }

  function edit(actor: string, id: number, expectedRevision: number, staff: boolean) {
    authorize(actor, staff ? 'edit' : 'write')
    const report = lookup(id, staff ? undefined : actor)
    // Private changes must not invalidate an owner's form or expose a staff action count.
    if (expectedRevision !== (staff ? report.history.length : report.notifications.length)) {
      throw new SetupError('Review the latest report first.')
    }
    return report.history.length + 1
  }

  function reporterView(report: Report, articles: readonly PublishedArticle[]) {
    const { id, input, status, notifications } = report
    return structuredClone({
      id, label: bugLabel(id), input, status, revision: notifications.length,
      createdAt: notifications[0].at, updatedAt: notifications.at(-1)!.at,
      notifications, assessment: assessBug(input, { criteria, articles }), canRevise: canRevise(status),
      canConfirm: canConfirm(report),
      articles: report.articles.filter(link => articles.some(article => article.id === link.id && article.revision === link.revision)),
    })
  }

  // The dashboard can list and count reports in one pass without comparing
  // each report against every other report or loading the article catalog.
  function summary(report: Report) {
    const { id, input, status, reporter, history, priority, assignee } = report
    return {
      id, label: bugLabel(id), title: input.title, status, reporter, priority, assignee,
      revision: history.length, createdAt: history[0].at, updatedAt: history.at(-1)!.at,
      urgent: !resolved(status) && (report.critical || priority === 'Urgent'),
      review: status === 'Submitted' || status === 'Ready for Review',
    }
  }

  const service = {
    submit(actor: string, input: BugInput) {
      authorize(actor, 'write')
      const id = reports.length + 1
      record(actor, id, 1, { type: 'submit', input })
      return id
    },

    revise(actor: string, id: number, expectedRevision: number, input: BugInput) {
      const revision = edit(actor, id, expectedRevision, false)
      record(actor, id, revision, { type: 'revise', input })
      return expectedRevision + 1
    },

    // Confirm from the reporter's own copy, without granting access to the original.
    confirm(actor: string, id: number, expectedRevision: number) {
      const revision = edit(actor, id, expectedRevision, false)
      record(actor, id, revision, { type: 'confirm' })
    },

    assign(actor: string, id: number, expectedRevision: number, assignee: string | null) {
      const revision = edit(actor, id, expectedRevision, true)
      if (assignee !== null && (!members.get(assignee) || muted(assignee))) {
        throw new SetupError('Choose an active staff assignee.')
      }
      record(actor, id, revision, { type: 'assign', assignee })
    },

    prioritize(actor: string, id: number, expectedRevision: number, priority: BugPriority) {
      const revision = edit(actor, id, expectedRevision, true)
      record(actor, id, revision, { type: 'prioritize', priority })
    },

    note(actor: string, id: number, expectedRevision: number, note: string) {
      const revision = edit(actor, id, expectedRevision, true)
      record(actor, id, revision, { type: 'note', note })
    },

    transition(actor: string, id: number, expectedRevision: number, status: BugStatus, explanation: string) {
      const revision = edit(actor, id, expectedRevision, true)
      record(actor, id, revision, { type: 'transition', status, explanation })
    },

    duplicate(actor: string, id: number, expectedRevision: number, target: number, explanation: string, targetRevision: number) {
      const revision = edit(actor, id, expectedRevision, true)
      record(actor, id, revision, { type: 'duplicate', target, explanation, targetRevision })
    },

    linkArticle(actor: string, id: number, expectedRevision: number, articleId: number, articleRevision: number) {
      const revision = edit(actor, id, expectedRevision, true)
      if (!published(actor).some(article => article.id === articleId && article.revision === articleRevision)) {
        throw new SetupError('Published article unavailable.')
      }
      record(actor, id, revision, { type: 'linkArticle', articleId, articleRevision })
    },

    mine(actor: string) {
      authorize(actor, 'read')
      const articles = published(actor)
      return reports.filter(report => report.reporter === actor).map(report => reporterView(report, articles))
    },

    track(actor: string, id: number) {
      authorize(actor, 'read')
      return reporterView(lookup(id, actor), published(actor))
    },

    queue(actor: string) {
      authorize(actor, 'manage')
      return reports.map(summary)
    },

    duplicateTargets(actor: string, id: number) {
      authorize(actor, 'manage')
      const report = lookup(id)
      if (!bugTransitions[report.status].includes('Duplicate')) return []
      return reports.filter(originalAllowed(report)).map(({ id, input, history }) => ({
        id, label: bugLabel(id), title: input.title, revision: history.length,
      }))
    },

    manage(actor: string, id?: number) {
      authorize(actor, 'manage')
      const selected = id === undefined ? reports : [lookup(id)]
      const articles = published(actor)
      const candidates = reports.map(({ id, input }) => ({ id, input }))
      return selected.map(report => {
        const { id, input, duplicateOf } = report
        const row = summary(report)
        const confirmations = reports.filter(other => other.duplicateOf === id && other.confirmationSent).map(other => other.reporter)
        const assessment = assessBugForStaff(input, { currentId: id, reports: candidates, articles, criteria })
        if (row.urgent && report.critical && !assessment.urgent) {
          assessment.reasons.push('An earlier revision indicated critical impact. Review the report history.')
        }
        return structuredClone({ ...row, input, assessment, duplicateOf, confirmations, articles: report.articles })
      })
    },

    history(actor: string, id: number) {
      authorize(actor, 'manage')
      return structuredClone(lookup(id).history)
    },
  }

  return { service, snapshot: (): BugState => structuredClone({ version: 1, events }) }
}

export function createBugReports(profiles: readonly Profile[], muted: (actor: string) => boolean,
  now: () => number, extensions?: Extensions, options?: BugOptions) {
  return restoreBugReports(profiles, muted, now, extensions, { version: 1, events: [] }, options).service
}

export type BugReports = ReturnType<typeof createBugReports>
