import assert from 'node:assert/strict'
import { test } from 'node:test'
import { schema } from '@reaperdxni/discord-core'
import { type PermissionFixture } from '@reaperdxni/discord-core/permissions'
import { permissionPreview } from '../src/permissions.ts'

const config = schema.parse({
  roles: ['Host', 'Visitor'],
  categories: [
    { name: 'News', access: 'announcements', roles: ['Host'], text: ['entry'] },
    { name: 'Private', access: 'private', roles: ['Host'], text: ['planning'] },
  ],
})
const community = {
  version: 1 as const,
  welcome: { channelId: 'channel-entry', template: 'Welcome!' },
  verification: { rulesChannelId: 'channel-entry', roleId: 'role-visitor' },
}
function fixture(): PermissionFixture {
  return {
    version: 1, everyone: ['ViewChannel', 'SendMessages'],
    roles: [
      { id: 'role-host', permissions: [] },
      { id: '@bot', permissions: ['ManageRoles'] },
      { id: 'role-visitor', permissions: [] },
    ],
    members: [{ id: 'visitor', roleIds: ['role-visitor'] }], overwrites: [],
  }
}

test('CLI checks posting and role assignment independently and explains a narrow bot exception', () => {
  const data = fixture()
  const run = (...args: string[]) => permissionPreview(config, community, data, args)
  assert.match(run(), /BLOCKED · Post welcome in #entry/)
  assert.match(run(), /PASS · Assign role-visitor/)
  assert.match(run('bot', 'channel-entry'), /NO +SendMessages · Channel deny/)
  data.overwrites.push({ channelId: 'channel-entry', memberId: 'bot', allow: ['SendMessages'], deny: [] })
  data.roles.reverse()
  assert.match(run('bot', 'channel-entry'), /YES +SendMessages · Channel allow from member bot/)
  assert.match(run('visitor', 'channel-entry'), /NO +SendMessages/)
  assert.match(run(), /BLOCKED · Assign role-visitor/)
  data.overwrites.push({ channelId: 'channel-planning', memberId: 'visitor', allow: ['ViewChannel'], deny: [] })
  const result = JSON.parse(run('--json'))
  assert.equal(result.offline, true)
  assert.deepEqual(result.checks.map((check: { allowed: boolean }) => check.allowed), [true, false])
  assert.match(result.warnings[0], /visitor can see private #planning/)
  assert.ok(!('confirmation' in result))
})

test('CLI handles disabled verification, invalid filters and broken references', () => {
  const run = (...args: string[]) => permissionPreview(config, { ...community, verification: undefined }, fixture(), args)
  assert.doesNotMatch(run(), /Assign/)
  assert.throws(() => run('--apply'), /Expected permissions/)
  assert.throws(() => run('visitor', '--json'), /Expected permissions/)
  assert.throws(() => run('unknown'), /Unknown member/)
  assert.throws(() => run('visitor', 'missing'), /Unknown channel/)
  assert.throws(() => permissionPreview(config, {
    ...community, verification: { ...community.verification, roleId: 'missing' },
  }, fixture(), []), /Unknown verification role/)
})

test('a technically assignable verification role can still carry elevated privileges', () => {
  const data = fixture()
  data.roles[2].permissions.push('ManageRoles')
  const result = JSON.parse(permissionPreview(config, community, data, ['--json']))
  assert.equal(result.checks[1].allowed, true)
  assert.match(result.warnings[0], /Review verification role role-visitor/)
})

test('offline role comparison prints hypothetical changes separately from the bot hierarchy check', () => {
  const run = (...args: string[]) => permissionPreview(config, community, fixture(), ['--compare-role', ...args])
  assert.match(run('visitor', 'role-host'), /Bot assignment · BLOCKED[\s\S]+REVIEW[\s\S]+NO → YES/)
  assert.match(run('visitor', 'role-visitor'), /already holds this role/)
  const result = JSON.parse(run('visitor', 'role-host', '--json'))
  assert.equal(result.offline, true)
  assert.equal(result.assignment.allowed, false)
  assert.ok(result.changes.some((change: { review: boolean }) => change.review))
  assert.throws(() => run('visitor'), /Expected permissions/)
  assert.throws(() => run('visitor', 'role-host', '--apply'), /Expected permissions/)
})

test('bot reply checks explain private membership and show when a reply would reopen an archived thread', () => {
  const data = fixture()
  const row = { id: 'inbox', channelId: 'channel-entry', visibility: 'private' as const,
    memberIds: [] as string[], archived: true, checkBotReply: true }
  const run = (...args: string[]) => permissionPreview(config, community, data, args, [row])
  assert.match(run(), /BLOCKED · Reply in inbox · Requires membership/)
  row.memberIds.push('bot')
  assert.match(run(), /BLOCKED · Reply in inbox · Channel deny/)
  data.overwrites.push({ channelId: row.channelId, memberId: 'bot', allow: ['SendMessagesInThreads'], deny: [] })
  assert.match(run(), /PASS · Reply in inbox .*Would reopen/)
  assert.match(run('bot', 'channel-entry'), /Thread inbox · private · archived[\s\S]+Replying would reopen/)
  assert.equal(JSON.parse(run('--json')).checks.at(-1).allowed, true)
})

test('verification checks an independent newcomer for private access through channel exceptions', () => {
  const data = fixture()
  data.overwrites.push(
    { channelId: 'channel-planning', roleId: 'role-visitor', allow: ['ViewChannel'], deny: [] },
    { channelId: 'channel-planning', memberId: 'visitor', allow: [], deny: ['ViewChannel'] },
  )
  const result = JSON.parse(permissionPreview(config, community, data, ['--json']))
  assert.match(result.warnings[0], /Review verification role role-visitor/)
  assert.equal(result.verificationImpact.memberId, null)
  const [change] = result.verificationImpact.changes
  assert.equal(change.id, 'channel-planning')
  assert.equal(change.permission, 'ViewChannel')
  assert.equal(change.review, true)
})
