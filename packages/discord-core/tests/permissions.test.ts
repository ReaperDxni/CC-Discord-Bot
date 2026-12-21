import assert from 'node:assert/strict'
import { test } from 'node:test'
import { schema } from '@reaperdxni/discord-core'
import { auditPermissions, compareRoleAccess, parsePermissions, parseThreads, type PermissionFixture, type ThreadScenario } from '@reaperdxni/discord-core/permissions'

function design() {
  return schema.parse({
    roles: ['Host', 'Player'],
    categories: [
      { name: 'Public', access: 'standard', text: ['chat'], voice: ['Lounge'] },
      { name: 'Staff', access: 'private', roles: ['Host'], text: ['staff', 'planning'] },
      { name: 'News', access: 'announcements', roles: ['Host'], text: ['updates'] },
    ],
  })
}

function sample(): PermissionFixture {
  return {
    version: 1,
    everyone: ['ViewChannel', 'ReadMessageHistory', 'SendMessages', 'SendMessagesInThreads', 'Speak'],
    roles: [
      { id: 'role-host', permissions: [] },
      { id: '@bot', permissions: ['ManageRoles'] },
      { id: 'role-player', permissions: ['Connect'] },
    ],
    members: [
      { id: 'guest', roleIds: [] },
      { id: 'player', roleIds: ['role-player'] },
      { id: 'dual', roleIds: ['role-host', 'role-player'] },
    ],
    overwrites: [],
  }
}

function lookup(fixture: PermissionFixture, config = design()) {
  const result = auditPermissions(config, fixture)
  return (id: string, name: string) => result.members.find(member => member.id === id)!
    .channels.find(channel => channel.name === name)!
}

test('multiple role overrides aggregate before member overrides regardless of order', () => {
  const fixture = sample()
  fixture.overwrites.push(
    { channelId: 'channel-chat', roleId: '@everyone', allow: [], deny: ['SendMessages'] },
    { channelId: 'channel-chat', roleId: 'role-player', allow: ['SendMessages'], deny: [] },
    { channelId: 'channel-chat', roleId: 'role-host', allow: [], deny: ['SendMessages'] },
  )
  const chat = () => lookup(fixture)('dual', 'chat').permissions
  assert.deepEqual(chat().SendMessages, { allowed: true, reason: 'Channel allow from role role-player' })
  fixture.roles.reverse()
  fixture.overwrites.reverse()
  assert.equal(chat().SendMessages!.allowed, true)
  fixture.overwrites.push({ channelId: 'channel-chat', memberId: 'dual', allow: [], deny: ['SendMessages'] })
  assert.equal(chat().SendMessages!.allowed, false)
  assert.match(chat().SendMessages!.reason, /member dual/)
  assert.equal(chat().SendMessagesInThreads!.allowed, true)
})

test('child-specific exceptions reveal private access without changing siblings or the input', () => {
  const fixture = sample()
  fixture.overwrites.push({ channelId: 'channel-staff', memberId: 'guest', allow: ['ViewChannel'], deny: [] })
  const before = structuredClone(fixture)
  const find = lookup(fixture)
  assert.equal(find('guest', 'staff').unexpectedPrivateAccess, true)
  assert.equal(find('guest', 'planning').permissions.ViewChannel!.allowed, false)
  assert.equal(find('guest', 'planning').permissions.SendMessages!.reason, 'Requires ViewChannel')
  assert.equal(find('bot', 'planning').permissions.ViewChannel!.allowed, true)
  assert.equal(find('bot', 'planning').unexpectedPrivateAccess, false)
  assert.equal(find('dual', 'staff').unexpectedPrivateAccess, false)
  assert.deepEqual(fixture, before)
})

test('explicit role replacement and restricted posting keep thread replies separate', () => {
  const fixture = sample()
  fixture.overwrites.push({ channelId: 'channel-staff', roleId: 'role-host', allow: [], deny: [] })
  const find = lookup(fixture)
  assert.equal(find('dual', 'staff').permissions.ViewChannel!.allowed, false)
  assert.equal(find('dual', 'planning').permissions.ViewChannel!.allowed, true)
  assert.equal(find('dual', 'updates').permissions.SendMessages!.allowed, true)
  assert.equal(find('dual', 'updates').permissions.SendMessagesInThreads!.allowed, false)
  assert.equal(find('player', 'updates').permissions.SendMessages!.allowed, false)
})

