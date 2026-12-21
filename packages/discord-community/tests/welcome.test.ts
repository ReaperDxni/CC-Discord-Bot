import { test } from 'node:test'
import assert from 'node:assert/strict'
import { schema, SetupError } from '@reaperdxni/discord-core'
import {
  isValidWelcomeName, previewWelcomeTemplate, parseCommunity, serializeCommunity,
  planWelcome, WelcomeFieldError, type Community,
} from '../src/index.ts'

const member = { displayName: 'Kai', bot: false }
function fixture() {
  const config = schema.parse({
    version: 1, server: { name: 'Lab', description: '' }, roles: [],
    categories: [
      { id: 'public', name: 'Public', access: 'announcements', roles: [], channels: [
        { id: 'start', name: 'welcome', type: 'text' },
        { id: 'rules', name: 'rules', type: 'text' },
      ] },
      { id: 'team', name: 'Staff', access: 'private', roles: [], channels: [] },
    ],
  })
  const settings: Community = {
    version: 1, welcome: { channelId: 'start', template: 'Hi {member} from {server}!\nRead {channel:rules}.' },
  }
  return { config, settings }
}

test('welcome plans follow IDs through renames and flag restricted posting', () => {
  const { config, settings } = fixture()
  assert.deepEqual(parseCommunity(serializeCommunity(settings)), settings)
  const [start, rules] = config.categories[0].channels
  start.name = 'arrival'
  rules.name = 'guidelines'
  config.categories[0].channels.push({ ...rules, id: 'copy', name: 'rules' })
  const plan = planWelcome(config, settings, member)
  assert.equal(plan.status, 'preview')
  assert.equal(plan.channelName, 'arrival')
  assert.equal(plan.content, 'Hi Kai from Lab!\nRead #guidelines.')
  assert.match(plan.warning!, /restricted/)
  config.categories[0].access = 'standard'
  const open = planWelcome(config, settings, member)
  assert.equal(open.status, 'preview')
  assert.equal(open.warning, null)
})

test('ignore bot joins and never interpret substituted names as instructions or mentions', () => {
  const { config, settings } = fixture()
  assert.equal(planWelcome(config, settings, { ...member, bot: true }).status, 'skipped')
  config.server.name = '@everyone'
  settings.welcome.template += ' <@123> @here'
  const plan = planWelcome(config, settings, { ...member, displayName: '{channel:secret} <@&456>' })
  assert.equal(plan.status, 'preview')
  assert.ok(plan.content.includes('{channel:secret}'))
  assert.doesNotMatch(plan.content, /[@<>]/)
  for (const displayName of [' ', 'a'.repeat(81), 'A\nB', 'a\u001b[31m', 'a\u202eb']) {
    assert.throws(() => planWelcome(config, settings, { ...member, displayName }), /display name/)
  }
})

test('block invalid destinations and references even if another channel uses the old name', () => {
  for (const index of [0, 1]) {
    const { config, settings } = fixture()
    const channels = config.categories[0].channels
    const channel = channels[index]
    const attempt = () => planWelcome(config, settings, member)
    channel.nsfw = true
    assert.throws(attempt, /public/)
    channel.nsfw = false
    for (const type of ['voice', 'stage', 'forum'] as const) {
      channel.type = type
      assert.throws(attempt, /text or announcement/)
    }
    channel.type = 'announcement'
    assert.equal(attempt().status, 'preview')
    channels[index] = { ...channel, id: 'replacement' }
    assert.throws(attempt, /Missing/)
    config.categories[1].channels.push(channel)
    assert.throws(attempt, /public/)
    channels.push(channel)
    assert.throws(attempt, /ambiguous/)
  }
})

test('enforce the rendered budget and template grammar without truncating', () => {
  const { config, settings } = fixture()
  settings.welcome.template = 'a'.repeat(1992) + '{member}'
  const attempt = (displayName: string) => planWelcome(config, settings, { ...member, displayName })
  assert.equal(attempt('12345678').status, 'preview')
  assert.throws(() => attempt('123456789'), /exceeds/)
  for (const value of ['', ' ', '{admin}', '{channel:}', '{member', 'x}', '{{member}}', 'a'.repeat(2001)]) {
    settings.welcome.template = value
    assert.throws(() => serializeCommunity(settings), /placeholders/)
  }
})

test('reject malformed settings, duplicate keys and unknown fields without echoing input', () => {
  const { settings } = fixture()
  for (const source of [
    '{', '{"version":1,"vers\\u0069on":1}', ' '.repeat(32769),
    JSON.stringify({ ...settings, secret: 'private-value' }),
    JSON.stringify({ ...settings, version: 2 }),
    JSON.stringify({ ...settings, welcome: { ...settings.welcome, channelId: 'bad id' } }),
  ]) {
    assert.throws(() => parseCommunity(source), error => error instanceof SetupError && !error.message.includes('private-value'))
  }
})

test('the welcome switch skips joins without exposing content and re-enables the same template', () => {
  const { config, settings } = fixture()
  const modules = { welcome: false, verification: true, tickets: true, moderation: true, events: true, polls: true, playtesting: true }
  const skipped = planWelcome(config, settings, member, modules)
  assert.equal(skipped.status, 'skipped')
  assert.match(skipped.reason, /disabled/)
  assert.ok(!('content' in skipped))
  modules.welcome = true
  assert.deepEqual(planWelcome(config, settings, member, modules), planWelcome(config, settings, member))
})

test('welcome corrections identify the first failing field even when multiple inputs are invalid', () => {
  const { config, settings } = fixture()
  settings.welcome.channelId = 'removed'
  settings.welcome.template = '{unknown}'
  const check = (field: WelcomeFieldError['field'], name = 'Alex') =>
    assert.throws(() => previewWelcomeTemplate(config, settings, name),
      error => error instanceof WelcomeFieldError && error.field === field)
  check('member', ' ')
  check('template')
  settings.welcome.template = '{channel:removed}'
  check('destination')
  settings.welcome.channelId = 'start'
  check('template')
})

test('sample name checks follow the preview including trimming and printable length limits', () => {
  const { config, settings } = fixture()
  for (const name of ['', ' ', 'Az\u202eal', 'A\tB', 'x'.repeat(81)]) {
    assert.equal(isValidWelcomeName(name), false)
    assert.throws(() => previewWelcomeTemplate(config, settings, name), SetupError)
  }
  const boundary = ' ' + 'x'.repeat(80) + ' '
  assert.equal(isValidWelcomeName(boundary), true)
  assert.ok(previewWelcomeTemplate(config, settings, boundary).content.includes(boundary.trim()))
})
