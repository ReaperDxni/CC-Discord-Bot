import { z } from 'zod'
import { requireExtensionWrite, SetupError, type Extensions } from '@reaperdxni/discord-core'
import { selectWinners, type RandomIndex } from './giveaway-draw.ts'

export const giveawayStatuses = ['Draft', 'Scheduled', 'Active', 'Ended', 'Drawn', 'Cancelled'] as const
export type GiveawayStatus = typeof giveawayStatuses[number]
export type GiveawayProfile = { id: string, staff: boolean, roleIds: readonly string[] }

const key = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const distinctKeys = z.array(key).refine(ids => new Set(ids).size === ids.length)
const roleIds = distinctKeys.max(249)
const sequence = z.int().positive()
const timestamp = z.int().nonnegative()
function line(max: number) {
  return z.string().trim().min(1).max(max).regex(/^[^\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]+$/u)
    .refine(value => !!value.replace(/\p{Cf}/gu, '').trim())
}

export const giveawayInput = z.strictObject({
  title: line(100), prize: line(500), startsAt: timestamp, endsAt: timestamp, winnerCount: sequence.max(100),
  requiredRoleIds: roleIds.default([]), excludedRoleIds: roleIds.default([]),
}).refine(input => input.startsAt < input.endsAt && !input.requiredRoleIds.some(id => input.excludedRoleIds.includes(id)))

const rerollReason = line(500)
const metadata = { id: sequence, revision: sequence, actor: key, at: timestamp }
const result = { eligible: distinctKeys, winners: distinctKeys.min(1).max(100) }
export const giveawayEvent = z.discriminatedUnion('type', [
  z.strictObject({ ...metadata, type: z.literal('create'), input: giveawayInput }),
  z.strictObject({ ...metadata, type: z.literal('schedule') }),
  z.strictObject({ ...metadata, type: z.literal('activate') }),
  z.strictObject({ ...metadata, type: z.literal('end') }),
  z.strictObject({ ...metadata, type: z.literal('cancel') }),
  z.strictObject({ ...metadata, type: z.literal('enter'), entryRevision: sequence }),
  z.strictObject({ ...metadata, type: z.literal('withdraw'), entryRevision: sequence }),
  z.strictObject({ ...metadata, type: z.literal('draw'), ...result }),
  z.strictObject({ ...metadata, type: z.literal('reroll'), ...result, reason: rerollReason }),
])
export const giveawayState = z.strictObject({ version: z.literal(1), events: z.array(giveawayEvent) })
export type GiveawayInput = z.input<typeof giveawayInput>
export type GiveawayEvent = z.infer<typeof giveawayEvent>
export type GiveawayState = z.infer<typeof giveawayState>

export type GiveawayView = {
  id: number
  label: string
  input: z.output<typeof giveawayInput>
  status: GiveawayStatus
  participantCount: number
  entered: boolean
  entryRevision: number
  eligible: boolean
  canEnter: boolean
  canWithdraw: boolean
  won: boolean
  announcement: string | null
}

export type ManagedGiveaway = GiveawayView & {
  revision: number
  participants: string[]
  winners: string[]
  eligibleCount: number
  canSchedule: boolean
  canActivate: boolean
  canEnd: boolean
  canCancel: boolean
  canDraw: boolean
  canReroll: boolean
}

export type Giveaways = {
  create(actor: string, input: GiveawayInput): number
  schedule(actor: string, id: number, revision: number): void
  activate(actor: string, id: number, revision: number): void
  end(actor: string, id: number, revision: number): void
  cancel(actor: string, id: number, revision: number): void
  // Entries use a member's own revision, starting at zero, so unrelated registrations never invalidate a click.
  enter(actor: string, id: number, entryRevision: number): void
  withdraw(actor: string, id: number, entryRevision: number): void
  draw(actor: string, id: number, revision: number): string[]
  reroll(actor: string, id: number, revision: number, reason: string): string[]
  list(actor: string): GiveawayView[]
  manage(actor: string, id?: number): ManagedGiveaway[]
  history(actor: string, id: number): GiveawayEvent[]
}