test('voice and stage decisions require visibility and connection, including flags above bit 31', () => {
  const config = design()
  config.categories[0].channels.push({ id: 'stage', name: 'Stage', type: 'stage' })
  const fixture = sample()
  fixture.overwrites.push(
    { channelId: 'stage', roleId: 'role-player', allow: ['RequestToSpeak'], deny: [] },
    { channelId: 'stage', memberId: 'dual', allow: [], deny: ['ViewChannel'] },
  )
  const find = lookup(fixture, config)
  assert.equal(find('guest', 'Lounge').permissions.Speak!.reason, 'Requires Connect')
  assert.equal(find('player', 'Lounge').permissions.Speak!.allowed, true)
  assert.equal(find('player', 'Stage').permissions.RequestToSpeak!.allowed, true)
  assert.equal(find('dual', 'Stage').permissions.RequestToSpeak!.allowed, false)
  assert.equal(find('dual', 'Stage').permissions.Connect!.allowed, false)
  assert.ok(!('Speak' in find('player', 'Stage').permissions))
})

test('timeouts retain only existing view and history, while admins and owners bypass overwrites', () => {
  const fixture = sample()
  fixture.members.push({ id: 'owner', roleIds: [], owner: true, timedOut: true })
  fixture.members[0].timedOut = true
  fixture.members[1].timedOut = true
  fixture.roles[2].permissions.push('Administrator')
  fixture.overwrites.push({ channelId: 'channel-chat', memberId: 'guest', allow: ['SendMessages'], deny: [] })
  const find = lookup(fixture)
  assert.equal(find('guest', 'chat').permissions.SendMessages!.allowed, false)
  assert.equal(find('guest', 'chat').permissions.ReadMessageHistory!.allowed, true)
  assert.equal(find('guest', 'staff').permissions.ReadMessageHistory!.allowed, false)
  assert.match(find('player', 'staff').permissions.SendMessages!.reason, /Administrator/)
  assert.equal(find('player', 'staff').unexpectedPrivateAccess, true)
  assert.equal(find('owner', 'staff').permissions.SendMessages!.reason, 'Server owner')
})

test('assignment requires ManageRoles, lower position and an unmanaged target, even for admins', () => {
  const fixture = sample()
  const check = () => auditPermissions(design(), fixture).assignments
  assert.deepEqual(check().map(role => role.allowed), [false, true])
  fixture.roles[1].permissions = []
  assert.match(check()[1].reason, /No server grant for ManageRoles/)
  fixture.roles[1].permissions = ['Administrator']
  assert.deepEqual(check().map(role => role.allowed), [false, true])
  fixture.roles[2].managed = true
  assert.match(check()[1].reason, /Integration/)
  fixture.roles.reverse()
  assert.equal(check().find(role => role.roleId === 'role-host')!.allowed, true)
})

test('malformed fixtures and ambiguous references fail closed without echoing input', () => {
  const config = design()
  assert.deepEqual(parsePermissions(JSON.stringify(sample())), sample())
  assert.throws(() => parsePermissions('{"version":1,"version":2}'), /Duplicate JSON/)
  assert.throws(() => parsePermissions(' '.repeat(131073)), /128 KB/)
  assert.throws(() => parsePermissions(JSON.stringify({ ...sample(), token: 'private-value' })),
    { message: 'Invalid permission fixture at root. Check fields, limits and duplicate values.' })
  const invalid = (mutate: (s: PermissionFixture) => void) => {
    const data = sample()
    mutate(data)
    assert.throws(() => auditPermissions(config, data))
  }
  invalid(s => s.roles.splice(1, 1))
  invalid(s => s.roles.push(s.roles[0]))
  invalid(s => s.members.push({ id: 'bot', roleIds: [] }))
  invalid(s => s.members[0].roleIds.push('unknown'))
  invalid(s => s.members[1].roleIds.push('role-player'))
  invalid(s => { s.members[0].owner = s.members[1].owner = true })
  invalid(s => s.everyone.push('ViewChannel'))
  const row = { channelId: 'channel-chat', memberId: 'guest', allow: [], deny: [] }
  invalid(s => s.overwrites.push(row, row))
  invalid(s => s.overwrites.push({ ...row, memberId: 'unknown' }))
  invalid(s => s.overwrites.push({ ...row, channelId: 'unknown' }))
  invalid(s => s.overwrites.push({ ...row, roleId: 'role-host' }))
  invalid(s => s.overwrites.push({ ...row, allow: ['Speak'], deny: ['Speak'] }))
  assert.throws(() => parsePermissions(JSON.stringify({ ...sample(), overwrites: [{ ...row, allow: ['Administrator'] }] })))
})

