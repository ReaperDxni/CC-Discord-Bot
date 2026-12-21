import { test } from 'node:test'
import assert from 'node:assert/strict'
import { schema, SetupError } from '@reaperdxni/discord-core'
import { parseCommunity, planVerification, serializeCommunity, type Community } from '../src/index.ts'

const pending = { bot: false, accepted: false, roleIds: ['guest'] }
const accepted = { ...pending, accepted: true }
function fixture() {
  const config = schema.parse({
    version: 1, server: { name: 'Lab', description: '' },
    roles: [{ id: 'guest', name: 'Guest' }, { id: 'member', name: 'Member' }],
    categories: [
      { id: 'entry', name: 'Start', access: 'announcements', roles: [],
        channels: [{ id: 'rules', name: 'rules', type: 'text' }] },
      { id: 'team', name: 'Team', access: 'private', roles: [], channels: [] },
    ],
  })
  const settings: Community = {
    version: 1, welcome: { channelId: 'rules', template: 'Hello!' },
    verification: { rulesChannelId: 'rules', roleId: 'member' },
  }
  return { config, settings }
}

test('verification is optional and its export contains no member state', () => {
  const { config, settings } = fixture()
  assert.deepEqual(parseCommunity(serializeCommunity(settings)), settings)
  const { verification, ...legacy } = settings
  assert.deepEqual(parseCommunity(serializeCommunity(legacy)), legacy)
  assert.equal(planVerification(config, legacy, accepted).status, 'disabled')
  for (const invalid of [null, {}, { ...verification, roleId: 'bad id' }, { ...verification, accepted: true }]) {
    assert.throws(() => parseCommunity(JSON.stringify({ ...settings, verification: invalid })), SetupError)
  }
})

test('only an explicit confirmation adds the configured role once and preserves existing roles', () => {
  const { config, settings } = fixture()
  const wait = planVerification(config, settings, pending)
  assert.equal(wait.status, 'pending')
  assert.deepEqual(wait.roleIds, ['guest'])
  const first = planVerification(config, settings, accepted)
  assert.equal(first.status, 'assigned')
  assert.deepEqual(first.roleIds, ['guest', 'member'])
  const repeat = planVerification(config, settings, { ...accepted, roleIds: first.roleIds })
  assert.equal(repeat.status, 'already-assigned')
  assert.deepEqual(repeat.roleIds, first.roleIds)
  assert.deepEqual(accepted.roleIds, ['guest'])
  const bot = planVerification(config, settings, { ...accepted, bot: true })
  assert.equal(bot.status, 'skipped')
  assert.deepEqual(bot.roleIds, ['guest'])
})

test('names can change but a replacement with the same label is never adopted', () => {
  const { config, settings } = fixture()
  config.roles[1].name = 'Player'
  config.categories[0].channels[0].name = 'guidelines'
  const run = () => planVerification(config, settings, accepted)
  const plan = run()
  assert.equal(plan.status, 'assigned')
  assert.equal(plan.roleName, 'Player')
  assert.equal(plan.channelName, 'guidelines')
  config.roles[1].id = 'replacement'
  assert.throws(run, /Missing/)
  config.roles[1].id = 'member'
  config.categories[0].channels[0].id = 'replacement'
  assert.throws(run, /Missing/)
})

test('reject private access, restricted posting and unsuitable rules channels', () => {
  const { config, settings } = fixture()
  const run = () => planVerification(config, settings, accepted)
  for (const category of config.categories) {
    category.roles.push('member')
    assert.throws(run, /private access/)
    category.roles.pop()
  }
  const entry = config.categories[0]
  entry.access = 'private'
  assert.throws(run, /public/)
  entry.access = 'standard'
  entry.channels[0].nsfw = true
  assert.throws(run, /public/)
  entry.channels[0].nsfw = false
  entry.channels[0].type = 'voice'
  assert.throws(run, /text or announcement/)
})

test('reject ambiguous identities, unrecognized roles and malformed confirmations', () => {
  const { config, settings } = fixture()
  for (const event of [
    { ...accepted, roleIds: ['missing'] }, { ...accepted, roleIds: ['guest', 'guest'] },
    { ...accepted, roleId: 'guest' }, { ...accepted, accepted: 'true' },
  ]) {
    assert.throws(() => planVerification(config, settings, event as typeof accepted), SetupError)
  }
  config.roles.push(config.roles[1])
  assert.throws(() => planVerification(config, settings, accepted), /ambiguous/)
})

test('the verification switch blocks confirmation while retaining role validation', () => {
  const { config, settings } = fixture()
  const modules = { welcome: true, verification: false, tickets: true, moderation: true, events: true, polls: true, playtesting: true }
  for (const event of [pending, accepted]) {
    assert.deepEqual(planVerification(config, settings, event, modules), { status: 'disabled' })
  }
  assert.deepEqual(accepted.roleIds, ['guest'])
  assert.throws(() => planVerification(config, { ...settings, verification: {
    rulesChannelId: 'rules', roleId: 'removed',
  } }, accepted, modules), /Missing/)
  modules.verification = true
  assert.deepEqual(planVerification(config, settings, accepted, modules), planVerification(config, settings, accepted))
})
