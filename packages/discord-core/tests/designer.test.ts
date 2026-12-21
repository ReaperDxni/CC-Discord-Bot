import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ChannelType } from 'discord-api-types/v10'
import {
  accessFor, compare, matrix, parseConfig, schema, serialize, simulate, type Config,
} from '@reaperdxni/discord-core'
import { sync, type DiscordApi } from '@reaperdxni/discord-core/live'

// Generated with the Mango Discord Server Designer 0.2.0 formatter.
const document = readFileSync(new URL('./fixtures/designer-v1.json', import.meta.url), 'utf8')

test('a native designer export retains order, IDs, metadata and explicit defaults byte for byte', () => {
  const config = parseConfig(document)
  assert.equal(serialize(config), document)
  assert.deepEqual(config, JSON.parse(document))
  const preview = compare(config).preview
  for (const value of ['Workshop', 'Hosts', '[forum]', '[stage]', '[announcement]', 'userLimit', 'slowmode', 'nsfw', 'Hello!']) {
    assert.ok(preview.includes(value))
  }
  assert.match(preview, /Live setup blocked/)
})

test('simulation keeps all five types, settings and role references separate from Discord IDs', async () => {
  const config = parseConfig(document)
  const { state, created, remaining } = await simulate(config)
  assert.equal(created, 10)
  assert.equal(remaining, 0)
  const children = state.channels.filter(c => c.parent_id)
  assert.deepEqual(children.map(c => c.type), [
    ChannelType.GuildForum, ChannelType.GuildStageVoice, ChannelType.GuildText,
    ChannelType.GuildAnnouncement, ChannelType.GuildVoice,
  ])
  assert.deepEqual(children.map(c => c.resourceId), ['talk', 'show', 'chat', 'updates', 'meeting'])
  assert.deepEqual(children[0].settings, { topic: 'Topics and guidelines', slowmode: 30, nsfw: false })
  assert.equal(children[1].settings?.userLimit, 500)
  assert.equal(accessFor(state, children[1], []), 'Visible')
  assert.equal(children[2].settings?.nsfw, true)
  assert.equal(children[4].settings?.userLimit, 5)
  assert.deepEqual(matrix(state).map(row => row.access), [
    ['Post', 'Post', 'Post'], ['Read', 'Post', 'Read'], ['Hidden', 'Post', 'Hidden'],
  ])
  assert.equal(state.roles[0].resourceId, 'r-a')
  assert.ok(children[4].permission_overwrites!.some(rule => rule.id === state.roles[0].id))
  assert.ok(!children[4].permission_overwrites!.some(rule => rule.id === 'r-a'))
})

test('renaming and moving keep keys and never create duplicates in an existing simulation', async () => {
  const original = parseConfig(document)
  const { state } = await simulate(original)
  const draft = structuredClone(original)
  draft.roles[0].name = 'Organizers'
  draft.categories[2].name = 'Team'
  const room = draft.categories[2].channels.pop()!
  room.name = 'Discussion room'
  draft.categories[0].channels.push(room)
  const saved = parseConfig(serialize(draft))
  assert.equal(saved.categories[0].channels.at(-1)?.id, 'meeting')
  assert.equal(saved.roles[0].id, saved.categories[2].roles[0])
  assert.equal(saved.categories[2].id, 'staff')
  await assert.rejects(simulate(saved, state), /rename/)
  const moved = parseConfig(document)
  moved.categories[0].channels.push(moved.categories[2].channels.pop()!)
  await assert.rejects(simulate(moved, state), /moved/)
  const settings = parseConfig(document)
  settings.categories[0].channels[0].slowmode = 15
  await assert.rejects(simulate(settings, state), /settings/)
})

test('legacy migration resolves exact references and generates deterministic distinct keys', () => {
  const legacy = JSON.stringify({
    roles: ['A B', 'A-B'],
    categories: ['First', 'Second'].map(name => ({
      name, access: 'private', roles: ['A-B'], text: ['general'], voice: ['Lounge'],
    })),
  })
  const migrated = parseConfig(legacy, 'Test server')
  assert.equal(migrated.server.name, 'Test server')
  assert.deepEqual(parseConfig(legacy, 'Test server'), migrated)
  assert.deepEqual(parseConfig(serialize(migrated)), migrated)
  assert.notEqual(migrated.roles[0].id, migrated.roles[1].id)
  assert.deepEqual(migrated.categories[0].roles, [migrated.roles[1].id])
  assert.notEqual(migrated.categories[0].channels[0].id, migrated.categories[1].channels[0].id)
  assert.throws(() => parseConfig(legacy.replace('general', 'Invalid Channel')))
})

test('unknown versions, duplicate keys, invalid references, unsupported fields and ranges are rejected', () => {
  assert.throws(() => parseConfig(document.replace('"version": 1', '"version": 2')), /version/)
  assert.throws(() => parseConfig(document.replace('"name": "Hosts"', '"name": "X", "na\\u006de": "Hosts"')), /Duplicate JSON/)
  assert.throws(() => parseConfig(' '.repeat(1500001)), /1.5 MB/)
  const invalid: ((config: Config) => void)[] = [
    c => { c.server.name = 'X' },
    c => { c.roles[0].name = '@everyone' },
    c => { c.categories[0].channels[0].id = c.roles[0].id },
    c => { c.categories[0].id = '../id' },
    c => { c.categories[0].roles = ['missing'] },
    c => { c.categories[1].roles.push('r-a') },
    c => { c.categories[0].channels[1].topic = 'Stage topic' },
    c => { c.categories[0].channels[1].userLimit = 10001 },
    c => { c.categories[2].channels[0].userLimit = 100 },
    c => { c.categories[0].channels[2].userLimit = 0 },
    c => { c.categories[1].channels[0].topic = 'x'.repeat(1025) },
    c => { c.categories[0].channels[0].slowmode = 21601 },
    c => { Object.assign(c.categories[0], { extra: 'unsupported' }) },
    c => { Object.assign(c.categories[0].channels[0], { type: 'unknown' }) },
  ]
  for (const change of invalid) {
    const input = JSON.parse(document)
    change(input)
    assert.throws(() => parseConfig(JSON.stringify(input)), change.toString())
  }
})

test('valid offline-only drafts never reach the live adapter', async () => {
  const api: DiscordApi = {
    async read() { assert.fail('Unexpected Discord read') },
    async create() { assert.fail('Unexpected Discord write') },
  }
  const empty = { version: 1, server: { name: 'Test', description: '' }, categories: [], roles: [] }
  const custom = schema.parse({ roles: [], categories: [{ name: 'Hello', access: 'standard', text: ['chat'] }] })
  custom.categories[0].channels[0].topic = 'Custom topic'
  const duplicates = structuredClone(custom)
  duplicates.categories[0].channels = ['first', 'second'].map(id => ({ id, type: 'text', name: 'chat' }))
  for (const config of [schema.parse(empty), parseConfig(document), custom, duplicates]) {
    assert.equal((await simulate(config)).remaining, 0)
    await assert.rejects(sync(api, config, 'guild'), /Offline-only|live setup limits/)
  }
})
