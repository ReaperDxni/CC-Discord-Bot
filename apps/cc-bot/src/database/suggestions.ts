import type { DatabaseSync } from 'node:sqlite'
import { requireExtensionWrite, SetupError, type Extensions } from '@reaperdxni/discord-core'
import { restoreSuggestions, type Suggestions } from '@reaperdxni/discord-community'
import { transaction } from './schema.ts'

type Session = {
  profiles: Parameters<typeof restoreSuggestions>[0]
  cases: { muted: (actor: string) => boolean }
}

function load(db: DatabaseSync, scope: string) {
  const events: unknown[] = []
  const query = db.prepare('SELECT position,event FROM suggestion_history WHERE scope=? ORDER BY position')
  for (const row of query.iterate(scope)) {
    if (row.position !== events.length + 1) throw new SetupError('Inconsistent suggestion history.')
    try {
      const event: unknown = JSON.parse(String(row.event))
      // Only accept the writer's JSON format. Duplicate keys could otherwise
      // resolve differently in SQLite's generated columns and JavaScript replay.
      if (JSON.stringify(event) !== row.event) throw new SetupError('Invalid suggestion history.')
      events.push(event)
    } catch {
      throw new SetupError('Invalid suggestion history.')
    }
  }
  return { version: 1, events }
}

export function localSuggestions(db: DatabaseSync, scope: string, extensions: Extensions | undefined,
  clock: () => number, state: (at: number) => Session): Suggestions {
  function current() {
    const at = clock()
    const { profiles, cases } = state(at)
    const history = load(db, scope)
    const suggestions = restoreSuggestions(profiles, cases.muted, () => at, extensions, history)
    return { ...suggestions, position: history.events.length + 1 }
  }

  function read<T>(work: (service: Suggestions) => T) {
    return transaction(db, false, () => work(current().service))
  }

  function write<T>(work: (service: Suggestions) => T) {
    requireExtensionWrite(extensions, 'suggestions')
    return transaction(db, true, () => {
      // Load eligibility and both revision streams only after obtaining the writer lock.
      const { service, snapshot, position } = current()
      const result = work(service)
      const { events } = snapshot()
      const event = events.at(-1)
      if (!event || events.length !== position) throw new SetupError('Expected one suggestion change.')

      const saved = db.prepare('INSERT INTO suggestion_history(scope,position,event) VALUES (?,?,?)')
        .run(scope, position, JSON.stringify(event))
      if (saved.changes !== 1) throw new SetupError('Could not save the suggestion change.')
      const audit = db.prepare('INSERT INTO audit(scope,at,actor,action,resource) VALUES (?,?,?,?,?)')
        .run(scope, event.at, event.actor, 'suggestion.' + event.type, event.id)
      if (audit.changes !== 1) throw new SetupError('Could not audit the suggestion change.')
      return result
    })
  }

  return {
    mine: actor => read(service => service.mine(actor)),
    track: (actor, id) => read(service => service.track(actor, id)),
    published: (actor, filters) => read(service => service.published(actor, filters)),
    queue: actor => read(service => service.queue(actor)),
    manage: (actor, id) => read(service => service.manage(actor, id)),
    history: (actor, id) => read(service => service.history(actor, id)),
    duplicateTargets: (actor, id) => read(service => service.duplicateTargets(actor, id)),
    relatedTargets: (actor, id) => read(service => service.relatedTargets(actor, id)),
    submit: (...args) => write(service => service.submit(...args)),
    revise: (...args) => write(service => service.revise(...args)),
    clarify: (...args) => write(service => service.clarify(...args)),
    transition: (...args) => write(service => service.transition(...args)),
    duplicate: (...args) => write(service => service.duplicate(...args)),
    link: (...args) => write(service => service.link(...args)),
    note: (...args) => write(service => service.note(...args)),
    respond: (...args) => write(service => service.respond(...args)),
    vote: (...args) => write(service => service.vote(...args)),
  }
}
