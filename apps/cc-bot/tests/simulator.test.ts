import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadConfig } from '../src/config.ts'
import { changes } from '../src/designer/diff.ts'
import { accessFor, matrix, schema, simulate, serialize } from '@reaperdxni/discord-core'

test('offline setup converges and a second simulation preserves the original state', async () => {
  const config = loadConfig()
  const first = await simulate(config)
  const total = config.categories.reduce((n, c) => n + 1 + c.channels.length, config.roles.length)
  assert.equal(first.created, total)
  assert.equal(first.remaining, 0)
  assert.ok(!('confirmation' in first))
  const again = await simulate(config, first.state)
  assert.deepEqual(again.state, first.state)
  assert.equal(again.created, 0)
  assert.notEqual(again.state.channels, first.state.channels)
})

function fixture() {
  return schema.parse({
    roles: ['CC Team', 'CC Developer', 'CC Moderator', 'CC Tester', 'CC Player'],
    categories: [
      { name: 'Start Here', access: 'announcements', roles: ['CC Moderator'], text: ['welcome', 'rules'] },
      { name: 'News', access: 'announcements', roles: ['CC Team', 'CC Developer'], text: ['news'] },
      { name: 'Community', access: 'standard', text: ['lobby'] },
      { name: 'Playtesting', access: 'private', roles: ['CC Team', 'CC Developer', 'CC Moderator', 'CC Tester'], text: ['plans'] },
      { name: 'Team', access: 'private', roles: ['CC Developer'], text: ['shed-notes'], voice: ['Treehouse'] },
    ],
  })
}

test('partial state keeps unrelated objects, allocates fresh IDs and blocks permission drift', async () => {
  const config = fixture()
  const { state } = await simulate(config)
  state.channels = state.channels.filter(c => c.name !== 'lobby')
  state.channels.push({ id: 'local-' + (state.roles.length + state.channels.length + 2), name: 'unmanaged', type: 0 })
  const before = structuredClone(state)
  const next = await simulate(config, state)
  assert.deepEqual(state, before)
  assert.equal(next.created, 1)
  assert.ok(next.state.channels.some(c => c.name === 'unmanaged'))
  const objects = [...next.state.roles, ...next.state.channels]
  assert.equal(new Set(objects.map(c => c.id)).size, objects.length)
  state.channels.find(c => c.name === 'shed-notes')!.permission_overwrites = []
  await assert.rejects(simulate(config, state), /Unexpected channel permissions/)
  assert.ok(!state.channels.some(c => c.name === 'lobby'))
})

test('role matrix and combined roles reflect the simulated overwrites', async () => {
  const config = fixture()
  const { state } = await simulate(config)
  const row = (name: string) => matrix(state).find(r => r.name === name)!.access
  const id = (name: string) => state.roles.find(r => r.name === name)!.id
  const channel = (name: string) => state.channels.find(c => c.name === name)!
  assert.deepEqual(row('News'), ['Read', 'Post', 'Post', 'Read', 'Read', 'Read'])
  assert.deepEqual(row('Playtesting'), ['Hidden', 'Post', 'Post', 'Post', 'Post', 'Hidden'])
  assert.equal(accessFor(state, channel('shed-notes'), [id('CC Tester')]), 'Hidden')
  assert.equal(accessFor(state, channel('Treehouse'), [id('CC Developer')]), 'Visible')
  assert.equal(accessFor(state, channel('Treehouse'), []), 'Hidden')
  assert.equal(accessFor(state, channel('rules'), [id('CC Player'), id('CC Moderator')]), 'Post')
  assert.equal(accessFor(state, channel('lobby'), []), 'Post')
})

test('designer export round-trips and diff reports ordering, name, policy and type changes', () => {
  const base = fixture()
  const draft = schema.parse(JSON.parse(serialize(base)))
  assert.deepEqual(draft, base)
  assert.deepEqual(changes(base, draft), [])
  draft.roles.reverse()
  const welcome = draft.categories[0].channels[0]
  welcome.name = 'new-welcome'
  draft.categories[1].access = 'private'
  const lobby = draft.categories[2].channels.shift()!
  lobby.type = 'voice'
  draft.categories[1].channels.push(lobby)
  draft.server.description = 'Updated'
  const lines = changes(base, draft)
  assert.ok(lines.some(line => line.startsWith('↕ Roles')))
  assert.ok(lines.some(line => line.includes('welcome → text · new-welcome')))
  assert.ok(lines.some(line => line.includes('text · lobby → voice · lobby')))
  assert.ok(lines.some(line => line.startsWith('↪ ' + lobby.id)))
  assert.ok(lines.some(line => line.includes('→ private')))
  assert.ok(lines.some(line => line.includes('Updated')))
  assert.ok(!lines.some(line => /^[+-]/.test(line)))
  assert.deepEqual(schema.parse(JSON.parse(serialize(draft))), draft)
})
