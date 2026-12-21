import type { DatabaseSync } from 'node:sqlite'
import { readJson, requireExtensionWrite, SetupError, type Extensions } from '@reaperdxni/discord-core'
import { restoreUpdates, updateAudit, type UpdateContext, type Updates } from '@reaperdxni/discord-community'
import { transaction } from './schema.ts'

type Session = {
  profiles: readonly { id: string, staff: boolean }[]
  active: UpdateContext['permissions']
  cases: { muted: (actor: string) => boolean }
}

function load(db: DatabaseSync, scope: string) {
  const events: unknown[] = []
  const query = db.prepare(`SELECT h.position, h.event, m.id FROM update_history h
    LEFT JOIN members m ON m.scope=h.scope AND m.id=h.actor
    WHERE h.scope=? ORDER BY h.position`)
  for (const row of query.iterate(scope)) {
    if (row.position !== events.length + 1 || row.id === null) throw new SetupError('Inconsistent update history.')
    try {
      // The rendered content limit is 6,000 characters. Allow room for UTF-8,
      // JSON escapes and metadata, and reject ambiguous duplicate keys.
      events.push(readJson(String(row.event), 65536, 'Update event exceeds 64 KiB.'))
    } catch {
      throw new SetupError('Invalid update history.')
    }
  }
  return { version: 1, events }
}

// Check both directions. A missing final event must never make a publication
// eligible again, even if the remaining prefix is a valid scheduled draft.
function verifyAudit(db: DatabaseSync, scope: string, events: ReturnType<Updates['audit']>) {
  const query = db.prepare("SELECT actor,at,action,resource FROM audit WHERE scope=? AND action GLOB 'update.*' ORDER BY seq")
  let position = 0
  for (const row of query.iterate(scope)) {
    const event = events[position++]
    if (!event || row.actor !== event.actor || row.at !== event.at || row.action !== 'update.' + event.type
      || row.resource !== event.id) throw new SetupError('Inconsistent update audit.')
  }
  if (position !== events.length) throw new SetupError('Inconsistent update audit.')
}

export function localUpdates(db: DatabaseSync, scope: string, extensions: Extensions | undefined,
  clock: () => number, state: (at: number) => Session, policy: Omit<UpdateContext, 'permissions'>): Updates {
  const key = /^[A-Za-z0-9_-]{1,64}$/
  if (typeof scope !== 'string' || !key.test(scope)) throw new SetupError('Invalid community scope.')

  function current(actor: string) {
    // Read the roster, active roles, timeouts and event stream at the same instant
    // under the transaction lock. Stored actors never confer staff access.
    const at = clock()
    if (!Number.isSafeInteger(at) || at < 0) throw new SetupError('Check the update clock.')
    const { profiles, active, cases } = state(at)
    const matches = profiles.filter(profile => profile.id === actor)
    if (typeof actor !== 'string' || !key.test(actor) || actor === 'bot' || matches.length !== 1
      || matches[0].staff !== true || !db.prepare('SELECT 1 FROM members WHERE scope=? AND id=?').get(scope, actor)) {
      throw new SetupError('Choose an active staff profile.')
    }
    const history = load(db, scope)
    const updates = restoreUpdates({ ...policy, permissions: active }, cases.muted, () => at, extensions, history)
    verifyAudit(db, scope, updates.service.audit(actor))
    return { ...updates, position: history.events.length + 1 }
  }

  function read<T>(actor: string, work: (service: Updates) => T) {
    return transaction(db, false, () => work(current(actor).service))
  }

  function write<T>(actor: string, work: (service: Updates) => T) {
    requireExtensionWrite(extensions, 'updates')
    return transaction(db, true, () => {
      const { service, snapshot, position } = current(actor)
      const result = work(service)
      const { events } = snapshot()
      const event = events.at(-1)
      if (!event || events.length !== position || event.actor !== actor) throw new SetupError('Expected one update change.')

      const saved = db.prepare('INSERT INTO update_history(scope,position,event) VALUES (?,?,?)')
        .run(scope, position, JSON.stringify(event))
      if (saved.changes !== 1) throw new SetupError('Could not save the update change.')
      const metadata = updateAudit(event)
      const audit = db.prepare('INSERT INTO audit(scope,at,actor,action,resource) VALUES (?,?,?,?,?)')
        .run(scope, metadata.at, metadata.actor, 'update.' + metadata.type, metadata.id)
      if (audit.changes !== 1) throw new SetupError('Could not audit the update change.')
      return result
    })
  }

  return {
    templates: actor => read(actor, service => service.templates(actor)),
    manage: (actor, id) => read(actor, service => service.manage(actor, id)),
    preview: (actor, input) => read(actor, service => service.preview(actor, input)),
    history: (actor, id) => read(actor, service => service.history(actor, id)),
    audit: actor => read(actor, service => service.audit(actor)),
    saveTemplate: (...args) => write(args[0], service => service.saveTemplate(...args)),
    create: (...args) => write(args[0], service => service.create(...args)),
    edit: (...args) => write(args[0], service => service.edit(...args)),
    review: (...args) => write(args[0], service => service.review(...args)),
    schedule: (...args) => write(args[0], service => service.schedule(...args)),
    publish: (...args) => write(args[0], service => service.publish(...args)),
    cancel: (...args) => write(args[0], service => service.cancel(...args)),
  }
}
