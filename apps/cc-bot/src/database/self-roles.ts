import type { DatabaseSync } from 'node:sqlite'
import {
  requireExtensionWrite, selfRolesSchema, SetupError, type Extensions, type SelfRoleAction, type SelfRoleContext,
} from '@reaperdxni/discord-core'
import { restoreSelfRoles, selfRoleState, type SelfRoles } from '@reaperdxni/discord-community'
import { transaction } from './schema.ts'

type Session = {
  profiles: readonly { id: string }[]
  active: SelfRoleContext['permissions']
  cases: { muted: (actor: string) => boolean }
}

export function localSelfRoles(db: DatabaseSync, scope: string, extensions: Extensions | undefined,
  clock: () => number, state: (at: number) => Session, policy?: Omit<SelfRoleContext, 'permissions'>): SelfRoles {
  const key = /^[A-Za-z0-9_-]{1,64}$/
  if (typeof scope !== 'string' || !key.test(scope)) throw new SetupError('Invalid community scope.')

  // The trusted session includes current verification grants. Stored changes
  // never supply identities, permissions or roles for another member.
  function load(actor: string) {
    const at = clock()
    const { profiles, active, cases } = state(at)
    if (typeof actor !== 'string' || actor === 'bot' || !key.test(actor)
      || profiles.filter(profile => profile.id === actor).length !== 1
      || active.members.filter(member => member.id === actor).length !== 1
      || !db.prepare('SELECT 1 FROM members WHERE scope=? AND id=?').get(scope, actor)) {
      throw new SetupError('Unknown notification profile.')
    }
    const events = db.prepare(`SELECT actor, revision, role AS roleId, action AS type, at
      FROM self_role_history WHERE scope=? AND actor=? ORDER BY revision`).all(scope, actor)
    return { at, active, cases, history: { version: 1, events } }
  }

  function serviceFor(actor: string) {
    const { at, active, cases, history } = load(actor)
    if (!policy) throw new SetupError('Configure notification panels, staff roles and verification first.')
    // Historical SQLite events predate today's panel limits. Keep all access,
    // ownership and sequence checks, then apply current limits to new actions.
    const parsed = selfRolesSchema.safeParse(policy.config)
    if (!parsed.success) throw new SetupError('Check the notification panels.')
    // Replay the member's own stream from an empty set of self-service grants.
    // A role in that stream may have been assigned independently since then.
    // Leave unrelated membership intact for the effective permission checks.
    const recorded = new Set(history.events.map(event => event.roleId))
    const members = active.members.map(member => member.id === actor
      ? { ...member, roleIds: member.roleIds.filter(id => !recorded.has(id)) }
      : member)
    const context = { ...policy, permissions: { ...active, members }, config: parsed.data }
    for (const panel of context.config.panels) {
      panel.maxSelections = panel.roles.length
      for (const option of panel.roles) delete option.exclusiveGroup
    }
    const { service } = restoreSelfRoles(context, cases.muted, () => at, extensions, history)
    // The service combines its recovered grants with the authoritative roster
    // on every read and write, protecting overlapping external assignments.
    context.permissions = active
    context.config = policy.config
    return service
  }

  function write(action: SelfRoleAction, actor: string, roleId: string, revision: number) {
    requireExtensionWrite(extensions, 'selfRoles')
    return transaction(db, true, () => {
      const event = serviceFor(actor)[action](actor, roleId, revision)
      const saved = db.prepare(`INSERT INTO self_role_history(scope,actor,revision,role,action,at)
        VALUES (?,?,?,?,?,?)`).run(scope, actor, event.revision, event.roleId, event.type, event.at)
      if (saved.changes !== 1) throw new SetupError('Could not save the notification role change.')
      const audit = db.prepare('INSERT INTO audit(scope,at,actor,action,resource) VALUES (?,?,?,?,?)')
        .run(scope, event.at, actor, 'selfRole.' + event.type, event.revision)
      if (audit.changes !== 1) throw new SetupError('Could not audit the notification role change.')
      return event
    })
  }

  return {
    current: actor => transaction(db, false, () => serviceFor(actor).current(actor)),
    preview: (actor, roleId, action) => transaction(db, false, () => serviceFor(actor).preview(actor, roleId, action)),
    add: (...args) => write('add', ...args),
    remove: (...args) => write('remove', ...args),
    history(actor) {
      // Reading one's past actions grants no roles. A retired panel or a
      // changed access rule must not hide those records or reactivate them.
      return transaction(db, false, () => {
        const parsed = selfRoleState.safeParse(load(actor).history)
        if (!parsed.success || parsed.data.events.some((event, index) => event.revision !== index + 1)) {
          throw new SetupError('Invalid notification role history.')
        }
        return parsed.data.events
      })
    },
  }
}
