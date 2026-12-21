import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ModuleDisabled, parseExtensions, SetupError, type SelfRoleContext,
} from '@reaperdxni/discord-core'
import {
  createSelfRoles, restoreSelfRoles, selfRoleEvent, selfRoleState,
} from '@reaperdxni/discord-community'

function fixture(): SelfRoleContext {
  const ids = ['staff', 'verified', 'host', 'patch', 'release', 'event', 'digest']
  return {
    layout: {
      version: 1, server: { name: 'Orchard', description: '' },
      roles: ids.map(id => ({ id, name: id })),
      categories: [{
        id: 'public', name: 'Public', access: 'standard', roles: [],
        channels: [{ id: 'chat', name: 'chat', type: 'text' }],
      }],
    },
    permissions: {
      version: 1, everyone: ['ViewChannel', 'SendMessages', 'SendMessagesInThreads'],
      roles: [{ id: '@bot', permissions: ['ManageRoles'] }, ...ids.map(id => ({ id, permissions: [] }))],
      members: [
        { id: 'apple', roleIds: ['verified', 'host'] },
        { id: 'berry', roleIds: ['verified', 'patch'] },
        { id: 'moderator', roleIds: ['staff'] },
      ],
      overwrites: [{ roleId: 'host', channelId: 'chat', deny: ['SendMessagesInThreads'], allow: [] }],
    },
    threads: [{ id: 'help', visibility: 'private', memberIds: ['apple'], channelId: 'chat' }],
    config: {
      version: 1,
      panels: [
        { id: 'news', title: 'News', maxSelections: 2, roles: [
          { roleId: 'patch', description: 'Patch notes', exclusiveGroup: 'frequency' },
          { roleId: 'release', description: 'Game releases' },
          { roleId: 'event', description: 'Community events' },
        ] },
        { id: 'digest', title: 'Summaries', maxSelections: 1, roles: [
          { roleId: 'digest', description: 'Monthly updates', exclusiveGroup: 'frequency' },
        ] },
      ],
    },
    administration: { staffRoleIds: ['staff'] }, verificationRoleId: 'verified',
  }
}

function setup() {
  const context = fixture()
  const settings = { ...parseExtensions(), selfRoles: true }
  const muted = new Set<string>()
  const clock = { at: 1 }
  const restore = (state: unknown) =>
    restoreSelfRoles(context, actor => muted.has(actor), () => clock.at, settings, state)
  return { ...restore({ version: 1, events: [] }), restore, context, settings, muted, clock }
}

test('previews use the current revision and only successful changes enter the private event stream', () => {
  const { service, clock, context, snapshot } = setup()
  const before = structuredClone(context)
  const view = service.current('apple')
  assert.deepEqual(view.selectedRoleIds, [])
  assert.equal(view.revision, 0)
  const patch = view.panels[0].roles[0]
  assert.equal(patch.action, 'add')
  assert.equal(patch.allowed, true)
  const preview = service.preview('apple', patch.roleId, patch.action)
  assert.deepEqual(preview.roleIds, ['verified', 'host', 'patch'])
  assert.deepEqual(preview.selectedRoleIds, ['patch'])
  assert.deepEqual(service.current('apple'), view)
  assert.deepEqual(snapshot().events, [])
  const added = service.add('apple', patch.roleId, preview.revision)
  assert.deepEqual(added, { type: 'add', actor: 'apple', roleId: 'patch', at: 1, revision: 1 })
  assert.ok(selfRoleEvent.safeParse(added).success)
  const selected = service.current('apple').panels[0].roles[0]
  assert.equal(selected.action, 'remove')
  assert.equal(selected.preExisting, false)
  assert.equal(selected.selected, true)
  const removal = service.preview('apple', selected.roleId, selected.action)
  assert.deepEqual(removal.roleIds, view.roleIds)
  assert.deepEqual(removal.selectedRoleIds, [])
  clock.at = 2
  const removed = service.remove('apple', selected.roleId, removal.revision)
  assert.deepEqual(removed, { type: 'remove', actor: 'apple', roleId: 'patch', at: 2, revision: 2 })
  assert.deepEqual(service.current('apple'), { ...view, revision: 2 })
  assert.deepEqual(service.history('apple'), [added, removed])
  assert.deepEqual(snapshot(), { version: 1, events: [added, removed] })
  assert.deepEqual(context, before)
})

