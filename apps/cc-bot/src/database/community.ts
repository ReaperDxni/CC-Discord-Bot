import type { DatabaseSync } from 'node:sqlite'
import { requireModuleWrite, SetupError, type BotModuleId, type Config } from '@reaperdxni/discord-core'
import { auditPermissions, compareRoleAccess, type PermissionFixture, type ThreadScenario } from '@reaperdxni/discord-core/permissions'
import { createActivities, createApplications, planVerification, type Community } from '@reaperdxni/discord-community'
import { createCasebook } from '@reaperdxni/discord-moderation'
import { createDesk } from '@reaperdxni/discord-tickets'
import { communityProfiles, isOperatorRole, type PracticeBot } from '../practice.ts'
import { localUpdates } from './updates.ts'
import { localSelfRoles } from './self-roles.ts'
import { localGiveaways } from './giveaways.ts'
import { localSuggestions } from './suggestions.ts'
import { localBugs } from './bugs.ts'
import { localKnowledge } from './knowledge.ts'
import { records } from './records.ts'
import { runOne, transaction } from './schema.ts'

type Setup = {
  config: Config, fixture: PermissionFixture, settings: Community, threads: ThreadScenario[], bot?: PracticeBot,
}
type Desk = ReturnType<typeof createDesk>
type Cases = ReturnType<typeof createCasebook>
type Activities = ReturnType<typeof createActivities>
type Applications = ReturnType<typeof createApplications>