type Item = {
  id: number
  input: z.output<typeof giveawayInput>
  status: GiveawayStatus
  published: boolean
  participants: Set<string>
  revisions: Map<string, number>
  winners: string[]
  priorWinners: Set<string>
  history: GiveawayEvent[]
}

export function giveawayLabel(id: number) {
  if (!sequence.safeParse(id).success) throw new SetupError('Giveaway unavailable.')
  return 'GIVE-' + String(id).padStart(4, '0')
}

function acceptsEntries({ status, input }: Item, at: number) {
  return status === 'Active' && input.startsAt <= at && at < input.endsAt
}

// The clock gates registration even if staff have not recorded the end yet.
function transitions({ status, input }: Item, at: number) {
  const { startsAt, endsAt } = input
  return {
    schedule: status === 'Draft' && at < startsAt,
    activate: (status === 'Draft' || status === 'Scheduled') && startsAt <= at && at < endsAt,
    end: (status === 'Active' || status === 'Scheduled') && at >= endsAt,
    cancel: status !== 'Drawn' && status !== 'Cancelled',
    draw: status === 'Ended',
    reroll: status === 'Drawn',
  }
}

function matchesRoles({ input }: Item, profile: GiveawayProfile) {
  return input.requiredRoleIds.every(id => profile.roleIds.includes(id))
    && !input.excludedRoleIds.some(id => profile.roleIds.includes(id))
}

function roster(profiles: readonly GiveawayProfile[]) {
  const members = new Map<string, GiveawayProfile>()
  for (const profile of profiles) {
    if (!key.safeParse(profile.id).success || members.has(profile.id) || typeof profile.staff !== 'boolean'
      || !roleIds.safeParse(profile.roleIds).success) {
      throw new SetupError('Invalid or duplicate giveaway profile.')
    }
    members.set(profile.id, profile)
  }
  return members
}

function applyEntry(item: Item, event: Extract<GiveawayEvent, { type: 'enter' | 'withdraw' }>) {
  const { actor, at, entryRevision } = event
  if (!item.published) throw new SetupError('Giveaway unavailable.')
  if (!acceptsEntries(item, at)) throw new SetupError('Giveaway registration is closed.')
  if (entryRevision !== (item.revisions.get(actor) ?? 0) + 1) throw new SetupError('Review your latest entry first.')
  if (event.type === 'enter') {
    if (item.participants.has(actor)) throw new SetupError('You already entered this giveaway.')
    item.participants.add(actor)
  } else {
    if (!item.participants.delete(actor)) throw new SetupError('No giveaway entry found.')
  }
  item.revisions.set(actor, entryRevision)
}

function applyDraw(item: Item, event: Extract<GiveawayEvent, { type: 'draw' | 'reroll' }>) {
  // A past draw belongs to its original pool, even if roles, membership or timeouts have since changed.
  const pool = new Set(event.eligible)
  if (event.eligible.some(id => !item.participants.has(id) || item.priorWinners.has(id))
    || event.winners.length !== item.input.winnerCount || event.winners.some(id => !pool.has(id))) {
    throw new SetupError('Invalid giveaway draw.')
  }
  item.status = 'Drawn'
  item.winners = event.winners
  for (const winner of event.winners) item.priorWinners.add(winner)
}