test('actor revisions, history and selections are isolated, including for staff and departed members', () => {
  const { service, context, snapshot } = setup()
  const first = service.add('apple', 'patch', 0)
  const second = service.add('berry', 'event', 0)
  assert.equal(second.revision, 1)
  assert.deepEqual(service.history('berry'), [second])
  assert.deepEqual(service.history('apple'), [first])
  assert.deepEqual(service.history('moderator'), [])
  assert.deepEqual(service.current('moderator').roleIds, ['staff'])
  assert.deepEqual(service.current('apple').roleIds, ['verified', 'host', 'patch'])
  assert.deepEqual(service.current('berry').roleIds, ['verified', 'patch', 'event'])
  const before = snapshot()
  context.permissions.members.shift()
  for (const actor of ['apple', 'bot', 'missing', 'bad id']) {
    assert.throws(() => service.history(actor), /profile/)
    assert.throws(() => service.current(actor), /profile/)
    assert.throws(() => service.preview(actor, 'patch', 'add'), /profile/)
    assert.throws(() => service.add(actor, 'release', actor === 'apple' ? 1 : 0), /profile/)
  }
  assert.deepEqual(snapshot(), before)
})

test('pre-existing assignments count toward limits and exclusive groups but can never be removed', () => {
  const { service, snapshot, context } = setup()
  const patch = service.current('berry').panels[0].roles[0]
  assert.equal(patch.selected, true)
  assert.equal(patch.preExisting, true)
  assert.equal(patch.allowed, false)
  assert.match(patch.reason, /assigned outside/)
  assert.throws(() => service.remove('berry', 'patch', 0), /assigned outside/)
  assert.throws(() => service.remove('berry', 'verified', 0), /listed/)
  assert.throws(() => service.add('berry', 'digest', 0), /exclusive/)
  service.add('berry', 'release', 0)
  const before = snapshot()
  assert.throws(() => service.add('berry', 'event', 1), /limit/)
  const denied = service.preview('berry', 'event', 'add')
  assert.equal(denied.allowed, false)
  assert.deepEqual(denied.selectedRoleIds, ['patch', 'release'])
  context.permissions.members[1].roleIds.push('release')
  assert.throws(() => service.remove('berry', 'release', 1), /assigned outside/)
  assert.deepEqual(service.current('berry').roleIds, ['verified', 'patch', 'release'])
  assert.deepEqual(snapshot(), before)
})

test('every mutation combines current grants with the latest trusted membership and panel rules', () => {
  const { service, context } = setup()
  service.add('apple', 'patch', 0)
  assert.throws(() => service.add('apple', 'digest', 1), /exclusive/)
  const preview = service.preview('apple', 'event', 'add')
  assert.ok(preview.allowed)
  context.permissions.members[0].roleIds.push('release')
  assert.throws(() => service.add('apple', 'event', preview.revision), /limit/)
  context.config.panels[0].maxSelections = 1
  service.remove('apple', 'patch', 1)
  assert.deepEqual(service.current('apple').roleIds, ['verified', 'host', 'release'])
  service.add('apple', 'digest', 2)
  assert.throws(() => service.add('apple', 'patch', 3), /exclusive/)
  assert.throws(() => service.add('apple', 'event', 3), /limit/)
  assert.equal(service.current('apple').revision, 3)
})

test('conflicts distinguish externally assigned roles from removable selections across panels', () => {
  const { service, context, snapshot, restore } = setup()
  const digest = () => service.preview('berry', 'digest', 'add').reason
  const event = () => service.preview('berry', 'event', 'add').reason
  assert.match(digest(), /exclusive group.*staff/)
  assert.doesNotMatch(digest(), /Remove/)
  service.add('berry', 'release', 0)
  assert.match(event(), /limit reached.*Remove/)
  context.permissions.members[1].roleIds.push('release')
  assert.match(event(), /limit reached.*staff/)
  assert.doesNotMatch(event(), /Remove/)
  // Only trusted SQLite history can predate an external grant. Imports must
  // still reject replaying an addition on top of a pre-existing assignment.
  assert.throws(() => restore(snapshot()), /Invalid notification role history/)
  service.add('apple', 'patch', 0)
  assert.match(service.preview('apple', 'digest', 'add').reason, /Remove the other selection/)
})

