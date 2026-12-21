import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseSnapshot, planChanges, rehearse, schema, serializeSnapshot, simulate, type Snapshot,
} from '@reaperdxni/discord-core'

function design() {
  return schema.parse({
    roles: ['Host', 'Guest'],
    categories: [
      { name: 'Open', access: 'standard', text: ['chat', 'notes'], voice: ['Cafe'] },
      { name: 'Staff', access: 'private', roles: ['Host'], text: ['planning'] },
    ],
  })
}

test('snapshot round-trip preserves state and rejects ambiguous, invalid and non-simulated input', async () => {
  const { state } = await simulate(design())
  const source = serializeSnapshot(state)
  assert.deepEqual(parseSnapshot(source), state)
  assert.equal(serializeSnapshot(parseSnapshot(source)), source)
  assert.throws(() => parseSnapshot(source.replace('"version": 1', '"version": 2')), /version 1/)
  assert.throws(() => parseSnapshot('{"kind":0,"k\\u0069nd":0}'), /Duplicate JSON/)
  assert.throws(() => parseSnapshot('{"kind":'), /Invalid JSON/)
  const invalid = (mutate: (s: Snapshot) => void) => {
    const copy = structuredClone(state)
    mutate(copy)
    assert.throws(() => parseSnapshot(JSON.stringify({ version: 1, kind: 'offline-snapshot', state: copy })), /Invalid offline/)
  }
  invalid(s => { s.guild = '123456789012345678' })
  invalid(s => { Object.assign(s.roles[0], { token: 'unexpected' }) })
  invalid(s => { s.channels[0].id = s.roles[0].id })
  invalid(s => { s.channels[0].resourceId = s.roles[0].resourceId })
  invalid(s => { s.channels[1].parent_id = s.channels[2].id })
  invalid(s => { s.channels[1].type = 999 })
  invalid(s => { s.channels[1].settings = { userLimit: 10 } })
  invalid(s => { s.channels.at(-1)!.permission_overwrites![0].id = 'missing' })
  invalid(s => { s.channels.at(-1)!.permission_overwrites![0].deny = '-1' })
})

test('empty and partial scenarios plan dependencies, allocate fresh IDs and converge', async () => {
  const config = design()
  const empty = { guild: 'offline-guild', bot: 'offline-bot', roles: [], channels: [] }
  const { state, plan, remaining } = await rehearse(config, empty)
  assert.equal(plan.changes.length, 8)
  assert.ok(plan.changes.every(c => c.action === 'create'))
  assert.deepEqual(plan.changes.at(-1)!.dependsOn, ['category-staff', 'role-host'])
  assert.equal(remaining, 0)
  assert.equal(empty.roles.length, 0)
  assert.deepEqual(await planChanges(config, state), { blocked: false, changes: [], unmanaged: [] })
  state.channels.at(-1)!.permission_overwrites!.reverse()
  config.roles.unshift({ id: 'new', name: 'New' })
  config.categories.unshift({ id: 'new-parent', name: 'Info', access: 'standard', roles: [], channels: [] })
  const result = await rehearse(config, state)
  assert.deepEqual(result.plan.changes.map(c => c.resourceId), ['new', 'new-parent'])
  assert.deepEqual(result.state.roles.slice(1), state.roles)
  assert.equal(result.state.channels[0].resourceId, 'new-parent')
  assert.deepEqual(result.state.channels.find(c => c.name === 'planning'), state.channels.at(-1))
})

test('renames, moves, settings, access and order are reviewed together without mutating either input', async () => {
  const config = design()
  const { state } = await simulate(config)
  state.roles.splice(1, 0, { id: 'extra', managed: true, name: 'Integration' })
  const before = structuredClone(state)
  config.roles[0].name = 'Lead'
  config.roles.reverse()
  const [open, staff] = config.categories
  open.name = 'Community'
  const chat = open.channels.shift()!
  chat.name = 'internal'
  chat.topic = 'Private discussion'
  staff.channels.unshift(chat)
  open.channels.reverse()
  const desired = structuredClone(config)
  const result = await rehearse(config, state)
  assert.deepEqual(state, before)
  assert.deepEqual(config, desired)
  assert.deepEqual(result.plan.changes.map(c => c.action).sort(),
    ['move', 'permissions', 'rename', 'rename', 'rename', 'reorder', 'reorder', 'settings'])
  assert.equal(result.plan.changes.find(c => c.action === 'permissions')!.risk, 'review')
  assert.equal(result.plan.changes.find(c => c.action === 'settings')!.resourceId, chat.id)
  assert.deepEqual(result.state.roles.map(r => r.name), ['Guest', 'Integration', 'Lead'])
  assert.deepEqual(result.state.roles[1], before.roles[1])
  const moved = result.state.channels.find(c => c.name === 'internal')!
  assert.equal(moved.id, before.channels[1].id)
  assert.equal(moved.parent_id, before.channels.find(c => c.name === 'Staff')!.id)
  assert.equal(moved.settings!.topic, chat.topic)
  assert.equal(result.remaining, 0)
})

test('unbound and retired IDs are preserved and never adopted by name', async () => {
  const config = design()
  const { state } = await simulate(config)
  config.categories[0].channels.shift()
  delete state.channels[1].resourceId
  config.roles.pop()
  const result = await rehearse(config, state)
  assert.deepEqual(result.plan.unmanaged.map(i => i.name), ['Guest', 'chat'])
  assert.deepEqual(result.state, state)
  assert.deepEqual(result.plan.changes, [])
})

test('integration roles, incompatible types and unmanaged collisions block the entire rehearsal', async () => {
  const config = design()
  const { state } = await simulate(config)
  state.roles[0].managed = true
  delete state.channels[1].resourceId
  state.channels[1].name = 'CHAT'
  state.channels[2].type = 2
  state.channels[3].name = 'Meeting'
  const plan = await planChanges(config, state)
  assert.equal(plan.blocked, true)
  assert.deepEqual(plan.changes.map(c => c.risk), ['blocked', 'blocked', 'blocked', 'low'])
  assert.equal(plan.unmanaged.length, 1)
  await assert.rejects(rehearse(config, state), /blocked/)
  assert.equal(state.channels[3].name, 'Meeting')
})

test('unmanaged channels count toward the category limit and cannot be displaced', async () => {
  const config = design()
  const { state } = await simulate(config)
  const parent_id = state.channels[0].id
  for (let i = 0; i < 47; i++) state.channels.push({ type: 0, parent_id, name: 'Other', id: 'other-' + i })
  config.categories[0].channels.push({ id: 'extra', name: 'Extra', type: 'text' })
  const plan = await planChanges(config, state)
  assert.equal(plan.blocked, true)
  assert.equal(plan.changes.find(c => c.kind === 'capacity')?.after, 51)
  await assert.rejects(rehearse(config, state), /blocked/)
  state.channels.push({ type: 0, parent_id, name: 'Overflow', id: 'overflow' })
  assert.throws(() => serializeSnapshot(state), /Too many channels/)
})

test('in-memory callers cannot bypass validation with duplicate design IDs', async () => {
  const config = design()
  const { state } = await simulate(config)
  config.roles[0].id = config.roles[1].id
  await assert.rejects(planChanges(config, state), /Invalid desired configuration/)
})

test('unlinked integration role collisions explain why linking is unavailable', async () => {
  const config = design()
  const { state } = await simulate(config)
  state.roles[0].managed = true
  delete state.roles[0].resourceId
  const plan = await planChanges(config, state)
  assert.equal(plan.blocked, true)
  assert.match(plan.changes[0].reason, /integration.*cannot be linked/)
})
