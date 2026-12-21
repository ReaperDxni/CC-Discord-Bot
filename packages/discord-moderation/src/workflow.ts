import { z } from 'zod'
import { eligibleModerationTarget } from '@reaperdxni/discord-core/bot'
import { SetupError } from '@reaperdxni/discord-core'

const name = z.string().min(1)
const idSchema = z.int().positive()
const time = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER)
const duration = z.int().min(1).max(1440)
const reason = z.string().trim().min(1).max(500).regex(/^[^\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]+$/u)
const warning = z.strictObject({ type: z.literal('warning'), reason })
const timeout = z.strictObject({ type: z.literal('timeout'), reason, minutes: duration })
const decision = z.discriminatedUnion('type', [warning, timeout])
const finalNote = { note: reason.optional() }
const resolution = z.discriminatedUnion('type', [
  warning.extend(finalNote), timeout.extend(finalNote), z.strictObject({ type: z.literal('dismissal'), reason, ...finalNote }),
])
const outcome = z.strictObject({ type: z.enum(['upheld', 'overturned']), reason })
const filters = z.strictObject({
  member: name.optional(),
  type: z.enum(['report', 'warning', 'timeout', 'dismissal']).optional(),
  status: z.enum(['open', 'claimed', 'investigating', 'dismissed', 'active', 'expired', 'revoked', 'appealed']).optional(),
})
const stamp = z.strictObject({ actor: name, at: time })
const statement = stamp.extend({ reason })
const reportDetails = statement.extend({ claim: stamp.optional(), notes: z.array(statement) })
const appealDetails = statement.extend({ outcome: outcome.extend(stamp.shape).optional() })
const record = statement.extend({
  id: idSchema, target: name, type: filters.shape.type.unwrap(), expires: time.nullable(),
  reversal: statement.optional(), report: reportDetails.optional(), appeal: appealDetails.optional(),
}).refine(entry => (entry.type === 'timeout' ? entry.expires !== null && entry.expires > entry.at : entry.expires === null)
  && (entry.type !== 'report' && entry.type !== 'dismissal' || !!entry.report && !entry.appeal && !entry.reversal))

export type Profile = { id: string, staff: boolean, rank: number, protected: boolean, timedOut: boolean }
export type Decision = z.infer<typeof decision>
export type Resolution = z.infer<typeof resolution>
export type AppealOutcome = z.infer<typeof outcome>
export type CaseFilters = z.infer<typeof filters>
export type RecordEntry = z.infer<typeof record>
export type CaseStatus = NonNullable<CaseFilters['status']>
export type CaseEvent = {
  type: 'reported' | 'claimed' | 'investigated' | Resolution['type'] | 'appealed' | AppealOutcome['type'] | 'revoked',
  actor: string, at: number, reason?: string,
}
export type CaseView = RecordEntry & { status: CaseStatus, events: CaseEvent[], assignee?: string }
export type OwnDecision = Pick<RecordEntry, 'id' | 'at' | 'reason' | 'expires' | 'appeal' | 'reversal'> &
  { type: Decision['type'], status: CaseStatus }
export type Casebook = ReturnType<typeof createCasebook>

export function validCaseText(value: string) {
  return reason.safeParse(value).success
}

function validate<T>(schema: z.ZodType<T>, input: unknown, message = 'Invalid moderation input.'): T {
  const result = schema.safeParse(input)
  if (!result.success) throw new SetupError(message)
  return result.data
}

// Derive events from the original statements so legacy decisions need no migration.
function timeline(entry: RecordEntry): CaseEvent[] {
  const events: CaseEvent[] = []
  function add(type: CaseEvent['type'], { actor, at, reason }: Omit<CaseEvent, 'type'>) {
    events.push({ type, actor, at, ...(reason === undefined ? {} : { reason }) })
  }
  if (entry.report) {
    add('reported', entry.report)
    if (entry.report.claim) add('claimed', entry.report.claim)
    for (const note of entry.report.notes) add('investigated', note)
  }
  if (entry.type !== 'report') add(entry.type, entry)
  if (entry.appeal) {
    add('appealed', entry.appeal)
    if (entry.appeal.outcome) add(entry.appeal.outcome.type, entry.appeal.outcome)
  }
  if (entry.reversal && entry.appeal?.outcome?.type !== 'overturned') add('revoked', entry.reversal)
  return events
}

