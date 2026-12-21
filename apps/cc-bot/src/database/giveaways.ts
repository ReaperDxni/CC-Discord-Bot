import type { DatabaseSync } from 'node:sqlite'
import { requireExtensionWrite, SetupError, type Extensions } from '@reaperdxni/discord-core'
import { restoreGiveaways, type GiveawayProfile, type Giveaways, type RandomIndex } from '@reaperdxni/discord-community'
import { transaction } from './schema.ts'

type Session = {
  profiles: readonly Pick<GiveawayProfile, 'id' | 'staff'>[]
  active: { roles?: readonly { id: string }[], members: readonly Pick<GiveawayProfile, 'id' | 'roleIds'>[] }
  cases: { muted: (actor: string) => boolean }
}

function load(db: DatabaseSync, scope: string) {
  const events: unknown[] = []
  const query = db.prepare('SELECT position,event FROM giveaway_history WHERE scope=? ORDER BY position')
  for (const row of query.iterate(scope)) {
    if (row.position !== events.length + 1) throw new SetupError('Inconsistent giveaway history.')
    try {
      const event: unknown = JSON.parse(String(row.event))
      // Reject duplicate keys that SQLite and JavaScript could interpret differently.
      if (JSON.stringify(event) !== row.event) throw new SetupError('Invalid giveaway history.')
      events.push(event)
    } catch {
      throw new SetupError('Invalid giveaway history.')
    }
  }
  return { version: 1, events }
}

export function localGiveaways(db: DatabaseSync, scope: string, extensions: Extensions | undefined,
  clock: () => number, state: (at: number) => Session, randomIndex?: RandomIndex): Giveaways {
  function current() {
    // Resolve current grants, staff access and timeouts using the same instant and lock as the action.
    const at = clock()
    const { profiles, active, cases } = state(at)
    const roles = new Map(active.members.map(member => [member.id, member.roleIds]))
    if (roles.size !== active.members.length) throw new SetupError('Duplicate giveaway member.')
    const roster = profiles.map(({ id, staff }) => {
      const roleIds = roles.get(id)
      if (!roleIds) throw new SetupError('Missing giveaway member.')
      return { id, staff, roleIds }
    })
    const history = load(db, scope)
    const giveaways = restoreGiveaways(roster, cases.muted, () => at, extensions, history, randomIndex,
      active.roles && new Set(active.roles.map(role => role.id)))
    return { ...giveaways, position: history.events.length + 1 }
  }

  function read<T>(work: (service: Giveaways) => T) {
    return transaction(db, false, () => work(current().service))
  }

  function write<T>(work: (service: Giveaways) => T) {
    requireExtensionWrite(extensions, 'giveaways')
    return transaction(db, true, () => {
      const { service, snapshot, position } = current()
      const result = work(service)
      const { events } = snapshot()
      const event = events.at(-1)
      if (!event || events.length !== position) throw new SetupError('Expected one giveaway change.')

      const saved = db.prepare('INSERT INTO giveaway_history(scope,position,event) VALUES (?,?,?)')
        .run(scope, position, JSON.stringify(event))
      if (saved.changes !== 1) throw new SetupError('Could not save the giveaway change.')
      const audit = db.prepare('INSERT INTO audit(scope,at,actor,action,resource) VALUES (?,?,?,?,?)')
        .run(scope, event.at, event.actor, 'giveaway.' + event.type, event.id)
      if (audit.changes !== 1) throw new SetupError('Could not audit the giveaway change.')
      return result
    })
  }

  return {
    list: actor => read(service => service.list(actor)),
    manage: (actor, id) => read(service => service.manage(actor, id)),
    history: (actor, id) => read(service => service.history(actor, id)),
    create: (...args) => write(service => service.create(...args)),
    schedule: (...args) => write(service => service.schedule(...args)),
    activate: (...args) => write(service => service.activate(...args)),
    end: (...args) => write(service => service.end(...args)),
    cancel: (...args) => write(service => service.cancel(...args)),
    enter: (...args) => write(service => service.enter(...args)),
    withdraw: (...args) => write(service => service.withdraw(...args)),
    draw: (...args) => write(service => service.draw(...args)),
    reroll: (...args) => write(service => service.reroll(...args)),
  }
}
