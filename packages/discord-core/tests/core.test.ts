import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compare, matrix, schema, simulate, type Snapshot } from '@reaperdxni/discord-core'
import { sync, type DiscordApi } from '@reaperdxni/discord-core/live'

const workshop = schema.parse({
  roles: ['Host', 'Visitor'],
  categories: [
    { name: 'Bulletin', access: 'announcements', roles: ['Host'], text: ['events'] },
    { name: 'Open', access: 'standard', text: ['questions'], voice: ['Cafe'] },
    { name: 'Backstage', access: 'private', roles: ['Host'], text: ['planning'] },
  ],
})

test('the public core simulates an independent server from a legacy designer export', async () => {
  const { state, created } = await simulate(workshop)
  assert.equal(created, 9)
  assert.equal(compare(workshop, state).count, 0)
  assert.deepEqual(matrix(state), [
    { name: 'Bulletin', access: ['Read', 'Post', 'Read'] },
    { name: 'Open', access: ['Post', 'Post', 'Post'] },
    { name: 'Backstage', access: ['Hidden', 'Post', 'Hidden'] },
  ])
})

test('the live adapter rejects a mismatched guild before any creations', async () => {
  const snapshot: Snapshot = { guild: 'first', bot: 'bot', roles: [], channels: [] }
  const api: DiscordApi = {
    async read() { return snapshot },
    async create() { assert.fail('Unexpected write') },
  }
  const review = await sync(api, workshop, 'first')
  assert.equal(review.status, 'inspected')
  assert.ok(review.confirmation)
  await assert.rejects(sync(api, workshop, 'second', review.confirmation), /Unexpected server ID/)
  const changed = structuredClone(workshop)
  changed.roles.push({ id: 'guest', name: 'Guest' })
  await assert.rejects(sync(api, changed, 'first', review.confirmation), /outdated confirmation/)
})
