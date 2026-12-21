import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readReadinessSource, type Reader } from '../src/observe.ts'
import { parseObservation } from '../src/observation.ts'
import { SetupError } from '../src/errors.ts'

const guildId = '123456789012345670'
const botId = '123456789012345671'
const roleId = '123456789012345672'
const otherId = '123456789012345673'
const routes = [
  '/users/@me', `/guilds/${guildId}?with_counts=true`,
  `/guilds/${guildId}/members/${botId}`, `/guilds/${guildId}/channels`,
]

function fixture() {
  const calls: string[] = []
  const account = { id: botId, bot: true, username: 'Test Bot', email: 'private' }
  const guild = { id: guildId, name: 'Test server', owner_id: otherId, roles: [
    { id: guildId, name: '@everyone', position: 0, managed: false, permissions: '0' },
    { id: roleId, name: 'Bot', position: 2, managed: true, permissions: '9007199254740993' },
  ] }
  const member = { user: { ...account }, roles: [roleId], nick: 'private' }
  const channel = {
    guild_id: guildId, id: '123456789012345674', name: 'chat', type: 0, position: 0,
    last_message_id: 'private', permission_overwrites: [botId, otherId].map(id => ({
      id, type: 1, allow: '1024', deny: '0',
    })),
  }
  const reader: Reader = { async get(route, options) {
    calls.push(route + (options?.query ? '?' + options.query : ''))
    return [account, guild, member, [channel]][calls.length - 1]
  } }
  return { calls, account, guild, member, channel, reader }
}

test('readiness uses only four targeted GETs and keeps bot metadata separate from observation V1', async () => {
  const { calls, reader } = fixture()
  const source = await readReadinessSource(reader, guildId)
  assert.deepEqual(calls, routes)
  assert.deepEqual(source, {
    observation: parseObservation(JSON.stringify(source.observation)),
    bot: { id: botId, username: 'Test Bot', roleIds: [roleId] },
    roles: [
      { id: guildId, position: 0, managed: false, permissions: '0' },
      { id: roleId, position: 2, managed: true, permissions: '9007199254740993' },
    ],
  })
  assert.equal(source.observation.guildId, guildId)
  assert.deepEqual(source.observation.state.channels[0].permission_overwrites?.map(rule => rule.id),
    ['offline-bot', 'member-1'])
  assert.ok(!JSON.stringify(source.observation).includes(botId))
  for (const value of ['private', otherId]) assert.ok(!JSON.stringify(source).includes(value))
})

test('readiness stops at the first incorrect identity or inconsistent membership', async () => {
  const invalid = fixture()
  await assert.rejects(readReadinessSource(invalid.reader, '../private'), SetupError)
  assert.deepEqual(invalid.calls, [])
  const cases: [number, (f: ReturnType<typeof fixture>) => void][] = [
    [1, f => { f.account.bot = false }],
    [1, f => { f.account.username = ' ' }],
    [2, f => { f.guild.id = otherId }],
    [2, f => { f.guild.roles.shift() }],
    [2, f => { f.guild.roles.push(f.guild.roles[1]) }],
    [2, f => { f.guild.roles[1].position = -1 }],
    [3, f => { f.member.user.id = otherId }],
    [3, f => { f.member.user.bot = false }],
    [3, f => { Object.assign(f.member, { guild_id: otherId }) }],
    [3, f => { f.member.roles.push(otherId) }],
    [3, f => { f.member.roles.push(roleId) }],
    [3, f => { f.member.roles.push(guildId) }],
    [4, f => { f.channel.guild_id = otherId }],
  ]
  for (const [count, mutate] of cases) {
    const f = fixture()
    mutate(f)
    await assert.rejects(readReadinessSource(f.reader, guildId), SetupError)
    assert.deepEqual(f.calls, routes.slice(0, count))
  }
})

test('reject malformed permission data on roles and channel overrides', async () => {
  for (const value of [undefined, 1, '', '01', '-1', '1.2', '1e3', '18446744073709551616']) {
    const role = fixture()
    Object.assign(role.guild.roles[0], { permissions: value })
    await assert.rejects(readReadinessSource(role.reader, guildId), /permissions/)
    const channel = fixture()
    Object.assign(channel.channel.permission_overwrites[0], { deny: value })
    await assert.rejects(readReadinessSource(channel.reader, guildId), SetupError)
  }
})

test('Discord failures expose only safe messages and stop further reads', async () => {
  for (const [index, status] of [401, 403, 404, 429, undefined].entries()) {
    const { reader, calls } = fixture()
    const get = reader.get
    const failAt = index % routes.length
    reader.get = async (route, options) => {
      const result = await get(route, options)
      if (calls.length === failAt + 1) throw Object.assign(new Error('private credential'), { status, result })
      return result
    }
    await assert.rejects(readReadinessSource(reader, guildId), error => {
      assert.ok(error instanceof SetupError)
      assert.match(error.message, status === 429 ? /rate limit/ : status ? /access failed/ : /connectivity/)
      assert.doesNotMatch(error.message, /private|credential token|Test Bot|123456789/)
      assert.equal(error.cause, undefined)
      assert.equal(JSON.stringify(error), '{}')
      return true
    })
    assert.deepEqual(calls, routes.slice(0, failAt + 1))
  }
})