test('thread creation flags follow the channel type, overrides, and forum posting rules', () => {
  const config = design()
  config.categories[0].channels.push(
    { id: 'updates', name: 'announcement', type: 'announcement' },
    { id: 'ideas', name: 'forum', type: 'forum' },
  )
  const fixture = sample()
  fixture.roles[2].permissions.push('CreatePublicThreads', 'CreatePrivateThreads')
  const find = lookup(fixture, config)
  assert.equal(find('player', 'chat').permissions.CreatePrivateThreads!.allowed, true)
  assert.equal(find('player', 'announcement').permissions.CreatePublicThreads!.allowed, true)
  assert.equal(find('player', 'announcement').permissions.CreatePrivateThreads, undefined)
  assert.equal(find('player', 'updates').permissions.CreatePublicThreads!.allowed, false)
  assert.equal(find('player', 'staff').permissions.CreatePublicThreads!.allowed, false)
  assert.equal(find('player', 'Lounge').permissions.CreatePublicThreads, undefined)
  assert.equal(find('guest', 'forum').permissions.SendMessages!.allowed, true)
  assert.equal(find('guest', 'forum').permissions.CreatePublicThreads, undefined)
})

test('thread membership never overrides parent visibility and managers still need reply permission', () => {
  const fixture = sample()
  fixture.roles[0].permissions.push('ManageThreads')
  fixture.overwrites.push({ channelId: 'channel-chat', memberId: 'dual', allow: [], deny: ['SendMessagesInThreads'] })
  const threads: ThreadScenario[] = [
    { id: 'invited', channelId: 'channel-chat', visibility: 'private', memberIds: ['player'] },
    { id: 'hidden', channelId: 'channel-staff', visibility: 'private', memberIds: ['player'] },
  ]
  const report = auditPermissions(design(), fixture, threads)
  const find = (member: string, id: string) => report.members.find(m => m.id === member)!.channels
    .flatMap(c => c.threads).find(t => t.id === id)!.permissions
  assert.equal(find('guest', 'invited').ViewThread.allowed, false)
  assert.equal(find('guest', 'invited').ReadMessageHistory.allowed, false)
  assert.equal(find('player', 'invited').SendMessagesInThreads.allowed, true)
  assert.equal(find('player', 'hidden').ViewThread.allowed, false)
  assert.match(find('dual', 'invited').ViewThread.reason, /ManageThreads/)
  assert.equal(find('dual', 'invited').SendMessagesInThreads.allowed, false)
  assert.equal(find('bot', 'hidden').ViewThread.allowed, false)
})

test('locked and archived threads, timeouts and high permission bits are evaluated independently', () => {
  const fixture = sample()
  fixture.members[0].timedOut = true
  fixture.overwrites.push({ channelId: 'channel-chat', roleId: 'role-host', allow: ['ManageThreads'], deny: [] })
  const base = { channelId: 'channel-chat', memberIds: [], visibility: 'public' as const }
  const scenarios = [
    { ...base, id: 'locked', locked: true },
    { ...base, id: 'archived', archived: true },
    { ...base, id: 'both', locked: true, archived: true },
  ]
  const before = structuredClone(scenarios)
  const { members } = auditPermissions(design(), fixture, scenarios)
  const threads = (id: string) => members.find(person => person.id === id)!.channels[0].threads
  assert.equal(threads('player')[0].permissions.SendMessagesInThreads.allowed, false)
  assert.equal(threads('player')[1].wouldUnarchive, true)
  assert.equal(threads('player')[2].wouldUnarchive, false)
  assert.equal(threads('dual')[2].wouldUnarchive, true)
  assert.equal(threads('guest')[1].wouldUnarchive, false)
  assert.equal(threads('guest')[1].permissions.ViewThread.allowed, true)
  assert.deepEqual(scenarios, before)
})

