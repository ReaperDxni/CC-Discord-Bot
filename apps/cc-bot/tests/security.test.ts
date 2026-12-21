import { test } from 'node:test'
import assert from 'node:assert/strict'
import { schema } from '@reaperdxni/discord-core'
import type { PermissionFixture } from '@reaperdxni/discord-core/permissions'
import { auditServer, securityCommand } from '../src/security.ts'

function example() {
  const config = schema.parse({
    roles: ['Member'],
    categories: [
      { name: 'Public', access: 'standard', text: ['entry', 'rules', 'guide'] },
      { name: 'Staff', access: 'private', roles: ['Member'], text: ['internal'] },
    ],
  })
  config.categories[1].roles = []
  const fixture: PermissionFixture = {
    version: 1, everyone: ['ViewChannel', 'ReadMessageHistory', 'SendMessages'],
    roles: [{ id: '@bot', permissions: ['ManageRoles'] }, { id: 'role-member', permissions: [] }],
    members: [], overwrites: [],
  }
  const settings = {
    version: 1 as const, welcome: { channelId: 'channel-entry', template: 'Sample {channel:channel-guide}' },
    verification: { roleId: 'role-member', rulesChannelId: 'channel-rules' },
  }
  return { config, fixture, settings, run: () => auditServer(config, settings, fixture, []) }
}

test('welcome channel and reference access use effective permissions and never print message content', () => {
  const { config, settings, fixture, run } = example()
  assert.deepEqual(run().findings, [])
  settings.welcome.template = 'private-message {channel:channel-guide} {channel:channel-guide}'
  config.categories[0].channels[1].nsfw = true
  fixture.overwrites.push(
    { channelId: 'channel-guide', roleId: '@everyone', allow: [], deny: ['ReadMessageHistory'] },
    { channelId: 'channel-entry', memberId: 'bot', allow: [], deny: ['SendMessages'] },
  )
  const report = run()
  assert.deepEqual(report.counts, { critical: 0, high: 2, medium: 1, low: 0 })
  assert.deepEqual(report.findings.map(row => row.target), ['channel-guide', 'channel-rules', 'channel-entry'])
  const { output } = securityCommand(report, ['--json'])
  assert.doesNotMatch(output, /private-message|confirmation|npm run apply/)
  assert.equal(JSON.parse(output).offline, true)
  assert.match(securityCommand(report, []).output, /WELCOME_SEND_BLOCKED/)
})

test('missing references and a blocked hierarchy are reported together', () => {
  const { fixture, settings, run } = example()
  fixture.roles.reverse()
  settings.welcome.template = 'Visit {channel:removed}'
  const report = run()
  assert.deepEqual(report.findings.map(row => row.code), [
    'ONBOARDING_CHANNEL_UNAVAILABLE', 'VERIFICATION_ASSIGNMENT_BLOCKED',
  ])
  assert.match(report.findings[1].message, /below the bot/)
  settings.verification.roleId = 'removed'
  assert.match(run().findings[1].message, /missing/)
})

test('an otherwise ordinary self-service role can leak a private channel via one exception', () => {
  const { fixture, run } = example()
  fixture.overwrites.push({ channelId: 'channel-internal', roleId: 'role-member', allow: ['ViewChannel'], deny: [] })
  assert.deepEqual(run().findings.map(row => row.code), ['PRIVATE_CHANNEL_VISIBLE', 'VERIFICATION_RESTRICTED_ACCESS'])
  fixture.roles[1].permissions.push('ManageRoles')
  assert.equal(run().findings[0].code, 'VERIFICATION_PRIVILEGE')
})

test('security report defaults to advisory with explicit inclusive failure thresholds', () => {
  const { fixture, run } = example()
  assert.equal(securityCommand(run(), ['--fail-on', 'low']).failed, false)
  fixture.overwrites.push({ channelId: 'channel-entry', memberId: 'bot', allow: [], deny: ['SendMessages'] })
  const report = run()
  assert.equal(securityCommand(report, []).failed, false)
  assert.equal(securityCommand(report, ['--fail-on', 'high']).failed, false)
  assert.equal(securityCommand(report, ['--fail-on', 'medium']).failed, true)
  const json = securityCommand(report, ['--fail-on', 'low', '--json'])
  assert.equal(json.failed, true)
  assert.equal(JSON.parse(json.output).threshold, 'low')
  assert.equal(JSON.parse(json.output).failed, true)
  for (const args of [['--send'], ['--json', '--json'], ['--fail-on'], ['--fail-on', 'none'],
    ['--fail-on', 'high', '--fail-on', 'critical']]) {
    assert.throws(() => securityCommand(report, args), /Expected security/)
  }
})

test('restricted category posting remains a synthetic denial until an explicit bot grant', () => {
  const { config, fixture, run } = example()
  config.categories[0].access = 'announcements'
  assert.equal(run().findings.find(row => row.code === 'WELCOME_SEND_BLOCKED')?.target, 'channel-entry')
  fixture.overwrites.push({ channelId: 'channel-entry', memberId: 'bot', allow: ['SendMessages'], deny: [] })
  assert.ok(!run().findings.some(row => row.code === 'WELCOME_SEND_BLOCKED'))
})
