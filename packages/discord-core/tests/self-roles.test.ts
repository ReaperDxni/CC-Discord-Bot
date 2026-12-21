import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createSelfRolePolicy, parseSelfRoles, selfRolesSchema, type SelfRoleContext, type SelfRolesConfig,
} from '@reaperdxni/discord-core'
import { compareRoleAccess, type Decision } from '@reaperdxni/discord-core/permissions'

function panels(): SelfRolesConfig {
  return {
    version: 1,
    panels: [
      { id: 'news', title: 'News', maxSelections: 2, roles: [
        { roleId: 'patch', description: 'Patch notes', exclusiveGroup: 'frequency' },
        { roleId: 'events', description: 'Event reminders' },
        { roleId: 'releases', description: 'Game releases' },
      ] },
      { id: 'digest', title: 'Summaries', maxSelections: 1, roles: [
        { roleId: 'weekly', description: 'Weekly digest', exclusiveGroup: 'frequency' },
      ] },
    ],
  }
}

function scenario(): SelfRoleContext {
  const ids = ['higher', 'staff', 'tester', 'verified', 'host', 'other', 'patch', 'events', 'releases', 'weekly']
  return {
    config: panels(),
    administration: { staffRoleIds: ['staff'], testerRoleId: 'tester' },
    verificationRoleId: 'verified',
    layout: {
      version: 1,
      server: { name: 'Orchard', description: '' },
      roles: ids.map(id => ({ id, name: id })),
      categories: [
        { id: 'general', name: 'General', access: 'standard', roles: [],
          channels: [{ id: 'lobby', name: 'lobby', type: 'text' }, { id: 'room', name: 'Room', type: 'voice' }] },
        { id: 'closed', name: 'Closed', access: 'private', roles: ['host'],
          channels: [{ id: 'planning', name: 'planning', type: 'text' }] },
        { id: 'updates', name: 'Updates', access: 'announcements', roles: ['host'],
          channels: [{ id: 'announcements', name: 'announcements', type: 'text' }] },
      ],
    },
    permissions: {
      version: 1,
      everyone: ['ViewChannel', 'SendMessages', 'SendMessagesInThreads', 'Connect'],
      roles: ['higher', '@bot', ...ids.slice(1)].map(id => ({
        id, permissions: id === '@bot' ? ['ManageRoles'] : [],
      })),
      members: [
        { id: 'guest', roleIds: [] },
        { id: 'player', roleIds: ['verified', 'other'] },
        { id: 'subscriber', roleIds: ['verified', 'patch', 'events'] },
        { id: 'organizer', roleIds: ['host'] },
        { id: 'owner', roleIds: [], owner: true },
      ],
      overwrites: [],
    },
    threads: [{ id: 'private', channelId: 'lobby', visibility: 'private', memberIds: ['player', 'subscriber'] }],
  }
}

function denied(decision: Decision, expected: RegExp) {
  assert.equal(decision.allowed, false)
  assert.match(decision.reason, expected)
}

test('optional version 1 notification panels default to no grants and reject ambiguous or oversized JSON', () => {
  assert.deepEqual(parseSelfRoles(), { version: 1, panels: [] })
  assert.deepEqual(parseSelfRoles(JSON.stringify(panels())), panels())
  assert.throws(() => parseSelfRoles('{"version":1,"version":1,"panels":[]}'), /Duplicate JSON/)
  assert.throws(() => parseSelfRoles(' '.repeat(131073)), /128 KiB/)
  assert.throws(() => parseSelfRoles('{"version":1,"panels":[],"private-value":true}'),
    error => error instanceof Error && !error.message.includes('private-value'))
  const policy = createSelfRolePolicy({ ...scenario(), config: parseSelfRoles() })
  denied(policy.check('guest', 'patch', 'add'), /listed/)
})

