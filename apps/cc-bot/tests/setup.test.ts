import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ChannelType, PermissionFlagsBits as P, Routes } from 'discord-api-types/v10'
import { compare, schema, type Snapshot } from '@reaperdxni/discord-core'
import { sync } from '@reaperdxni/discord-core/live'
import { loadConfig } from '../src/config.ts'
import { formatSetupResult } from '../src/setup.ts'

// The actual repository draft may use features that intentionally block live setup.
function setupConfig() {
  return schema.parse({
    roles: ['CC Team', 'CC Developer', 'CC Tester'],
    categories: [
      { name: 'Team', access: 'private', roles: ['CC Team'], text: ['tool-inventory'] },
      { name: 'News', access: 'announcements', roles: ['CC Developer'], text: ['patch-notes'] },
      { name: 'Community', access: 'standard', text: ['lobby'], voice: ['Lounge'] },
    ],
  })
}

function fixture() {
  const config = setupConfig()
  const guild = '100000000000000001'
  const state: Snapshot = { guild, bot: '100000000000000002', roles: [], channels: [] }
  let writes = 0
  const api = {
    async read() { return state },
    async create(route: string, body: object) {
      assert.ok(!('resourceId' in body || 'settings' in body || 'id' in body))
      const id = String(100 + ++writes)
      if (route === Routes.guildRoles(guild)) {
        const { name, permissions } = body as { name: string, permissions: string }
        assert.equal(permissions, '0')
        state.roles.push({ id, name, managed: false })
      } else {
        assert.equal(route, Routes.guildChannels(guild))
        state.channels.push({ ...body, id } as Snapshot['channels'][number])
      }
      return id
    },
  }
  async function inspect() {
    const result = await sync(api, config, guild)
    assert.equal(result.status, 'inspected')
    return result
  }
  async function confirmation() {
    const { confirmation } = await inspect()
    assert.ok(confirmation)
    return confirmation
  }
  return {
    state, writes: () => writes, inspect, confirmation,
    apply: async (code?: string) => sync(api, config, guild, code ?? await confirmation()),
  }
}

test('offline preview has no live confirmation', () => {
  const preview = compare(loadConfig())
  assert.match(preview.preview, /Offline preview/)
  assert.ok(!('confirmation' in preview))
})

test('unknown roles, typos and duplicates fail validation', () => {
  const c = setupConfig()
  assert.throws(() => schema.parse({ ...c, roles: [] }))
  assert.throws(() => schema.parse({ ...c, roles: [...c.roles, { ...c.roles[0], id: 'another-id' }] }))
  assert.throws(() => schema.parse({ ...c, categories: [{ ...c.categories[0], acces: 'standard' }] }))
})

test('inspection, invalid confirmation and changed server never write', async () => {
  const f = fixture()
  const result = await f.inspect()
  const code = result.confirmation
  assert.ok(code)
  assert.ok(formatSetupResult(result).endsWith('npm run apply -- ' + code))
  assert.match(code, /^[a-f0-9]{16}$/)
  await assert.rejects(f.apply('invalid'), /confirmation code/)
  f.state.roles.push({ name: 'CC Team', id: '1', managed: false })
  await assert.rejects(f.apply(code), /confirmation code/)
  assert.equal(f.writes(), 0)
})

test('create once, preserve unrelated channels, refuse replay', async () => {
  const f = fixture()
  const old = { id: '42', type: ChannelType.GuildText, name: 'existing' }
  f.state.channels.push(old)
  const code = await f.confirmation()
  assert.equal((await f.apply(code)).status, 'applied')
  const count = f.writes()
  assert.ok(count > 0)
  assert.deepEqual(f.state.channels[0], old)
  const second = await f.inspect()
  assert.match(second.preview, /Items to create: 0/)
  assert.equal(second.confirmation, undefined)
  assert.equal(formatSetupResult(second), second.preview)
  await assert.rejects(f.apply(code))
  assert.equal(f.writes(), count)
})

test('private channels carry their own restrictions from creation', async () => {
  const f = fixture()
  await f.apply()
  const { roles, guild, bot, channels } = f.state
  const team = channels.find(c => c.name === 'Team')!
  const logs = channels.find(c => c.name === 'tool-inventory')!
  assert.equal(logs.parent_id, team.id)
  assert.deepEqual(logs.permission_overwrites, team.permission_overwrites)
  const rules = logs.permission_overwrites!
  assert.equal(rules.find(r => r.id === guild)?.deny, String(P.ViewChannel))
  assert.equal(rules.find(r => r.id === bot)?.allow, String(P.ViewChannel))
  assert.equal(rules.find(r => r.id === roles.find(r => r.name === 'CC Team')?.id)?.allow, String(P.ViewChannel))
  assert.ok(!rules.some(r => r.id === roles.find(r => r.name === 'CC Tester')?.id))
  const news = channels.find(c => c.name === 'patch-notes')!
  const deny = news.permission_overwrites!.find(r => r.id === guild)!.deny
  assert.ok(BigInt(deny) & P.SendMessages)
  assert.ok(BigInt(deny) & P.CreatePublicThreads)
})

test('permission mismatch blocks even earlier missing channels', async () => {
  const f = fixture()
  await f.apply()
  f.state.channels = f.state.channels.filter(c => c.name !== 'lobby')
  f.state.channels.find(c => c.name === 'tool-inventory')!.permission_overwrites = []
  const before = f.writes()
  await assert.rejects(f.apply('stale-code'), /channel permissions/)
  assert.equal(f.writes(), before)
})

test('managed roles and ambiguous names block setup', async () => {
  const f = fixture()
  f.state.roles.push({ id: '1', name: 'CC Team', managed: true })
  await assert.rejects(f.inspect(), /integration/)
  f.state.roles.push({ id: '2', name: 'CC Team', managed: false })
  await assert.rejects(f.inspect(), /Name conflict/)
  assert.equal(f.writes(), 0)
})
