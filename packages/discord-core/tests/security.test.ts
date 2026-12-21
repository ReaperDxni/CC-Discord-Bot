import { test } from 'node:test'
import assert from 'node:assert/strict'
import { schema } from '@reaperdxni/discord-core'
import type { PermissionFixture, ThreadScenario } from '@reaperdxni/discord-core/permissions'
import { inspectSecurity, securityReport } from '@reaperdxni/discord-core/security'

const config = schema.parse({
  roles: ['Host', 'Visitor'],
  categories: [
    { name: 'Public', access: 'standard', text: ['chat'] },
    { name: 'Staff', access: 'private', roles: ['Host'], text: ['staff', 'planning'] },
    { name: 'News', access: 'announcements', roles: ['Host'], text: ['news'] },
  ],
})
function fixture(): PermissionFixture {
  return {
    version: 1,
    everyone: ['ViewChannel', 'ReadMessageHistory', 'SendMessages', 'SendMessagesInThreads'],
    roles: [
      { id: 'role-host', permissions: [] },
      { id: '@bot', permissions: ['ManageRoles'] },
      { id: 'role-visitor', permissions: [] },
    ],
    members: [{ id: 'guest', roleIds: [] }, { id: 'owner', roleIds: [], owner: true }],
    overwrites: [],
  }
}

function report(input: PermissionFixture, threads: ThreadScenario[] = []) {
  return securityReport(inspectSecurity(config, input, threads).findings)
}

test('ordinary access, owner bypass and private bot visibility produce no findings', () => {
  const data = fixture()
  assert.deepEqual(report(data).counts, { critical: 0, high: 0, medium: 0, low: 0 })
  data.members = []
  assert.deepEqual(report(data).findings, [])
})

test('an unrepresented role and a single member exception expose separate private children', () => {
  const data = fixture()
  data.overwrites.push(
    { channelId: 'channel-staff', roleId: 'role-visitor', allow: ['ViewChannel'], deny: [] },
    { channelId: 'channel-planning', memberId: 'guest', allow: ['ViewChannel'], deny: [] },
  )
  const before = structuredClone(data)
  const result = report(data)
  assert.deepEqual(result.findings.map(row => [row.target, row.subjects]), [
    ['channel-planning', ['member/guest']], ['channel-staff', ['role/role-visitor']],
  ])
  assert.equal(result.counts.high, 2)
  assert.deepEqual(data, before)
  data.overwrites.reverse()
  assert.deepEqual(report(data), result)
})

test('a masked sample cannot conceal an everyone leak or a restricted thread posting grant', () => {
  const data = fixture()
  data.overwrites = [
    { channelId: 'channel-staff', roleId: '@everyone', allow: [], deny: [] },
    { channelId: 'channel-staff', memberId: 'guest', allow: [], deny: ['ViewChannel'] },
    { channelId: 'channel-news', roleId: 'role-visitor', allow: ['SendMessagesInThreads'], deny: [] },
  ]
  const result = report(data)
  assert.deepEqual(result.findings.map(row => row.code), ['PRIVATE_CHANNEL_VISIBLE', 'POSTING_OUTSIDE_POLICY'])
  assert.equal(result.counts.critical, 1)
  assert.deepEqual(result.findings[0].subjects, ['@everyone', 'role/role-visitor'])
  assert.deepEqual(result.findings[1].subjects, ['role/role-visitor'])
})

test('role combinations are tested even when neither role alone can post', () => {
  const data = fixture()
  data.members.push({ id: 'combined', roleIds: ['role-host', 'role-visitor'] })
  data.overwrites = [
    { channelId: 'channel-news', roleId: '@everyone', deny: ['ViewChannel', 'SendMessages', 'SendMessagesInThreads'], allow: [] },
    { channelId: 'channel-news', roleId: 'role-host', deny: [], allow: ['ViewChannel'] },
    { channelId: 'channel-news', roleId: 'role-visitor', deny: [], allow: ['SendMessagesInThreads'] },
  ]
  const result = report(data)
  assert.equal(result.counts.high, 1)
  assert.deepEqual(result.findings[0].subjects, ['member/combined'])
})

test('privileged grants and assignable elevated roles are classified independently', () => {
  const data = fixture()
  data.everyone.push('ManageRoles')
  data.roles[0].permissions.push('ManageRoles')
  data.roles[1].permissions.push('Administrator')
  data.roles[2].permissions.push('Administrator')
  const result = report(data)
  assert.deepEqual(result.counts, { critical: 1, high: 3, medium: 1, low: 0 })
  assert.equal(result.findings[0].code, 'EVERYONE_PRIVILEGE')
  assert.deepEqual(result.findings.filter(row => row.code === 'BOT_CAN_GRANT_PRIVILEGE').map(row => row.target),
    ['role-visitor'])
  data.roles[2].managed = true
  assert.ok(!report(data).findings.some(row => row.code === 'BOT_CAN_GRANT_PRIVILEGE'))
})

test('private thread invitations, management access, blocked replies and archive effects stay distinct', () => {
  const data = fixture()
  data.roles[2].permissions.push('ManageThreads')
  const thread: ThreadScenario = { id: 'discussion', channelId: 'channel-chat', visibility: 'private',
    memberIds: ['guest'], archived: true, checkBotReply: true }
  const findings = report(data, [thread]).findings
  assert.deepEqual(findings.map(row => row.code), ['BOT_THREAD_REPLY_BLOCKED', 'PRIVATE_THREAD_MANAGER'])
  assert.deepEqual(findings[1].subjects, ['role/role-visitor'])
  thread.memberIds.push('bot')
  assert.equal(report(data, [thread]).findings.at(-1)!.code, 'BOT_THREAD_REOPENS')
  thread.locked = true
  assert.equal(report(data, [thread]).counts.low, 0)
  data.overwrites.push({ channelId: 'channel-chat', roleId: '@everyone', allow: ['ManageThreads'], deny: [] })
  assert.ok(report(data, [thread]).findings.some(row => row.code === 'PUBLIC_THREAD_MANAGEMENT'))
})

test('the audit rejects invalid configuration and dangling references before producing a report', () => {
  const data = fixture()
  assert.throws(() => inspectSecurity({ ...config, roles: [] }, data), /Invalid layout/)
  assert.throws(() => report(data, [{ id: 'one', channelId: 'missing', visibility: 'public', memberIds: [] }]),
    /Invalid thread parent/)
  data.members.push({ id: 'extra', roleIds: ['unknown'] })
  assert.throws(() => report(data), /Unknown sample member role/)
})
