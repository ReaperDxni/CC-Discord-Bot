import { ChannelType, OverwriteType } from 'discord-api-types/v10'
import { sameSettings, signature, types, type Snapshot } from './compare.ts'
import { SetupError } from './errors.ts'
import { v1Schema, type Config } from './schema.ts'
import { simulate } from './simulator.ts'
import { validateSnapshot } from './snapshot.ts'

type Role = Snapshot['roles'][number]
type Channel = Snapshot['channels'][number]
type Item = Role | Channel
type Action = 'create' | 'rename' | 'move' | 'settings' | 'permissions' | 'reorder' | 'conflict'
type Risk = 'low' | 'review' | 'blocked'

export type OfflineChange = {
  action: Action
  risk: Risk
  resourceId: string
  name: string
  kind: string
  reason: string
  before: unknown
  after: unknown
  dependsOn: string[]
}

export type OfflinePlan = {
  changes: OfflineChange[]
  unmanaged: { id: string, resourceId?: string, kind: string, name: string }[]
  blocked: boolean
}

function kind(item: Item) {
  if ('managed' in item) return 'role'
  if (item.type === ChannelType.GuildCategory) return 'category'
  return Object.entries(types).find(([, value]) => value === item.type)![0]
}

function scope(item: Item) {
  if ('managed' in item) return 'roles'
  return item.type === ChannelType.GuildCategory ? 'categories' : 'children/' + item.parent_id
}

function items(state: Snapshot): Item[] {
  return [...state.roles, ...state.channels]
}

// The simulator allocates IDs independently each run. Resolve existing bindings first,
// then allocate unused IDs for new resources and rewrite all synthetic references.
function alignIds(expected: Snapshot, observed: Map<string, Item>, current: Snapshot) {
  const used = new Set(items(current).map(item => item.id))
  let next = 0
  const ids = new Map<string, string>()
  for (const item of items(expected)) {
    let target = observed.get(item.resourceId!)?.id
    if (!target) {
      do { target = 'local-' + ++next } while (used.has(target))
      used.add(target)
    }
    ids.set(item.id, target)
    item.id = target
  }
  for (const channel of expected.channels) {
    if (channel.parent_id) channel.parent_id = ids.get(channel.parent_id)!
    for (const rule of channel.permission_overwrites ?? []) {
      if (rule.type === OverwriteType.Role && rule.id !== expected.guild) rule.id = ids.get(rule.id)!
    }
  }
}

function collect(current: Snapshot, expected: Snapshot): OfflinePlan {
  const existing = items(current)
  const observed = new Map(existing.filter(item => item.resourceId).map(item => [item.resourceId!, item]))
  alignIds(expected, observed, current)
  const wanted = items(expected)
  const targetIds = new Set(wanted.map(item => item.resourceId!))
  const extras = existing.filter(item => !item.resourceId || !targetIds.has(item.resourceId))
  const unmanaged = extras.map(item => ({
    id: item.id, resourceId: item.resourceId, name: item.name, kind: kind(item),
  }))
  const changes: OfflineChange[] = []
  const keys = new Map(wanted.map(item => [item.id, item.resourceId!]))
  const parent = (list: Item[], id?: string | null) => {
    const category = list.find(item => item.id === id)
    return category ? { id, name: category.name, resourceId: category.resourceId } : null
  }

  for (const target of wanted) {
    const resourceId = target.resourceId!
    const actual = observed.get(resourceId)
    const dependsOn: string[] = []
    if ('type' in target) {
      if (target.parent_id) dependsOn.push(keys.get(target.parent_id)!)
      for (const rule of target.permission_overwrites ?? []) {
        if (rule.type === OverwriteType.Role && keys.has(rule.id)) dependsOn.push(keys.get(rule.id)!)
      }
    }
    function add(action: Action, risk: Risk, reason: string, before: unknown, after: unknown) {
      changes.push({ action, risk, resourceId, name: target.name, kind: kind(target), reason, before, after, dependsOn })
    }
    if (actual && kind(actual) !== kind(target)) {
      add('conflict', 'blocked', 'The resource ID belongs to another type. Review the binding.', kind(actual), kind(target))
      continue
    }
    if (actual && 'managed' in actual && actual.managed) {
      add('conflict', 'blocked', 'An integration manages this role.', actual.name, target.name)
      continue
    }
    const moved = actual && scope(actual) !== scope(target)
    if (!actual || moved || actual.name !== target.name) {
      const collisions = extras.filter(item => scope(item) === scope(target)
        && item.name.trim().toLowerCase() === target.name.trim().toLowerCase())
      if (collisions.length) {
        const managed = collisions.some(item => 'managed' in item && item.managed)
        add('conflict', 'blocked', managed
          ? 'An integration manages a role with this name. It cannot be linked. Choose a distinct draft role name.'
          : 'Unmanaged name collision. Review identity before proceeding.',
          collisions.map(item => item.id), target.name)
        continue
      }
    }
    if (!actual) {
      const restricted = 'type' in target && target.permission_overwrites?.length
      add('create', restricted || 'managed' in target ? 'review' : 'low',
        'No binding exists. A new object cannot restore deleted history.', null, target)
      continue
    }
    if (actual.name !== target.name) {
      add('rename', 'low', 'The same ID has a different name.', actual.name, target.name)
    }
    if ('type' in actual && 'type' in target) {
      if (moved) add('move', 'review', 'The parent changed. Review access at the destination.',
        parent(existing, actual.parent_id), parent(wanted, target.parent_id))
      if (!sameSettings(actual.settings, target.settings ?? {})) {
        add('settings', 'review', 'Channel settings differ.', actual.settings ?? {}, target.settings ?? {})
      }
      const before = actual.permission_overwrites ?? []
      const after = target.permission_overwrites ?? []
      if (signature(before) !== signature(after)) {
        add('permissions', 'review', 'Access rules differ. Check private visibility and posting.', before, after)
      }
    }
  }

  // Compare only retained siblings. A creation or move does not reorder every later item.
  for (const group of new Set(wanted.map(scope))) {
    const siblings = wanted.filter(item => scope(item) === group)
    const retained = new Set(siblings.filter(item => {
      const old = observed.get(item.resourceId!)
      return old && scope(old) === group
    }).map(item => item.resourceId!))
    const order = (list: Item[]) => list.filter(item => retained.has(item.resourceId!)).map(item => item.resourceId!)
    const before = order(existing)
    const after = order(siblings)
    const index = before.findIndex((key, i) => key !== after[i])
    if (index >= 0) {
      const first = siblings.find(item => item.resourceId === after[index])!
      changes.push({ action: 'reorder', risk: 'review', resourceId: first.resourceId!, kind: kind(first),
        name: first.name, before, after, dependsOn: [], reason: 'Relative order changed within ' + group + '.' })
    }
  }
  for (const group of ['roles', 'channels'] as const) {
    const total = expected[group].length + current[group].filter(i => !targetIds.has(i.resourceId!)).length
    const limit = group === 'roles' ? 249 : 500
    if (total > limit) {
      changes.push({ action: 'conflict', risk: 'blocked', kind: 'capacity', resourceId: group, name: group,
        reason: 'Preserving unrelated objects exceeds the scenario limit of ' + limit + '.',
        before: current[group].length, after: total, dependsOn: [] })
    }
  }
  for (const category of expected.channels.filter(c => c.type === ChannelType.GuildCategory)) {
    const children = (channel: Channel) => channel.parent_id === category.id
    const total = expected.channels.filter(children).length
      + current.channels.filter(c => children(c) && !targetIds.has(c.resourceId!)).length
    if (total > 50) {
      changes.push({ action: 'conflict', risk: 'blocked', kind: 'capacity', resourceId: category.resourceId!,
        name: category.name, reason: 'Preserving unrelated channels would exceed 50 children in this category.',
        before: current.channels.filter(children).length, after: total, dependsOn: [] })
    }
  }
  return { changes, unmanaged, blocked: changes.some(change => change.risk === 'blocked') }
}

