import assert from 'node:assert/strict'
import { test } from 'node:test'
import { schema } from '@reaperdxni/discord-core'
import type { VerificationAccess } from '../src/verification.ts'
import { verificationPreview, welcomePreview } from '../src/community.ts'

test('welcome CLI renders a synthetic join only and rejects unsupported options', () => {
  const config = schema.parse({ roles: [], categories: [{ name: 'Chat', access: 'standard', text: ['entry'] }] })
  const channelId = config.categories[0].channels[0].id
  const settings = { version: 1 as const, welcome: { channelId, template: 'Welcome {member}!' } }
  const run = (...args: string[]) => welcomePreview(config, settings, args)
  assert.match(run(), /No message sent[\s\S]+Welcome Alex!/)
  assert.match(run('Taylor'), /#entry[\s\S]+Welcome Taylor!/)
  assert.throws(() => run('--send'), /Expected welcome/)
  assert.throws(() => run('one', 'two'), /Expected welcome/)
})

test('verify CLI runs only a synthetic confirmation and repeat', () => {
  const config = schema.parse({ roles: ['Member'], categories: [{ name: 'Start', access: 'standard', text: ['rules'] }] })
  const channelId = config.categories[0].channels[0].id
  const settings = { version: 1 as const, welcome: { channelId, template: 'Hi!' } }
  assert.match(verificationPreview(config, settings, []), /Disabled/)
  const verification = { rulesChannelId: channelId, roleId: config.roles[0].id }
  const run = (...args: string[]) => verificationPreview(config, { ...settings, verification }, args)
  assert.match(run(), /No Discord changes[\s\S]+#rules[\s\S]+Member[\s\S]+Repeated confirmation · No new role/)
  assert.throws(() => run('--apply'), /without arguments/)
})

test('offline CLI distinguishes bot switches from omitted rules and restores each preview independently', () => {
  const config = schema.parse({ roles: ['Member'], categories: [{ name: 'Start', access: 'standard', text: ['entry'] }] })
  const channelId = config.categories[0].channels[0].id
  const settings = {
    version: 1 as const, welcome: { channelId, template: 'Hi {member}!' },
    verification: { rulesChannelId: channelId, roleId: config.roles[0].id },
  }
  const modules = { welcome: false, verification: false, tickets: true, moderation: true, events: true, polls: true, playtesting: true }
  const skipped = welcomePreview(config, settings, ['Taylor'], modules)
  assert.match(skipped, /disabled in bot.json/i)
  assert.doesNotMatch(skipped, /Taylor/)
  assert.match(verificationPreview(config, settings, [], modules), /Disabled in bot.json.*No role assigned/)
  assert.throws(() => welcomePreview(config, settings, ['--send'], modules), /Expected welcome/)
  modules.welcome = true
  assert.match(welcomePreview(config, settings, ['Taylor'], modules), /Hi Taylor!/)
  assert.match(verificationPreview(config, settings, [], modules), /Disabled in bot.json/)
  modules.verification = true
  assert.throws(() => verificationPreview(config, settings, [], modules), /permission samples/)
  const access: VerificationAccess = {
    fixture: {
      version: 1, everyone: ['ViewChannel', 'ReadMessageHistory'],
      roles: [{ id: '@bot', permissions: ['ManageRoles'] }, { id: config.roles[0].id, permissions: [] }],
      members: [], overwrites: [],
    },
    threads: [],
  }
  assert.equal(verificationPreview(config, settings, [], modules, access), verificationPreview(config, settings, []))
})
