import type { DatabaseSync } from 'node:sqlite'
import { requireExtensionWrite, SetupError, type Extensions } from '@reaperdxni/discord-core'
import { restoreBugReports, type BugOptions, type BugReports } from '@reaperdxni/discord-community'
import { localKnowledge } from './knowledge.ts'
import { transaction } from './schema.ts'

type Session = {
  profiles: Parameters<typeof restoreBugReports>[0]
  cases: { muted: (actor: string) => boolean }
}

// Position orders actions across reports, including simultaneous submissions
// and links. Shared replay checks per-report revisions and rebuilds notifications.
function load(db: DatabaseSync, scope: string) {
  const events: unknown[] = []
  const query = db.prepare('SELECT position,event FROM bug_history WHERE scope=? ORDER BY position')
  for (const row of query.iterate(scope)) {
    if (row.position !== events.length + 1) throw new SetupError('Inconsistent bug report history.')
    try {
      events.push(JSON.parse(String(row.event)))
    } catch {
      throw new SetupError('Invalid bug report history.')
    }
  }
  return { version: 1, events }
}

export function localBugs(db: DatabaseSync, scope: string, extensions: Extensions | undefined,
  clock: () => number, state: (at: number) => Session, criteria?: BugOptions['criteria']): BugReports {
  function current() {
    const at = clock()
    const session = state(at)
    const { profiles, cases } = session
    const history = load(db, scope)
    // Knowledge reads use a nested savepoint on this connection. The publication,
    // roster and moderation checks all see the same transaction and clock.
    const knowledge = localKnowledge(db, scope, extensions, () => at, () => session)
    const reports = restoreBugReports(profiles, cases.muted, () => at, extensions, history, {
      published: knowledge.published, criteria,
    })
    return { ...reports, position: history.events.length + 1 }
  }

  function read<T>(work: (service: BugReports) => T) {
    return transaction(db, false, () => work(current().service))
  }

  function write<T>(work: (service: BugReports) => T) {
    requireExtensionWrite(extensions, 'bugs')
    return transaction(db, true, () => {
      const { service, snapshot, position } = current()
      const result = work(service)
      const { events } = snapshot()
      const event = events.at(-1)
      if (!event || events.length !== position) throw new SetupError('Expected one bug report change.')

      // Retain the original member-safe decision alongside each submitted version.
      // Current views can independently reassess it against today's published articles.
      const triage = event.type === 'submit' || event.type === 'revise'
        ? JSON.stringify(service.track(event.actor, event.id).assessment) : null
      const saved = db.prepare('INSERT INTO bug_history(scope,position,event,triage) VALUES (?,?,?,?)')
        .run(scope, position, JSON.stringify(event), triage)
      if (saved.changes !== 1) throw new SetupError('Could not save the bug report change.')
      const audit = db.prepare('INSERT INTO audit(scope,at,actor,action,resource) VALUES (?,?,?,?,?)')
        .run(scope, event.at, event.actor, 'bug.' + event.type, event.id)
      if (audit.changes !== 1) throw new SetupError('Could not audit the bug report change.')
      return result
    })
  }

  return {
    mine: actor => read(service => service.mine(actor)),
    track: (actor, id) => read(service => service.track(actor, id)),
    queue: actor => read(service => service.queue(actor)),
    duplicateTargets: (actor, id) => read(service => service.duplicateTargets(actor, id)),
    manage: (actor, id) => read(service => service.manage(actor, id)),
    history: (actor, id) => read(service => service.history(actor, id)),
    submit: (...args) => write(service => service.submit(...args)),
    revise: (...args) => write(service => service.revise(...args)),
    confirm: (...args) => write(service => service.confirm(...args)),
    assign: (...args) => write(service => service.assign(...args)),
    prioritize: (...args) => write(service => service.prioritize(...args)),
    note: (...args) => write(service => service.note(...args)),
    transition: (...args) => write(service => service.transition(...args)),
    duplicate: (...args) => write(service => service.duplicate(...args)),
    linkArticle: (...args) => write(service => service.linkArticle(...args)),
  }
}