test('thread scenarios reject unknown parents and members, invalid types, duplicate IDs and invalid JSON', () => {
  const config = design()
  config.categories[0].channels.push({ id: 'ideas', name: 'forum', type: 'forum' })
  const row: ThreadScenario = { id: 'one', channelId: 'channel-chat', visibility: 'private', memberIds: ['guest'] }
  const run = (...threads: ThreadScenario[]) => auditPermissions(config, sample(), threads)
  assert.deepEqual(parseThreads(JSON.stringify({ version: 1, threads: [row] })), [row])
  assert.throws(() => parseThreads('{"version":1,"version":1}'), /Duplicate JSON/)
  assert.throws(() => parseThreads('{"version":2,"threads":[]}'), /version 1/)
  assert.throws(() => parseThreads(' '.repeat(131073)), /128 KiB/)
  assert.throws(() => run(row, row), /Duplicate thread/)
  assert.throws(() => run({ ...row, memberIds: ['guest', 'guest'] }), /Invalid thread/)
  assert.throws(() => run({ ...row, memberIds: ['missing'] }), /Unknown thread member/)
  assert.throws(() => run({ ...row, channelId: 'missing' }), /Invalid thread parent/)
  assert.throws(() => run({ ...row, channelId: config.categories[0].channels[1].id }), /Invalid thread parent/)
  assert.throws(() => run({ ...row, channelId: 'ideas' }), /Private threads require/)
})

test('assignment comparison exposes sensitive gains and losses even if the hierarchy blocks the bot', () => {
  const fixture = sample()
  fixture.roles[0].permissions.push('ManageRoles', 'ManageThreads')
  fixture.overwrites.push({ channelId: 'channel-chat', roleId: 'role-host', allow: [], deny: ['SendMessages'] })
  const before = structuredClone(fixture)
  const impact = compareRoleAccess(design(), fixture, 'player', 'role-host', [
    { id: 'invite-only', channelId: 'channel-chat', visibility: 'private', memberIds: [] },
  ])
  assert.equal(impact.assignment.allowed, false)
  assert.equal(impact.alreadyAssigned, false)
  const change = (id: string, flag: string) => impact.changes.find(row => row.id === id && row.permission === flag)!
  assert.equal(change('channel-staff', 'ViewChannel').review, true)
  assert.equal(change('invite-only', 'ViewThread').review, true)
  assert.equal(change('server', 'ManageRoles').review, true)
  assert.equal(change('channel-chat', 'SendMessages').before.allowed, true)
  assert.equal(change('channel-chat', 'SendMessages').after.allowed, false)
  assert.deepEqual(fixture, before)
})

test('assignment comparison preserves individual overrides and rejects unknown profiles and targets', () => {
  const fixture = sample()
  fixture.overwrites.push({ channelId: 'channel-staff', memberId: 'player', allow: [], deny: ['ViewChannel'] })
  const compare = (member: string, role: string) => compareRoleAccess(design(), fixture, member, role)
  assert.equal(compare('player', 'role-host').changes.some(row => row.id === 'channel-staff'), false)
  const unchanged = compare('player', 'role-player')
  assert.equal(unchanged.alreadyAssigned, true)
  assert.deepEqual(unchanged.changes, [])
  assert.throws(() => compare('bot', 'role-player'), /sample member/)
  assert.throws(() => compare('unknown', 'role-player'), /sample member/)
  assert.throws(() => compare('guest', '@bot'), /Unknown assignment/)
})