// Trusted storage only. History preserves past permissions and pools. Browser commands must authorize each actor on replay.
export function restoreGiveaways(profiles: readonly GiveawayProfile[], muted: (actor: string) => boolean,
  now: () => number, extensions: Extensions | undefined, state: unknown, randomIndex?: RandomIndex,
  availableRoles?: ReadonlySet<string>) {
  roster(profiles)
  const items: Item[] = []
  const events: GiveawayEvent[] = []
  const submissions = new Set<string>()

  function authorize(actor: string, action: 'read' | 'manage' | 'write' | 'edit') {
    // Refresh trusted roles and staff status before each operation, including the draw.
    const members = roster(profiles)
    const profile = members.get(actor)
    if (!profile) throw new SetupError('Unknown giveaway profile.')
    if (action !== 'read' && muted(actor)) throw new SetupError('This profile is read-only during a timeout.')
    if ((action === 'manage' || action === 'edit') && !profile.staff) throw new SetupError('Choose an active staff profile.')
    if (action === 'write' || action === 'edit') requireExtensionWrite(extensions, 'giveaways')
    return { members, profile }
  }

  function lookup(id: number) {
    const item = Number.isSafeInteger(id) && id > 0 ? items[id - 1] : undefined
    if (!item) throw new SetupError('Giveaway unavailable.')
    return item
  }

  function checkTime(at: number) {
    if (!timestamp.safeParse(at).success || at < (events.at(-1)?.at ?? 0)) throw new SetupError('Check the giveaway clock.')
    return at
  }

  function apply(event: GiveawayEvent) {
    const { id, revision, at } = event
    checkTime(at)
    if (event.type === 'create') {
      const { input } = event
      if (id !== items.length + 1 || revision !== 1) throw new SetupError('Invalid giveaway sequence.')
      if (input.startsAt < at) throw new SetupError('Choose a start at or after the current time.')
      const signature = JSON.stringify([input.title.normalize('NFKC').toLowerCase(), input.startsAt, input.endsAt])
      if (submissions.has(signature)) throw new SetupError('A giveaway with this title and window already exists.')
      submissions.add(signature)
      items.push({
        id, input, status: 'Draft', published: false, participants: new Set(), revisions: new Map(),
        winners: [], priorWinners: new Set(), history: [event],
      })
    } else {
      const item = lookup(id)
      if (revision !== item.history.length + 1) throw new SetupError('Review the latest giveaway first.')
      if (event.type === 'enter' || event.type === 'withdraw') {
        applyEntry(item, event)
      } else {
        if (!transitions(item, at)[event.type]) throw new SetupError('Check the giveaway status and time window.')
        switch (event.type) {
          case 'schedule':
            item.status = 'Scheduled'
            item.published = true
            break
          case 'activate':
            item.status = 'Active'
            item.published = true
            break
          case 'end':
            item.status = 'Ended'
            break
          case 'cancel':
            item.status = 'Cancelled'
            break
          case 'draw':
          case 'reroll':
            applyDraw(item, event)
            break
        }
      }
      item.history.push(event)
    }
    events.push(event)
  }

  const parsed = giveawayState.safeParse(state)
  if (!parsed.success) throw new SetupError('Invalid giveaway history.')
  try {
    for (const event of parsed.data.events) apply(event)
  } catch {
    throw new SetupError('Invalid giveaway history.')
  }

  function pool(item: Item, members: Map<string, GiveawayProfile>) {
    return [...item.participants].filter(id => {
      const profile = members.get(id)
      return profile && !item.priorWinners.has(id) && !muted(id) && matchesRoles(item, profile)
    })
  }

  function participate(actor: string, id: number, entryRevision: number, type: 'enter' | 'withdraw') {
    const { profile } = authorize(actor, 'write')
    const item = lookup(id)
    if (!item.published) throw new SetupError('Giveaway unavailable.')
    if (entryRevision !== (item.revisions.get(actor) ?? 0)) throw new SetupError('Review your latest entry first.')
    if (type === 'enter' && !matchesRoles(item, profile)) throw new SetupError('Check the required and excluded roles.')
    apply({ actor, at: now(), id, type, revision: item.history.length + 1, entryRevision: entryRevision + 1 })
  }

  function edit(actor: string, id: number, expected: number) {
    const { members } = authorize(actor, 'edit')
    const item = lookup(id)
    const at = checkTime(now())
    if (expected !== item.history.length) throw new SetupError('Review the latest giveaway first.')
    return { item, members, metadata: { id, actor, at, revision: expected + 1 } }
  }

  function transition(actor: string, id: number, expected: number, type: 'schedule' | 'activate' | 'end' | 'cancel') {
    const { metadata } = edit(actor, id, expected)
    apply({ ...metadata, type })
  }

  function draw(actor: string, id: number, expected: number,
    action: { type: 'draw' } | { type: 'reroll', reason: string }) {
    const { item, members, metadata } = edit(actor, id, expected)
    if (!transitions(item, metadata.at)[action.type]) throw new SetupError('Check the giveaway status before drawing.')
    if (action.type === 'reroll') {
      const result = rerollReason.safeParse(action.reason)
      if (!result.success) throw new SetupError('Enter a reroll reason of 1–500 characters.')
      action = { type: 'reroll', reason: result.data }
    }
    const eligible = pool(item, members)
    const winners = selectWinners(eligible, item.input.winnerCount, randomIndex)
    apply({ ...metadata, ...action, eligible, winners })
    return winners.slice()
  }

  function view(item: Item, profile: GiveawayProfile, at: number): GiveawayView {
    const { id, input, status, participants, revisions, winners } = item
    const entered = participants.has(profile.id)
    const active = !muted(profile.id)
    const eligible = active && matchesRoles(item, profile)
    const open = extensions?.giveaways === true && acceptsEntries(item, at) && active
    const won = winners.includes(profile.id)
    const kind = item.history.at(-1)?.type === 'reroll' ? 'reroll' : 'draw'
    const announcement = winners.length
      ? 'Simulated ' + kind + ' for ' + giveawayLabel(id) + ' · Winners selected: ' + winners.length
        + (won ? '. You won!' : entered ? '. You were not selected.' : '.')
      : null
    return {
      id, label: giveawayLabel(id), input: structuredClone(input), status, participantCount: participants.size,
      entered, entryRevision: revisions.get(profile.id) ?? 0, eligible, canEnter: open && !entered && eligible,
      canWithdraw: open && entered, won, announcement,
    }
  }

  const service: Giveaways = {
    create(actor, input) {
      authorize(actor, 'edit')
      const result = giveawayInput.safeParse(input)
      if (!result.success) {
        throw new SetupError('Check title (1–100), fictional prize (1–500), start before end, 1–100 winners and distinct role IDs.')
      }
      const roles = [...result.data.requiredRoleIds, ...result.data.excludedRoleIds]
      if (availableRoles && roles.some(id => !availableRoles.has(id))) {
        throw new SetupError('Select existing giveaway roles from the permission fixture.')
      }
      const id = items.length + 1
      apply({ type: 'create', id, revision: 1, actor, at: now(), input: result.data })
      return id
    },
    schedule: (actor, id, revision) => transition(actor, id, revision, 'schedule'),
    activate: (actor, id, revision) => transition(actor, id, revision, 'activate'),
    end: (actor, id, revision) => transition(actor, id, revision, 'end'),
    cancel: (actor, id, revision) => transition(actor, id, revision, 'cancel'),
    enter: (actor, id, revision) => participate(actor, id, revision, 'enter'),
    withdraw: (actor, id, revision) => participate(actor, id, revision, 'withdraw'),
    draw: (actor, id, revision) => draw(actor, id, revision, { type: 'draw' }),
    reroll: (actor, id, revision, reason) => draw(actor, id, revision, { type: 'reroll', reason }),
    list(actor) {
      const { profile } = authorize(actor, 'read')
      const at = checkTime(now())
      return items.filter(item => item.published).map(item => view(item, profile, at))
    },
    manage(actor, id) {
      const { profile, members } = authorize(actor, 'manage')
      const at = checkTime(now())
      return (id === undefined ? items : [lookup(id)]).map(item => {
        const eligibleCount = pool(item, members).length
        const enough = eligibleCount >= item.input.winnerCount
        const enabled = extensions?.giveaways === true
        const allowed = transitions(item, at)
        return {
          ...view(item, profile, at), revision: item.history.length, participants: [...item.participants],
          winners: item.winners.slice(), eligibleCount, canSchedule: enabled && allowed.schedule,
          canActivate: enabled && allowed.activate, canEnd: enabled && allowed.end, canCancel: enabled && allowed.cancel,
          canDraw: enabled && allowed.draw && enough, canReroll: enabled && allowed.reroll && enough,
        }
      })
    },
    history(actor, id) {
      authorize(actor, 'manage')
      return structuredClone(lookup(id).history)
    },
  }

  return { service, snapshot: (): GiveawayState => structuredClone({ version: 1, events }) }
}

export function createGiveaways(profiles: readonly GiveawayProfile[], muted: (actor: string) => boolean,
  now: () => number, extensions?: Extensions, randomIndex?: RandomIndex) {
  return restoreGiveaways(profiles, muted, now, extensions, { version: 1, events: [] }, randomIndex).service
}