async function prepare(config: Config, input: Snapshot) {
  const current = validateSnapshot(input)
  const parsed = v1Schema.safeParse(config)
  if (!parsed.success) throw new SetupError('Invalid desired configuration. Validate the design before comparing.')
  const { state: expected } = await simulate(parsed.data)
  const plan = collect(current, expected)
  return { current, expected, plan }
}

export async function planChanges(config: Config, input: Snapshot): Promise<OfflinePlan> {
  return (await prepare(config, input)).plan
}

// Replay only the reviewed fields on the validated copy. Never accept a plan from disk.
function replay(current: Snapshot, expected: Snapshot, changes: OfflineChange[]) {
  const targets = new Map(items(expected).map(item => [item.resourceId!, item]))
  const observed = new Map(items(current).map(item => [item.id, item]))
  const groups = new Set<string>()
  for (const change of changes) {
    const target = targets.get(change.resourceId)!
    const actual = observed.get(target.id)!
    switch (change.action) {
      case 'conflict':
        throw new SetupError('Cannot rehearse a conflicting change.')
      case 'create':
        if ('managed' in target) current.roles.push(target)
        else current.channels.push(target)
        groups.add(scope(target))
        break
      case 'rename':
        actual.name = target.name
        break
      case 'reorder':
        groups.add(scope(target))
        break
      case 'move':
      case 'settings':
      case 'permissions':
        if (!('type' in target && 'type' in actual)) throw new SetupError('Expected a channel.')
        if (change.action === 'move') {
          actual.parent_id = target.parent_id
          groups.add(scope(target))
        }
        if (change.action === 'settings') actual.settings = target.settings
        if (change.action === 'permissions') actual.permission_overwrites = target.permission_overwrites
        break
    }
  }

  // Sort just the affected siblings. Unrelated objects retain their original slots.
  function reorder<T extends Item>(list: T[], desired: T[]) {
    const positions = new Map(desired.map((item, index) => [item.id, index]))
    for (const group of groups) {
      const slots: number[] = []
      list.forEach((item, i) => {
        if (scope(item) === group && positions.has(item.id)) slots.push(i)
      })
      const ordered = slots.map(i => list[i]).sort((a, b) => positions.get(a.id)! - positions.get(b.id)!)
      slots.forEach((slot, i) => { list[slot] = ordered[i] })
    }
  }
  reorder(current.roles, expected.roles)
  reorder(current.channels, expected.channels)
}

export async function rehearse(config: Config, input: Snapshot) {
  const { current, expected, plan } = await prepare(config, input)
  if (plan.blocked) throw new SetupError('Offline rehearsal blocked. Review the conflicts in the plan.')
  replay(current, expected, plan.changes)
  const remaining = await planChanges(config, current)
  if (remaining.changes.length) throw new SetupError('Offline rehearsal did not converge.')
  return { state: current, plan, remaining: remaining.changes.length }
}