test('changed limits and groups on existing selections block unrelated additions until resolved', () => {
  const { service, context, snapshot } = setup()
  service.add('apple', 'event', 0)
  service.add('apple', 'release', 1)
  const before = snapshot()
  const panel = context.config.panels[0]
  panel.maxSelections = 1
  assert.throws(() => service.add('apple', 'digest', 2), /limit/)
  panel.maxSelections = 2
  panel.roles[1].exclusiveGroup = panel.roles[2].exclusiveGroup = 'updates'
  assert.throws(() => service.add('apple', 'digest', 2), /exclusive group/)
  assert.deepEqual(snapshot(), before)
  service.remove('apple', 'event', 2)
  service.add('apple', 'digest', 3)
  assert.deepEqual(service.current('apple').selectedRoleIds, ['release', 'digest'])
})

test('preview grants no authority when later overwrites, managed roles or protected IDs change', () => {
  const { service, context, snapshot, restore } = setup()
  assert.ok(service.preview('apple', 'patch', 'add').allowed)
  context.permissions.overwrites.push({
    roleId: 'patch', channelId: 'chat', allow: ['SendMessagesInThreads'], deny: [],
  })
  assert.throws(() => service.add('apple', 'patch', 0), /grant SendMessagesInThreads at the thread/)
  context.permissions.overwrites.pop()
  context.administration.staffRoleIds.push('patch')
  assert.throws(() => service.add('apple', 'patch', 0), /staff/)
  context.administration.staffRoleIds.pop()
  service.add('apple', 'patch', 0)
  const before = snapshot()
  const grant = context.permissions.roles.find(role => role.id === 'patch')!
  grant.managed = true
  assert.throws(() => service.remove('apple', 'patch', 1), /managed/)
  grant.managed = false
  grant.permissions.push('Administrator')
  assert.throws(() => service.add('apple', 'event', 1), /Administrator/)
  assert.throws(() => service.current('apple'), /Administrator/)
  assert.throws(() => restore(before), /Invalid notification role history/)
  assert.deepEqual(service.history('apple'), before.events)
  assert.deepEqual(snapshot(), before)
})

test('malformed, stale, duplicate and out-of-order actions cannot change state', () => {
  const { service, clock, snapshot } = setup()
  service.add('apple', 'patch', 0)
  const before = snapshot()
  assert.throws(() => service.add('apple', 'release', 0), /latest/)
  assert.throws(() => service.remove('apple', 'patch', 0), /latest/)
  assert.throws(() => service.add('apple', 'patch', 1), /already/)
  assert.throws(() => service.remove('apple', 'event', 1), /not selected/)
  assert.throws(() => service.add('apple', 'staff', 1), /listed/)
  for (const revision of [-1, 0.1, NaN, Infinity, 4]) {
    assert.throws(() => service.add('apple', 'release', revision), SetupError)
  }
  for (const roleId of ['', 'bad id', 'a'.repeat(65), '@bot', '@everyone']) {
    assert.throws(() => service.add('apple', roleId, 1), SetupError)
    assert.throws(() => service.remove('apple', roleId, 1), SetupError)
  }
  assert.throws(() => Reflect.apply(service.preview, null, ['apple', 'event', 'publish']), SetupError)
  for (const at of [0, -1, 1.1, NaN, Infinity]) {
    clock.at = at
    assert.throws(() => service.remove('apple', 'patch', 1), /clock/)
  }
  assert.deepEqual(snapshot(), before)
})

