import { type SelfRoleContext, parseExtensions, requireExtensionWrite, type Extensions, requireModuleWrite as requireModule, readJson, SetupError, type BotConfig, type BotModuleId } from '@reaperdxni/discord-core'
import {
  type TriageCriteria, createBugReports, createKnowledgeBase, createSuggestions, createActivities, restoreApplications,
  createUpdates, type UpdateContext, createSelfRoles, giveawayEvent, restoreGiveaways, type Giveaways, type GiveawayEvent, type practiceProfiles,
} from '@reaperdxni/discord-community'
import { createCasebook } from '@reaperdxni/discord-moderation'
import { createDesk } from '@reaperdxni/discord-tickets'

type Profile = ReturnType<typeof practiceProfiles>[number]
export const practiceByteLimit = 800_000
const actionLimit = 2000
const encoder = new TextEncoder()
const invalid = 'Invalid offline simulation. Check the file format and action history.'

export { requireModule }

// Store the positions used in the shrinking Fisher–Yates pool. Replaying only
// these positions lets us compare the resulting winners to the saved event.
// As with all offline exercises this checks consistency, not authenticity.
function selectionIndices(event: Extract<GiveawayEvent, { type: 'draw' | 'reroll' }>) {
  const pool = event.eligible.slice()
  return event.winners.map(winner => {
    const index = pool.indexOf(winner)
    if (index < 0) throw new SetupError(invalid)
    pool[index] = pool.at(-1)!
    pool.pop()
    return index
  })
}