test('strict validation applies to decoded input and prevents ambiguous panel or option rules', () => {
  const [news, digest] = panels().panels
  for (const invalid of [
    { version: 2, panels: [] },
    { version: 1, panels: [news, { ...digest, id: news.id }] },
    { version: 1, panels: [news, { ...digest, roles: [news.roles[0]] }] },
    ...[
      { id: 'bad ID' }, { title: ' ' }, { roles: [] }, { maxSelections: 0 }, { maxSelections: 1.5 },
      { maxSelections: 4 }, { extra: false }, { roles: [news.roles[0], news.roles[0]] },
      ...[{ roleId: '@bot' }, { roleId: '@everyone' }, { exclusiveGroup: '' }, { description: '  ' },
        { description: 'a\nb' }, { description: 'a'.repeat(301) }, { grant: true }]
        .map(fields => ({ roles: [{ ...digest.roles[0], ...fields }] })),
    ].map(fields => ({ version: 1, panels: [{ ...news, ...fields }] })),
  ]) {
    assert.equal(selfRolesSchema.safeParse(invalid).success, false)
    assert.throws(() => parseSelfRoles(JSON.stringify(invalid)), /Invalid notification panels/)
  }
  const input = scenario()
  input.config.panels[0].roles[0].roleId = 'weekly'
  assert.throws(() => createSelfRolePolicy(input), /only once/)
})

test('safe additions and removals preserve input and depend only on explicitly listed IDs', () => {
  const input = scenario()
  input.layout.roles.find(role => role.id === 'patch')!.name = 'Renamed notification'
  const before = structuredClone(input)
  const { inspect, check } = createSelfRolePolicy(input)
  assert.ok(inspect('patch').allowed)
  assert.ok(check('player', 'patch', 'add').allowed)
  assert.ok(check('subscriber', 'patch', 'remove').allowed)
  assert.ok(check('organizer', 'patch', 'add').allowed)
  denied(check('player', 'other', 'remove'), /listed/)
  denied(check('player', 'Renamed notification', 'add'), /listed/)
  denied(check('player', '@bot', 'add'), /listed/)
  denied(check('bot', 'events', 'add'), /profile/)
  denied(check('missing', 'events', 'add'), /profile/)
  denied(check('player', 'patch', 'remove'), /not selected/)
  denied(check('subscriber', 'events', 'add'), /already selected/)
  assert.deepEqual(input, before)
})

test('counts actual selections per panel and enforces exclusive groups across panels', () => {
  const input = scenario()
  const { check } = createSelfRolePolicy(input)
  denied(check('subscriber', 'releases', 'add'), /limit reached \(2\)/)
  denied(check('subscriber', 'weekly', 'add'), /exclusive group/)
  input.permissions.members[2].roleIds = ['events', 'releases']
  assert.ok(createSelfRolePolicy(input).check('subscriber', 'weekly', 'add').allowed)
  input.config.panels[0].maxSelections = 1
  assert.ok(createSelfRolePolicy(input).check('subscriber', 'events', 'remove').allowed)
  denied(check('subscriber', 'weekly', 'add'), /exclusive group/)
})

test('only suggest a removal when a member can free the requested slot', () => {
  const { check } = createSelfRolePolicy(scenario())
  const external = new Set(['patch', 'events'])
  denied(check('subscriber', 'patch', 'remove', external), /assigned outside.*Ask staff/)
  denied(check('subscriber', 'releases', 'add', external), /limit reached.*Ask staff/)
  denied(check('subscriber', 'weekly', 'add', external), /exclusive group.*Ask staff/)
  external.delete('events')
  denied(check('subscriber', 'releases', 'add', external), /limit reached.*Remove a selection you added/)
  denied(check('subscriber', 'weekly', 'add', external), /exclusive group.*Ask staff/)
  denied(check('subscriber', 'weekly', 'add', new Set(['events'])), /Remove the other selection/)
})

test('tightened rules distinguish mixed and fully external conflicts even on an unrelated addition', () => {
  const input = scenario()
  const panel = input.config.panels[0]
  panel.roles[0].exclusiveGroup = 'news'
  panel.roles[1].exclusiveGroup = 'news'
  const mixed = new Set(['patch'])
  const external = new Set(['patch', 'events'])
  const group = createSelfRolePolicy(input)
  denied(group.check('subscriber', 'weekly', 'add', mixed), /Remove.*existing exclusive group/)
  denied(group.check('subscriber', 'weekly', 'add', external), /exclusive group.*Ask staff/)
  delete panel.roles[1].exclusiveGroup
  panel.maxSelections = 1
  const limit = createSelfRolePolicy(input)
  denied(limit.check('subscriber', 'weekly', 'add', mixed), /limit reached.*Remove/)
  denied(limit.check('subscriber', 'weekly', 'add', external), /limit reached.*Ask staff/)
  denied(limit.check('subscriber', 'releases', 'add', mixed), /limit reached.*Ask staff/)
  assert.ok(limit.check('subscriber', 'events', 'remove', mixed).allowed)
})

