import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compare, schema, simulate } from '@reaperdxni/discord-core'

function design() {
  return schema.parse({
    roles: ['Host'],
    categories: [{ name: 'Events', access: 'standard', text: ['agenda'] }],
  })
}

test('resource IDs cannot migrate between role, category and channel namespaces', async () => {
  const config = design()
  const { state } = await simulate(config)
  const renamed = structuredClone(config)
  const [role] = renamed.roles.splice(0)
  renamed.categories[0].channels[0].id = role.id
  await assert.rejects(simulate(renamed, state), /identity conflict/)
  renamed.categories[0].channels = []
  renamed.categories[0].id = config.categories[0].channels[0].id
  assert.throws(() => compare(renamed, state), /identity conflict/)
  state.roles[0].resourceId = state.channels[0].resourceId
  assert.throws(() => compare(config, state), /Duplicate snapshot resource ID/)
})

test('one unbound match cannot satisfy two channels with different stable IDs', async () => {
  const config = design()
  const { state } = await simulate(config)
  const channels = config.categories[0].channels
  channels.push({ ...channels[0], id: 'another-agenda' })
  const { state: distinct } = await simulate(config)
  assert.equal(compare(config, distinct).count, 0)
  delete state.channels[1].resourceId
  assert.throws(() => compare(config, state), /Name conflict/)
})