// Always rebuild from the current roster. A file supplies inputs, never permissions
// or trusted outcomes. Only registered mutations can be replayed.
export function practiceSession(server: string, profiles: Profile[], source?: string, modules?: BotConfig['modules'], extensions?: Extensions, criteria?: TriageCriteria,
  availableRoles?: ReadonlySet<string>, roleContext?: SelfRoleContext, updateContext?: UpdateContext) {
  const cases = createCasebook(profiles)
  const tickets = createDesk(profiles, cases.muted)
  const activities = createActivities(profiles, cases.muted, () => cases.minute)
  const roster = profiles.map(p => [p.id, p.staff, p.enrolled, p.rank, p.protected, p.timedOut])
  const actions: unknown[][] = []
  const state = { version: 1, offline: true, server, roster, actions }
  const commands = new Map<string, (args: unknown[]) => void>()
  let bytes = encoder.encode(JSON.stringify(state)).length

  function append<R>(row: unknown[], apply: () => R) {
    const size = encoder.encode(JSON.stringify(row)).length + 1
    if (actions.length >= actionLimit || bytes + size > practiceByteLimit)
      throw new SetupError('Simulation full. Export your progress and start a new exercise.')
    const copy = structuredClone(row)
    const result = apply()
    actions.push(copy)
    bytes += size
    return result
  }

  function record<A extends unknown[], R>(module: BotModuleId | 'knowledgeBase' | 'bugs' | 'suggestions' | 'giveaways' | 'selfRoles' | 'updates' | null,
    name: string, arity: A['length'], fn: (...args: A) => R) {
    function run(args: A) {
      if (args.length !== arity) throw new SetupError(invalid)
      return append([name, ...args], () => fn(...args))
    }
    // Only the private import table can replay a disabled module's history.
    // Both paths run the same domain checks against this session's state.
    commands.set(name, args => run(args as A))
    return (...args: A) => {
      if (module === 'knowledgeBase' || module === 'bugs' || module === 'suggestions' || module === 'giveaways' || module === 'selfRoles' || module === 'updates')
        requireExtensionWrite(extensions, module)
      else if (module) requireModule(modules, module)
      return run(args)
    }
  }

  // The private replay table may restore historical writes even when the current switch is off.
  const knowledge = createKnowledgeBase(profiles, cases.muted, () => cases.minute, {
    ...parseExtensions(), knowledgeBase: true,
  })
  knowledge.create = record('knowledgeBase', 'knowledge.create', 2, knowledge.create)
  knowledge.revise = record('knowledgeBase', 'knowledge.revise', 4, knowledge.revise)
  knowledge.recover = record('knowledgeBase', 'knowledge.recover', 4, knowledge.recover)
  knowledge.publish = record('knowledgeBase', 'knowledge.publish', 3, knowledge.publish)
  knowledge.rate = record('knowledgeBase', 'knowledge.rate', 4, knowledge.rate)
  const bugs = createBugReports(profiles, cases.muted, () => cases.minute, {
    ...parseExtensions(), bugs: true,
  }, { criteria, published: knowledge.published })
  bugs.submit = record('bugs', 'bug.submit', 2, bugs.submit)
  bugs.revise = record('bugs', 'bug.revise', 4, bugs.revise)
  bugs.confirm = record('bugs', 'bug.confirm', 3, bugs.confirm)
  bugs.assign = record('bugs', 'bug.assign', 4, bugs.assign)
  bugs.prioritize = record('bugs', 'bug.prioritize', 4, bugs.prioritize)
  bugs.note = record('bugs', 'bug.note', 4, bugs.note)
  bugs.transition = record('bugs', 'bug.transition', 5, bugs.transition)
  const duplicate = bugs.duplicate
  bugs.duplicate = record('bugs', 'bug.duplicate', 6, duplicate)
  bugs.linkArticle = record('bugs', 'bug.linkArticle', 5, bugs.linkArticle)
  const suggestions = createSuggestions(profiles, cases.muted, () => cases.minute, {
    ...parseExtensions(), suggestions: true,
  })
  suggestions.submit = record('suggestions', 'suggestion.submit', 2, suggestions.submit)
  suggestions.revise = record('suggestions', 'suggestion.revise', 4, suggestions.revise)
  suggestions.clarify = record('suggestions', 'suggestion.clarify', 4, suggestions.clarify)
  suggestions.transition = record('suggestions', 'suggestion.transition', 5, suggestions.transition)
  suggestions.duplicate = record('suggestions', 'suggestion.duplicate', 6, suggestions.duplicate)
  suggestions.link = record('suggestions', 'suggestion.link', 5, suggestions.link)
  suggestions.note = record('suggestions', 'suggestion.note', 4, suggestions.note)
  suggestions.respond = record('suggestions', 'suggestion.respond', 4, suggestions.respond)
  suggestions.vote = record('suggestions', 'suggestion.vote', 5, suggestions.vote)
  // Keep the V1 roster unchanged. Role membership comes only from the current fixture.
  const members = profiles.map(({ id, staff, roleIds }) => ({ id, staff, roleIds: roleIds?.slice() ?? [] }))
  const now = () => cases.minute
  // Only private replay can use the enabled switch before the import finishes.
  const roleSwitch = { ...parseExtensions(), selfRoles: true }
  const selfRoles = roleContext && createSelfRoles(roleContext, cases.muted, now, roleSwitch)
  if (selfRoles) {
    selfRoles.add = record('selfRoles', 'selfRole.add', 3, selfRoles.add)
    selfRoles.remove = record('selfRoles', 'selfRole.remove', 3, selfRoles.remove)
  }
  const updateSwitch = { ...parseExtensions(), updates: true }
  const updates = updateContext && createUpdates(updateContext, cases.muted, now, updateSwitch)
  if (updates) {
    updates.saveTemplate = record('updates', 'update.saveTemplate', 3, updates.saveTemplate)
    updates.create = record('updates', 'update.create', 2, updates.create)
    updates.edit = record('updates', 'update.edit', 4, updates.edit)
    updates.review = record('updates', 'update.review', 3, updates.review)
    updates.schedule = record('updates', 'update.schedule', 4, updates.schedule)
    updates.publish = record('updates', 'update.publish', 3, updates.publish)
    updates.cancel = record('updates', 'update.cancel', 3, updates.cancel)
  }
  let selection: unknown[] = []
  let current = restoreGiveaways(members, cases.muted, now, { ...parseExtensions(), giveaways: true },
    { version: 1, events: [] }, () => {
      const position = selection.shift()
      if (typeof position !== 'number') throw new SetupError(invalid)
      return position
    }, availableRoles)

  function recordDraw<A extends [string, number, number, ...string[]]>(
    type: 'draw' | 'reroll', arity: A['length'], draw: (service: Giveaways, ...args: A) => string[],
  ) {
    const name = 'giveaway.' + type
    commands.set(name, args => {
      const event = giveawayEvent.parse(args[0])
      const indices = args[1]
      if (args.length !== 2 || event.type !== type || !Array.isArray(indices)
        || indices.length !== event.winners.length) throw new SetupError(invalid)
      append([name, event, indices], () => {
        const { actor, id, revision } = event
        selection = indices.slice()
        if (event.type === 'draw') current.service.draw(actor, id, revision - 1)
        else current.service.reroll(actor, id, revision - 1, event.reason)
        // Check even the non-winning participants and timestamp against the replayed event.
        const actual = current.service.history(actor, id).at(-1)
        if (JSON.stringify(giveawayEvent.parse(actual)) !== JSON.stringify(event)) throw new SetupError(invalid)
      })
    })
    return (...args: A) => {
      requireExtensionWrite(extensions, 'giveaways')
      if (args.length !== arity) throw new SetupError(invalid)
      // The exact row size is known only after sampling. Stage the operation on
      // trusted in-memory history so a full recorder cannot leave a hidden draw.
      const candidate = restoreGiveaways(members, cases.muted, now, extensions, current.snapshot(), undefined, availableRoles)
      const winners = draw(candidate.service, ...args)
      const event = giveawayEvent.parse(candidate.service.history(args[0], args[1]).at(-1))
      if (event.type !== type) throw new SetupError(invalid)
      return append([name, event, selectionIndices(event)], () => {
        current = candidate
        return winners
      })
    }
  }
  const giveaways: Giveaways = {
    create: record('giveaways', 'giveaway.create', 2, (actor, input) => current.service.create(actor, input)),
    schedule: record('giveaways', 'giveaway.schedule', 3, (...args) => current.service.schedule(...args)),
    activate: record('giveaways', 'giveaway.activate', 3, (...args) => current.service.activate(...args)),
    end: record('giveaways', 'giveaway.end', 3, (...args) => current.service.end(...args)),
    cancel: record('giveaways', 'giveaway.cancel', 3, (...args) => current.service.cancel(...args)),
    enter: record('giveaways', 'giveaway.enter', 3, (...args) => current.service.enter(...args)),
    withdraw: record('giveaways', 'giveaway.withdraw', 3, (...args) => current.service.withdraw(...args)),
    draw: recordDraw('draw', 3, (service, ...args) => service.draw(...args)),
    reroll: recordDraw('reroll', 4, (service, ...args) => service.reroll(...args)),
    list: actor => current.service.list(actor),
    manage: (actor, id) => current.service.manage(actor, id),
    history: (actor, id) => current.service.history(actor, id),
  }
  tickets.open = record('tickets', 'ticket.open', 2, tickets.open)
  tickets.act = record('tickets', 'ticket.act', 3, tickets.act)
  cases.issue = record('moderation', 'case.issue', 3, cases.issue)
  cases.revoke = record('moderation', 'case.revoke', 3, cases.revoke)
  cases.report = record('moderation', 'case.report', 3, cases.report)
  cases.claim = record('moderation', 'case.claim', 2, cases.claim)
  cases.investigate = record('moderation', 'case.investigate', 3, cases.investigate)
  cases.resolve = record('moderation', 'case.resolve', 3, cases.resolve)
  cases.appeal = record('moderation', 'case.appeal', 3, cases.appeal)
  cases.reviewAppeal = record('moderation', 'case.reviewAppeal', 3, cases.reviewAppeal)
  cases.advance = record(null, 'clock.advance', 2, cases.advance)
  activities.schedule = record('events', 'event.schedule', 2, activities.schedule)
  activities.register = record('events', 'event.register', 2, activities.register)
  activities.leave = record('events', 'event.leave', 2, activities.leave)
  activities.cancel = record('events', 'event.cancel', 2, activities.cancel)
  activities.ask = record('polls', 'poll.ask', 2, activities.ask)
  activities.vote = record('polls', 'poll.vote', 3, activities.vote)
  activities.close = record('polls', 'poll.close', 2, activities.close)
  const applications = restoreApplications(profiles, cases.muted, history => {
    if (source === undefined) return
    // Historical actions exist only in the import table. They still run all
    // original validations against the roster and timeout state at each step.
    record(null, 'application.submit', 2, history.submit)
    record(null, 'application.withdraw', 2, history.withdraw)
    record(null, 'application.review', 3, history.review)

    const data = readJson(source, practiceByteLimit, 'Simulation file exceeds 800 KB.')
    if (!data || typeof data !== 'object' || Object.keys(data).length !== 5 ||
        !('version' in data) || data.version !== 1 || !('offline' in data) || data.offline !== true ||
        !('actions' in data) || !Array.isArray(data.actions) || data.actions.length > actionLimit ||
        !('server' in data) || !('roster' in data)) throw new SetupError(invalid)
    if (server !== data.server || JSON.stringify(roster) !== JSON.stringify(data.roster))
      throw new SetupError('This simulation belongs to a different server or profile setup.')
    for (const row of data.actions) {
      if (!Array.isArray(row) || typeof row[0] !== 'string') throw new SetupError(invalid)
      const command = commands.get(row[0])
      if (!command) throw new SetupError(invalid)
      try {
        const args = row.slice(1)
        // Old exercises recorded only the original ID. Resolve it at this
        // point in replay and preserve the row size for near-limit saves.
        if (row[0] === 'bug.duplicate' && args.length === 5) {
          const [actor, id, revision, target, explanation] = args
          const original = bugs.duplicateTargets(actor, id).find(report => report.id === target)
          if (!original) throw new SetupError(invalid)
          append(row, () => duplicate(actor, id, revision, target, explanation, original.revision))
        } else command(args)
      } catch {
        if (row[0].startsWith('update.')) {
          throw new SetupError('Invalid offline simulation. An earlier update action cannot be replayed. ' +
            'Check the original channel permissions, notification roles and staff access, even if the destination changed.')
        }
        throw new SetupError(invalid)
      }
    }
  })
  // Only service-generated events cross this boundary. Resume with the configured
  // switch (including read-only view flags) and the standard secure random source.
  current = restoreGiveaways(members, cases.muted, now, extensions, current.snapshot(), undefined, availableRoles)
  updateSwitch.updates = extensions?.updates === true
  roleSwitch.selfRoles = extensions?.selfRoles === true
  const progress = {
    // Reserve room for creation, scheduling, activation, entry, end and draw.
    get latestPublication() { return cases.minute + Math.max(0, actionLimit - actions.length - 2) * 1440 },
    get latestGiveawayEnd() { return cases.minute + Math.max(0, actionLimit - actions.length - 7) * 1440 },
    get count() { return actions.length },
    serialize() { return JSON.stringify(state) },
  }
  return {
    cases, tickets, activities, applications, progress,
    bugs, bugsEnabled: extensions?.bugs === true,
    knowledge, knowledgeEnabled: extensions?.knowledgeBase === true,
    suggestions, suggestionsEnabled: extensions?.suggestions === true,
    selfRoles, selfRolesEnabled: roleSwitch.selfRoles,
    updates, updatesEnabled: extensions?.updates === true,
    giveaways, giveawaysEnabled: extensions?.giveaways === true,
  }
}