test('missing references, administration, verification and hierarchy fail closed', () => {
  const input = scenario()
  input.config.panels[0].roles.push(...['missing', 'higher', 'verified', 'staff', 'tester', 'host'].map(roleId =>
    ({ roleId, description: 'Fictional subscription' })))
  input.permissions.roles.find(role => role.id === 'events')!.managed = true
  const { inspect, check } = createSelfRolePolicy(input)
  denied(check('guest', 'missing', 'add'), /Unknown/)
  denied(inspect('higher'), /below the bot/)
  denied(check('subscriber', 'events', 'remove'), /managed/)
  denied(check('player', 'verified', 'remove'), /verification/)
  denied(check('guest', 'staff', 'add'), /staff/)
  denied(check('guest', 'tester', 'add'), /tester/)
  denied(inspect('host'), /restricted/)
  input.permissions.roles[1].permissions = []
  denied(createSelfRolePolicy(input).check('guest', 'patch', 'add'), /ManageRoles/)
  assert.throws(() => createSelfRolePolicy({ ...input, verificationRoleId: 'unknown' }), /verification/)
  assert.throws(() => createSelfRolePolicy({ ...input, administration: { staffRoleIds: ['unknown'] } }), /staff/)
  input.permissions.members[1].roleIds.push('unknown')
  assert.throws(() => createSelfRolePolicy(input), /Unknown sample member role/)
})

test('server grants are unsafe even when an owner or baseline permission masks the change', () => {
  for (const flag of ['Administrator', 'ManageRoles', 'ManageThreads', 'SendMessages', 'Speak'] as const) {
    const input = scenario()
    input.permissions.roles.find(role => role.id === 'patch')!.permissions = [flag]
    const { inspect, check } = createSelfRolePolicy(input)
    denied(inspect('patch'), new RegExp(flag))
    denied(check('owner', 'patch', 'add'), /server grants/)
    assert.equal(check('guest', 'patch', 'add').allowed, false)
    assert.equal(check('subscriber', 'patch', 'remove').allowed, false)
  }
})

test('restricted category permissions stay unsafe when existing roles mask every effective change', () => {
  for (const category of ['closed', 'updates']) {
    const { layout, permissions, threads, ...rest } = scenario()
    layout.categories.find(item => item.id === category)!.roles.push('patch')
    assert.deepEqual(compareRoleAccess(layout, permissions, 'organizer', 'patch', threads).changes, [])
    const { check } = createSelfRolePolicy({ ...rest, layout, permissions, threads })
    denied(check('organizer', 'patch', 'add'), /restricted/)
    denied(check('guest', 'patch', 'add'), /grant (ViewChannel|SendMessages)/)
  }
})

test('individual exceptions and other role allows cannot hide channel rules from the policy', () => {
  const input = scenario()
  input.permissions.overwrites.push(
    { channelId: 'planning', memberId: 'player', deny: ['ViewChannel'], allow: [] },
    { channelId: 'planning', roleId: 'patch', deny: [], allow: ['ViewChannel'] },
    { channelId: 'room', roleId: 'other', deny: [], allow: ['Connect'] },
    { channelId: 'room', roleId: 'patch', deny: ['Connect'], allow: [] },
  )
  assert.deepEqual(compareRoleAccess(input.layout, input.permissions, 'player', 'patch', input.threads).changes, [])
  denied(createSelfRolePolicy(input).check('player', 'patch', 'add'), /overrides/)
})

test('combined memberships expose gains invisible on a newcomer, including removal of a deny', () => {
  const input = scenario()
  input.permissions.overwrites.push(
    { channelId: 'room', roleId: 'other', deny: ['Connect'], allow: [] },
    { channelId: 'room', roleId: 'patch', deny: [], allow: ['Connect'] },
    { channelId: 'lobby', roleId: 'events', deny: ['SendMessagesInThreads'], allow: [] },
  )
  assert.deepEqual(compareRoleAccess(input.layout, input.permissions, null, 'patch', input.threads).changes, [])
  const { check } = createSelfRolePolicy(input)
  denied(check('player', 'patch', 'add'), /grant Connect at the channel/)
  denied(check('subscriber', 'events', 'remove'), /grant SendMessagesInThreads at the thread/)
  denied(check('player', 'events', 'add'), /remove SendMessagesInThreads at the thread/)
  input.threads![0].memberIds.push('unknown')
  assert.throws(() => createSelfRolePolicy(input), /Unknown thread member/)
})
