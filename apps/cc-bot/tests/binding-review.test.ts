import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Config } from '@reaperdxni/discord-core'
import { inventory, type Bindings, type Observation } from '@reaperdxni/discord-core/observation'
import { availableTargets, changeBinding, staleLinks } from '../src/designer/binding-review.ts'

const config: Config = {
  version: 1, server: { name: 'Orchard Club', description: '' },
  roles: [{ id: 'helper', name: 'Helper' }],
  categories: [{
    id: 'community', name: 'Community', roles: [], access: 'standard',
    channels: [{ id: 'news', name: 'club-news', type: 'text' }, { id: 'chat', name: 'chat', type: 'text' }],
  }],
}
const id = (n: number) => '12345678901234567' + n
const observation: Observation = {
  version: 1, kind: 'discord-observation', guildId: id(0), name: 'Orchard Club',
  capturedAt: '2026-03-20T08:30:00Z', approximateMembers: null,
  state: {
    guild: 'offline-guild', bot: 'offline-bot',
    roles: [{ id: id(1), name: 'Helper', managed: true }, { id: id(2), name: 'Guide', managed: false }],
    channels: [
      { id: id(3), name: 'Community', type: 4, permission_overwrites: [] },
      { id: id(4), name: 'Archive', type: 4, permission_overwrites: [] },
      { id: id(5), name: 'updates', type: 0, parent_id: id(3), permission_overwrites: [] },
      { id: id(6), name: 'chat', type: 0, parent_id: id(3), permission_overwrites: [] },
      { id: id(7), name: 'chat', type: 0, parent_id: id(4), permission_overwrites: [] },
      { id: id(8), name: 'chat', type: 2, parent_id: id(3), permission_overwrites: [] },
    ],
  },
}
const selected: Bindings = {
  version: 1, kind: 'discord-bindings', guildId: observation.guildId,
  links: [{ resourceId: 'community', discordId: id(3) }, { resourceId: 'news', discordId: id(5) }],
}

test('only available compatible IDs are offered, including distinct same-name candidates', () => {
  const items = inventory(config, observation)
  const ids = (index: number, query = '') =>
    availableTargets(items, selected, items.draft[index], query).map(item => item.id)
  assert.deepEqual(ids(0), [id(2)])
  assert.deepEqual(ids(1), [id(4)])
  assert.deepEqual(ids(3), [id(6), id(7)])
  assert.deepEqual(ids(3, ' ARCHIVE '), [id(7)])
  assert.deepEqual(ids(3, id(6)), [id(6)])
  assert.deepEqual(ids(3, 'updates'), [])
})

test('explicit selection and unlink preserve unrelated links and reject unsafe edits', () => {
  const before = structuredClone(selected)
  const next = changeBinding(config, observation, selected, 'chat', id(7))
  assert.deepEqual(next.links.at(-1), { resourceId: 'chat', discordId: id(7) })
  assert.deepEqual(changeBinding(config, observation, next, 'chat', null), before)
  assert.deepEqual(selected, before)
  for (const target of [id(5), id(8), 'chat']) {
    assert.throws(() => changeBinding(config, observation, selected, 'chat', target))
  }
  assert.throws(() => changeBinding(config, observation, selected, 'helper', id(1)))
  assert.throws(() => changeBinding(config, observation, { ...selected, guildId: id(9) }, 'chat', id(7)))
})

test('only removed and retyped draft resources need new matches', () => {
  const draft = structuredClone(config)
  const [category] = draft.categories
  category.name = 'Orchard'
  category.channels[0].name = 'bulletin'
  assert.deepEqual(staleLinks(draft, observation, selected), [])
  category.channels[0].type = 'voice'
  assert.deepEqual(staleLinks(draft, observation, selected), selected.links.slice(1))
  category.channels.shift()
  assert.deepEqual(staleLinks(draft, observation, selected), selected.links.slice(1))
})