// The caller supplies the trusted sample roster. Database rows cannot declare staff or owners.
export function localCommunity(db: DatabaseSync, scope: string, setup: Setup, clock = Date.now) {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(scope)) throw new SetupError('Invalid community scope.')
  const { config, fixture, settings, threads, bot } = structuredClone(setup)
  const base = auditPermissions(config, fixture, threads)
  const store = records(db, scope)
  const registered = new Set(db.prepare('SELECT id FROM members WHERE scope=?').all(scope).map(row => row.id))
  const missing = fixture.members.filter(member => !registered.has(member.id))
  if (missing.length) transaction(db, true, () => {
    const insert = db.prepare('INSERT INTO members(scope,id,joined_at) VALUES (?,?,?) ON CONFLICT DO NOTHING')
    const at = clock()
    for (const member of missing) insert.run(scope, member.id, at)
  })

  function verification(actor: string) {
    const member = fixture.members.find(m => m.id === actor)
    if (!member) throw new SetupError('Unknown member.')
    const plan = planVerification(config, settings, { roleIds: member.roleIds, accepted: true, bot: false })
    if (plan.status !== 'assigned' && plan.status !== 'already-assigned') throw new SetupError('Verification unavailable.')
    const role = fixture.roles.find(item => item.id === plan.roleId)!
    const channel = base.members.find(m => m.id === actor)?.channels.find(c => c.channelId === plan.rulesChannelId)
    const impact = compareRoleAccess(config, fixture, actor, plan.roleId, threads)
    if (!channel?.permissions.ViewChannel?.allowed || !channel.permissions.ReadMessageHistory?.allowed ||
      isOperatorRole(plan.roleId, bot?.administration) || plan.roleId === bot?.administration.testerRoleId ||
      !impact.assignment.allowed || impact.changes.some(change => change.review) ||
      role.permissions.some(flag => ['Administrator', 'ManageRoles', 'ManageThreads'].includes(flag))) {
      throw new SetupError('Check rules access, bot hierarchy and verification role privileges.')
    }
    return plan
  }

  function state(at: number) {
    const active = structuredClone(fixture)
    const accepted = new Map<string, number>()
    for (const row of db.prepare('SELECT * FROM verifications WHERE scope=?').iterate(scope)) {
      const member = active.members.find(item => item.id === row.member)
      if (!member || row.role !== settings.verification?.roleId || row.channel !== settings.verification.rulesChannelId) continue
      // A stale grant must neither confer new access nor block unrelated work.
      try {
        member.roleIds = verification(member.id).roleIds
        accepted.set(member.id, Number(row.accepted_at))
      } catch (error) {
        if (!(error instanceof SetupError)) throw error
      }
    }
    const profiles = communityProfiles(config, active, bot?.administration)
    const entries = store.cases()
    const cases = createCasebook(profiles, entries, at / 60_000)
    function desk() {
      const { tickets, save } = store.tickets()
      return { service: createDesk(profiles, cases.muted, tickets), save }
    }
    function events() {
      const { events, save } = store.events()
      return { service: createActivities(profiles, cases.muted, () => cases.minute, events), save }
    }
    function polls() {
      const { polls, save } = store.polls()
      return { service: createActivities(profiles, cases.muted, () => cases.minute, undefined, polls), save }
    }
    return { active, accepted, profiles, cases, entries, desk, events, polls }
  }

  type State = ReturnType<typeof state>
  // Check membership and load current state under the same lock as the write and audit.
  // Domain services additionally enforce operation-specific staff, owner and timeout rules.
  function mutate<T>(module: BotModuleId, actor: string, write: (session: State, at: number) => T): T {
    // The configuration is a private snapshot. Disabled actions never need a write lock.
    requireModuleWrite(bot?.config.modules, module)
    return transaction(db, true, () => {
      const at = clock()
      const current = state(at)
      if (!current.profiles.some(profile => profile.id === actor)) throw new SetupError('Unknown member.')
      return write(current, at)
    })
  }
  function change<T extends number | null>(module: BotModuleId, actor: string, action: string,
    write: (session: State, at: number) => T) {
    return mutate(module, actor, (session, at) => {
      const id = write(session, at)
      if (id === null) return id // Idempotent no-op, nothing to audit.
      runOne(db, 'INSERT INTO audit(scope,at,actor,action,resource) VALUES (?,?,?,?,?)', scope, at, actor, action, id)
      return id
    })
  }
  function saveCase(actor: string, action: string, write: (cases: Cases) => number) {
    return change('moderation', actor, 'case.' + action, ({ cases, entries }) => {
      const id = write(cases)
      store.saveCase(id, entries[id - 1])
      return id
    })
  }
  function updateCase(actor: string, id: number, action: string, write: (cases: Cases) => void) {
    saveCase(actor, action, cases => {
      write(cases)
      return id
    })
  }
  function acceptRules(actor: string) {
    return mutate('verification', actor, (current, at) => {
      if (current.cases.muted(actor)) throw new SetupError('Cannot verify during a timeout.')
      if (current.accepted.has(actor)) return false
      const plan = verification(actor)
      runOne(db, `INSERT INTO verifications(scope,member,role,channel,accepted_at) VALUES (?,?,?,?,?)
        ON CONFLICT(scope,member) DO UPDATE SET role=excluded.role,channel=excluded.channel,accepted_at=excluded.accepted_at`,
        scope, actor, plan.roleId, plan.rulesChannelId, at)
      runOne(db, "INSERT INTO audit(scope,at,actor,action) VALUES (?,?,?,'rules.accept')", scope, at, actor)
      return true
    })
  }

  function view(actor: string) {
    return transaction(db, false, () => {
      const s = state(clock())
      const profile = s.profiles.find(p => p.id === actor)
      if (!profile) throw new SetupError('Unknown member.')
      const muted = s.cases.muted(actor)
      const staff = profile.staff && !muted
      return {
        roleIds: s.active.members.find(m => m.id === actor)!.roleIds,
        verifiedAt: s.accepted.get(actor) ?? null, muted,
        tickets: s.desk().service.list(actor),
        applications: createApplications(s.profiles, s.cases.muted, store.applications()).list(actor),
        events: s.events().service.events(actor), polls: s.polls().service.polls(actor),
        cases: staff ? s.cases.history(actor) : [],
      }
    })
  }
  return {
    acceptRules, view,
    selfRoles: localSelfRoles(db, scope, bot?.extensions, clock, state, bot?.notificationRoles && settings.verification
      ? { config: bot.notificationRoles.config, layout: config, threads, administration: bot.administration,
          verificationRoleId: settings.verification.roleId }
      : undefined),
    updates: localUpdates(db, scope, bot?.extensions, clock, state, {
      layout: config, threads, administration: bot?.administration,
      config: bot?.notificationRoles?.config, verificationRoleId: settings.verification?.roleId,
    }),
    giveaways: localGiveaways(db, scope, bot?.extensions, clock, state),
    suggestions: localSuggestions(db, scope, bot?.extensions, clock, state),
    bugs: localBugs(db, scope, bot?.extensions, clock, state, bot?.criteria),
    knowledge: localKnowledge(db, scope, bot?.extensions, clock, state),
    transcript(actor: string, id: number) {
      return transaction(db, false, () => state(clock()).desk().service.transcript(actor, id))
    },
    open(...args: Parameters<Desk['open']>) {
      return change('tickets', args[0], 'ticket.open', (s, at) => {
        const desk = s.desk()
        const id = desk.service.open(...args)
        desk.save(id, at)
        return id
      })
    },
    act(...args: Parameters<Desk['act']>) {
      change('tickets', args[0], 'ticket.' + args[2].type, (s, at) => {
        const desk = s.desk()
        desk.service.act(...args)
        desk.save(args[1], at)
        return args[1]
      })
    },
    search(...args: Parameters<Cases['search']>) {
      return transaction(db, false, () => state(clock()).cases.search(...args))
    },
    ownDecisions(...args: Parameters<Cases['ownDecisions']>) {
      return transaction(db, false, () => state(clock()).cases.ownDecisions(...args))
    },
    issue(...args: Parameters<Cases['issue']>) {
      return saveCase(args[0], args[2].type, cases => cases.issue(...args))
    },
    report(...args: Parameters<Cases['report']>) {
      return saveCase(args[0], 'report', cases => cases.report(...args))
    },
    revoke(...args: Parameters<Cases['revoke']>) {
      updateCase(args[0], args[1], 'revoke', cases => cases.revoke(...args))
    },
    claim(...args: Parameters<Cases['claim']>) {
      updateCase(args[0], args[1], 'claim', cases => cases.claim(...args))
    },
    investigate(...args: Parameters<Cases['investigate']>) {
      updateCase(args[0], args[1], 'investigate', cases => cases.investigate(...args))
    },
    resolve(...args: Parameters<Cases['resolve']>) {
      updateCase(args[0], args[1], 'resolve', cases => cases.resolve(...args))
    },
    appeal(...args: Parameters<Cases['appeal']>) {
      updateCase(args[0], args[1], 'appeal', cases => cases.appeal(...args))
    },
    reviewAppeal(...args: Parameters<Cases['reviewAppeal']>) {
      updateCase(args[0], args[1], 'reviewAppeal', cases => cases.reviewAppeal(...args))
    },
    schedule(...args: Parameters<Activities['schedule']>) {
      return change('events', args[0], 'event.schedule', s => {
        const events = s.events()
        const id = events.service.schedule(...args)
        events.save(id)
        return id
      })
    },
    cancel(actor: string, id: number) {
      change('events', actor, 'event.cancel', s => {
        const events = s.events()
        events.service.cancel(actor, id)
        events.save(id)
        return id
      })
    },
    register(actor: string, id: number) {
      change('events', actor, 'event.register', s => {
        s.events().service.register(actor, id)
        runOne(db, 'INSERT INTO registrations(scope,event,member) VALUES (?,?,?)', scope, id, actor)
        return id
      })
    },
    leave(actor: string, id: number) {
      change('events', actor, 'event.leave', s => {
        s.events().service.leave(actor, id)
        runOne(db, 'DELETE FROM registrations WHERE scope=? AND event=? AND member=?', scope, id, actor)
        return id
      })
    },
    ask(...args: Parameters<Activities['ask']>) {
      return change('polls', args[0], 'poll.ask', s => {
        const polls = s.polls()
        const id = polls.service.ask(...args)
        polls.save(id)
        return id
      })
    },
    vote(actor: string, id: number, choice: number | null) {
      change('polls', actor, 'poll.vote', s => {
        s.polls().service.vote(actor, id, choice)
        if (choice === null) {
          if (!db.prepare('SELECT 1 FROM votes WHERE scope=? AND poll=? AND member=?').get(scope, id, actor)) return null
          runOne(db, 'DELETE FROM votes WHERE scope=? AND poll=? AND member=?', scope, id, actor)
        } else runOne(db, `INSERT INTO votes(scope,poll,member,choice) VALUES (?,?,?,?)
          ON CONFLICT(scope,poll,member) DO UPDATE SET choice=excluded.choice`, scope, id, actor, choice)
        return id
      })
    },
    close(actor: string, id: number) {
      change('polls', actor, 'poll.close', s => {
        const polls = s.polls()
        polls.service.close(actor, id)
        polls.save(id)
        return id
      })
    },
    ...historicalActions,
  }
}

// Keep the historical API callable for older clients without exposing a write path.
function retired(): never {
  throw new SetupError('The playtesting module is disabled. Historical applications are read-only.')
}

const historicalActions: Pick<Applications, 'submit' | 'withdraw' | 'review'> = {
  submit: retired, withdraw: retired, review: retired,
}