test('a later timeout or disabled extension retains reads on restart and blocks writes and previews', () => {
  const { service, snapshot, restore, settings, context, muted } = setup()
  service.add('apple', 'event', 0)
  const before = snapshot()
  muted.add('apple')
  assert.throws(() => service.remove('apple', 'event', 1), /timeout/)
  assert.equal(service.current('apple').panels[0].roles[2].allowed, false)
  assert.deepEqual(restore(before).service.history('apple'), before.events)
  muted.clear()
  context.permissions.members[0].timedOut = true
  assert.throws(() => service.add('apple', 'patch', 1), /timeout/)
  context.permissions.members[0].timedOut = false
  settings.selfRoles = false
  const resumed = restore(before)
  for (const current of [service, resumed.service]) {
    assert.deepEqual(current.current('apple').selectedRoleIds, ['event'])
    assert.deepEqual(current.history('apple'), before.events)
    assert.deepEqual(current.history('moderator'), [])
    assert.equal(current.preview('apple', 'event', 'remove').allowed, false)
    assert.throws(() => current.remove('apple', 'event', 1), ModuleDisabled)
    assert.throws(() => current.add('apple', 'release', 1), ModuleDisabled)
  }
  const disabled = createSelfRoles(context, () => false, () => 1)
  assert.throws(() => disabled.add('apple', 'event', 0), ModuleDisabled)
  assert.deepEqual(snapshot(), before)
  assert.deepEqual(resumed.snapshot(), before)
  settings.selfRoles = true
  resumed.service.remove('apple', 'event', 1)
  assert.deepEqual(resumed.service.current('apple').selectedRoleIds, [])
})

test('restoration validates strict event shape, order, roster, revision, policy and the evolving selection', () => {
  const { service, restore, snapshot, clock, settings } = setup()
  service.add('apple', 'patch', 0)
  clock.at = 2
  service.add('berry', 'event', 0)
  service.add('apple', 'event', 1)
  service.remove('apple', 'patch', 2)
  const before = snapshot()
  assert.ok(selfRoleState.safeParse(before).success)
  const restored = restore(JSON.parse(JSON.stringify(before)))
  assert.deepEqual(restored.snapshot(), before)
  assert.deepEqual(restored.service.current('apple'), service.current('apple'))
  assert.throws(() => restored.service.add('apple', 'patch', 2), /latest/)
  assert.equal(restored.service.add('apple', 'digest', 3).revision, 4)
  settings.selfRoles = false
  const invalid = { message: 'Invalid notification role history.' }
  for (const patch of [
    { type: 'remove' }, { type: 'replace' }, { actor: 'missing' }, { actor: 'bot' }, { roleId: 'staff' },
    { roleId: 'patch' }, { roleId: 'digest' }, { actor: 'berry' }, { target: 'moderator' },
    { at: 1 }, { at: 1.2 }, { revision: 3 }, { revision: '2' }, { permissions: ['Administrator'] },
  ]) {
    const copy = snapshot()
    Object.assign(copy.events[2], patch)
    assert.throws(() => restore(copy), invalid)
  }
  assert.throws(() => restore({ ...before, version: 2 }), invalid)
  assert.throws(() => restore({ ...before, roles: [] }), invalid)
  assert.throws(() => restore({ ...before, events: [before.events[3]] }), invalid)
  assert.throws(() => restore({ ...before, events: [{ ...before.events[0], actor: 'berry', type: 'remove' }] }), invalid)
  assert.throws(() => restore({ ...before, events: [...before.events.slice(0, 3),
    { ...before.events[3], type: 'add', roleId: 'release' }] }), invalid)
  assert.deepEqual(snapshot(), before)
})

test('returned events, views, previews and snapshots cannot alter in-memory or restored data', () => {
  const { service, snapshot, restore } = setup()
  const added = service.add('apple', 'event', 0)
  const saved = snapshot()
  const resumed = restore(saved)
  added.actor = 'moderator'
  saved.events[0].roleId = 'patch'
  resumed.snapshot().events.pop()
  for (const current of [service, resumed.service]) {
    const view = current.current('apple')
    view.panels[0].roles[0].roleId = 'staff'
    view.roleIds.push('staff')
    view.selectedRoleIds.pop()
    current.preview('apple', 'release', 'add').roleIds.pop()
    current.history('apple')[0].revision = 50
    assert.deepEqual(current.current('apple').roleIds, ['verified', 'host', 'event'])
    assert.ok(current.preview('apple', 'patch', 'add').allowed)
    assert.equal(current.history('apple')[0].revision, 1)
  }
  assert.deepEqual(resumed.snapshot(), snapshot())
})