// Exercises start at zero. A persistent caller can supply a transaction time in minutes.
export function createCasebook(members: Profile[], cases: RecordEntry[] = [], start = 0) {
  const roster = new Map(members.map(member => [member.id, { ...member }]))
  if (roster.size !== members.length) throw new SetupError('Duplicate moderation profile.')
  let minute = validate(time, start)
  for (const [index, entry] of cases.entries()) {
    validate(record, entry, 'Invalid moderation record.')
    if (entry.id !== index + 1) throw new SetupError('Inconsistent moderation record IDs.')
  }

  function active(entry: RecordEntry) {
    return !entry.reversal && (entry.expires === null || entry.expires > minute)
  }
  function status(entry: RecordEntry): CaseStatus {
    if (entry.type === 'report') {
      if (!entry.report?.claim) return 'open'
      return entry.report.notes.length ? 'investigating' : 'claimed'
    }
    if (entry.type === 'dismissal') return 'dismissed'
    if (entry.reversal) return 'revoked'
    if (entry.appeal && !entry.appeal.outcome) return 'appealed'
    return active(entry) ? 'active' : 'expired'
  }
  function muted(id: string) {
    return !!roster.get(id)?.timedOut || cases.some(entry =>
      entry.target === id && entry.type === 'timeout' && active(entry))
  }
  function profile(actor: string) {
    const member = roster.get(validate(name, actor))
    if (!member) throw new SetupError('Unknown member.')
    return member
  }
  function staff(actor: string) {
    const member = profile(actor)
    if (!member.staff || muted(actor)) throw new SetupError('Choose an active staff profile.')
    return member
  }
  function eligible(actor: string, target: string) {
    const moderator = staff(actor)
    const member = roster.get(target)
    return !!member && eligibleModerationTarget(moderator, member)
  }
  function reportTargets(actor: string) {
    const reporter = profile(actor)
    if (muted(actor)) return []
    const operators = reporter.staff ? [reporter] : [...roster.values()].filter(p => p.staff && !muted(p.id))
    return [...roster.values()].filter(p => p.id !== actor && operators.some(op => eligibleModerationTarget(op, p)))
      .map(p => p.id)
  }
  function existing(id: number) {
    const entry = cases[validate(idSchema, id) - 1]
    if (!entry) throw new SetupError('Case unavailable.')
    if (timeline(entry).at(-1)!.at > minute) throw new SetupError('Check the moderation clock.')
    return entry
  }
  function authorized(actor: string, id: number) {
    staff(actor)
    const entry = existing(id)
    if (!eligible(actor, entry.target)) throw new SetupError('Case unavailable.')
    return entry
  }
  function assigned(actor: string, id: number) {
    const entry = authorized(actor, id)
    if (entry.type !== 'report' || entry.report?.claim?.actor !== actor)
      throw new SetupError('Choose an open report assigned to you.')
    return entry
  }
  function actionFields(actor: string, target: string, action: Resolution) {
    if (action.type === 'timeout' && muted(target)) throw new SetupError('This member already has a timeout.')
    return { actor, target, type: action.type, reason: action.reason, at: minute,
      expires: action.type === 'timeout' ? validate(time, minute + action.minutes) : null }
  }
  function search(actor: string, input: CaseFilters = {}): CaseView[] {
    staff(actor)
    const { member, type, status: state } = validate(filters, input)
    return cases.filter(entry => eligible(actor, entry.target) && (!member || entry.target === member)
      && (!type || entry.type === type) && (!state || status(entry) === state))
      .map(entry => ({ ...structuredClone(entry), status: status(entry), events: timeline(entry),
        assignee: entry.report?.claim?.actor })).reverse()
  }
  return {
    muted, reportTargets, search,
    get minute() { return minute },
    targets(actor: string) {
      staff(actor)
      return [...roster.keys()].filter(target => eligible(actor, target))
    },
    issue(actor: string, target: string, input: Decision) {
      if (!eligible(actor, target)) throw new SetupError('This profile cannot moderate the selected member.')
      const action = validate(decision, input, 'Enter a reason (1–500 characters) and a valid duration for timeouts.')
      const id = cases.length + 1
      cases.push({ id, ...actionFields(actor, target, action) })
      return id
    },
    history(actor: string) { return search(actor) },
    revoke(actor: string, id: number, explanation: string) {
      const entry = authorized(actor, id)
      if (status(entry) !== 'active') throw new SetupError('Active case unavailable.')
      entry.reversal = { actor, reason: validate(reason, explanation, 'Enter a reason for revocation (1–500 characters).'), at: minute }
    },
    advance(actor: string, minutes: number) {
      staff(actor)
      minute = validate(time, minute + validate(duration, minutes, 'Invalid time step.'))
    },
    report(actor: string, target: string, explanation: string) {
      if (!reportTargets(actor).includes(target)) throw new SetupError('Choose an eligible member to report.')
      const details = { actor, at: minute, reason: validate(reason, explanation, 'Enter report details (1–500 characters).') }
      const id = cases.length + 1
      cases.push({ id, ...details, target, type: 'report', expires: null, report: { ...details, notes: [] } })
      return id
    },
    claim(actor: string, id: number) {
      const entry = authorized(actor, id)
      if (entry.type !== 'report' || !entry.report || entry.report.claim) throw new SetupError('Report unavailable.')
      entry.report.claim = { actor, at: minute }
    },
    investigate(actor: string, id: number, note: string) {
      assigned(actor, id).report!.notes.push({
        actor, at: minute, reason: validate(reason, note, 'Enter an investigation note (1–500 characters).'),
      })
    },
    resolve(actor: string, id: number, input: Resolution) {
      const entry = assigned(actor, id)
      const action = validate(resolution, input, 'Check the decision reason, optional note and timeout duration.')
      // Check the entire action before committing either event. Only staff see the note.
      const fields = actionFields(actor, entry.target, action)
      if (action.note) entry.report!.notes.push({ actor, at: minute, reason: action.note })
      Object.assign(entry, fields)
    },
    ownDecisions(actor: string): OwnDecision[] {
      profile(actor)
      const decisions: OwnDecision[] = []
      for (const entry of cases) {
        const { target, id, type, at, reason, expires, reversal, appeal } = entry
        if (target !== actor || (type !== 'warning' && type !== 'timeout')) continue
        decisions.push({ id, type, at, reason, expires, status: status(entry),
          reversal: structuredClone(reversal), appeal: structuredClone(appeal) })
      }
      return decisions.reverse()
    },
    appeal(actor: string, id: number, explanation: string) {
      profile(actor)
      // Unknown and other members' case numbers must be indistinguishable.
      if (cases[validate(idSchema, id) - 1]?.target !== actor) throw new SetupError('Decision unavailable for appeal.')
      const entry = existing(id)
      if (status(entry) !== 'active' || entry.appeal)
        throw new SetupError('Decision unavailable for appeal.')
      entry.appeal = { actor, at: minute, reason: validate(reason, explanation, 'Enter an appeal reason (1–500 characters).') }
    },
    reviewAppeal(actor: string, id: number, input: AppealOutcome) {
      const entry = authorized(actor, id)
      if (!entry.appeal || entry.appeal.outcome) throw new SetupError('No pending appeal.')
      const result = validate(outcome, input, 'Choose an outcome and enter a review reason (1–500 characters).')
      const review = { actor, at: minute, reason: result.reason }
      entry.appeal.outcome = { ...review, type: result.type }
      if (result.type === 'overturned') entry.reversal = review
    },
  }
}
