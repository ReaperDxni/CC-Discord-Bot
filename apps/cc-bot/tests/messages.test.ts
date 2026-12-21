import { createHash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { schema } from '@reaperdxni/discord-core'
import type { MessageInputs } from '@reaperdxni/discord-community/messages'
import { buildMessagePage, messageCommand } from '../src/messages/command.ts'
import { auditServer } from '../src/security.ts'

function example(): MessageInputs {
  return {
    layout: schema.parse({ roles: [], categories: [
      { name: 'Public', access: 'standard', text: ['entry', 'news'] },
    ] }),
    community: { version: 1, welcome: { channelId: 'channel-entry', template: 'Hello!' } },
    fixture: {
      version: 1, everyone: ['ViewChannel', 'ReadMessageHistory', 'SendMessages', 'SendMessagesInThreads'],
      roles: [{ id: '@bot', permissions: [] }], members: [{ id: 'guest', roleIds: [] }], overwrites: [],
    },
    threads: [],
    catalog: {
      version: 1,
      templates: [{ id: 'post', embeds: [{ title: '{value:title}', description: 'Hi {member}' }] }],
      messages: [
        { id: 'one', label: 'First', channelId: 'channel-news', templateId: 'post', values: { title: 'Sample content' } },
        { id: 'two', label: 'Second', channelId: 'channel-entry', templateId: 'post', values: { title: 'Other draft' } },
      ],
    },
  }
}

test('message CLI previews distinct instances of a shared template and rejects write options', async () => {
  const input = example()
  const run = (...args: string[]) => messageCommand(input, args)
  assert.match(await run('one'), /Sample content[\s\S]+Hi guest[\s\S]+BLOCKED · Embed links/)
  const json = JSON.parse(await run('two', 'guest', '--json'))
  assert.equal(json.offline, true)
  assert.equal(json.payload.embeds[0].title, 'Other draft')
  assert.equal(json.canPost, false)
  assert.ok(!('confirmation' in json))
  await assert.rejects(run('--send'), /Expected messages/)
  await assert.rejects(run('one', 'guest', '--apply'), /Expected messages/)
  await assert.rejects(run('one', 'missing'), /Unknown message or member/)
  input.fixture.overwrites.push({ channelId: 'channel-news', memberId: 'guest', allow: [], deny: ['ViewChannel'] })
  await assert.rejects(run('one', '--json'), /hidden/)
})

test('security audit reports missing embed grants without draft content and deduplicates archived reply checks', () => {
  const input = example()
  const run = () => auditServer(input.layout, input.community, input.fixture, input.threads, input.catalog)
  assert.deepEqual(run().findings.map(row => row.code), ['MESSAGE_SEND_BLOCKED', 'MESSAGE_SEND_BLOCKED'])
  assert.doesNotMatch(JSON.stringify(run()), /Sample content|Other draft/)
  input.fixture.roles[0].permissions.push('EmbedLinks')
  assert.deepEqual(run().findings, [])
  input.threads.push({ id: 'thread', channelId: 'channel-news', visibility: 'public', memberIds: [], archived: true })
  input.catalog.messages[0].threadId = 'thread'
  assert.deepEqual(run().findings.map(row => row.code), ['MESSAGE_REOPENS_THREAD'])
  input.threads[0].checkBotReply = true
  assert.deepEqual(run().findings.map(row => row.code), ['BOT_THREAD_REOPENS'])
})

test('a stale draft target preserves other delivery and onboarding findings without rendering drafts', async () => {
  const input = example()
  input.community.welcome.template = 'Private welcome {channel:missing}'
  input.catalog.messages[0].channelId = 'removed'
  input.catalog.templates[0].content = '{welcome}'
  const report = auditServer(input.layout, input.community, input.fixture, input.threads, input.catalog)
  assert.equal(report.coverage.messages, 2)
  assert.deepEqual(report.findings.map(row => [row.code, row.target]), [
    ['ONBOARDING_CHANNEL_UNAVAILABLE', 'missing'],
    ['MESSAGE_SEND_BLOCKED', 'two'],
    ['MESSAGE_TARGET_INVALID', 'one'],
  ])
  assert.match(report.findings[1].message, /EmbedLinks/)
  assert.doesNotMatch(JSON.stringify(report), /Private welcome|Sample content|Other draft/)
  await assert.rejects(messageCommand(input, []), /one .*text channel/)
  input.catalog.messages[0].channelId = 'channel-news'
  input.catalog.messages[0].threadId = 'wrong-parent'
  input.threads.push({ id: 'wrong-parent', channelId: 'channel-entry', visibility: 'public', memberIds: [] })
  const invalid = auditServer(input.layout, input.community, input.fixture, input.threads, input.catalog)
  assert.match(invalid.findings.find(f => f.code === 'MESSAGE_TARGET_INVALID')!.message, /incorrect parent/)
})

test('shared delivery checks report missing embed permission separately from a blocked thread reply', async () => {
  const input = example()
  input.threads.push({ id: 'locked', channelId: 'channel-news', visibility: 'public', memberIds: [],
    archived: true, locked: true, checkBotReply: true })
  input.catalog.messages[0].threadId = 'locked'
  input.catalog.messages.pop()
  const run = () => auditServer(input.layout, input.community, input.fixture, input.threads, input.catalog)
  const report = run()
  assert.deepEqual(report.findings.map(f => f.code), ['BOT_THREAD_REPLY_BLOCKED', 'MESSAGE_SEND_BLOCKED'])
  assert.match(report.findings[1].message, /EmbedLinks/)
  input.fixture.roles[0].permissions.push('EmbedLinks')
  assert.deepEqual(run().findings.map(f => f.code), ['BOT_THREAD_REPLY_BLOCKED'])
  input.threads[0].checkBotReply = false
  assert.match(run().findings[0].message, /SendMessagesInThreads/)
  const preview = JSON.parse(await messageCommand(input, ['one', '--json']))
  assert.equal(preview.canPost, false)
  assert.equal(preview.wouldUnarchive, false)
})

test('the offline page embeds untrusted draft text as data and pins only its local script', async () => {
  const input = example()
  input.catalog.messages[0].values!.title = '</ScRiPt><script>unexpected()</script> $&'
  const html = await buildMessagePage(input)
  const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gi)]
  assert.equal(scripts.length, 2)
  assert.deepEqual(JSON.parse(scripts[0][2]), input)
  assert.equal(scripts[1][1], '')
  const hash = createHash('sha256').update(scripts[1][2]).digest('base64')
  assert.ok(html.includes("script-src 'sha256-" + hash + "';"))
  assert.match(html, /default-src 'none'/)
  assert.match(html, /connect-src 'none'/)
  assert.doesNotMatch(html, /DISCORD_BOT_TOKEN|DISCORD_GUILD_ID|@discordjs\/rest/)
})

test('message preview reports disabled verification separately from posting permissions', async () => {
  const input = example()
  input.layout.roles.push({ id: 'member', name: 'Member' })
  input.fixture.roles.push({ id: 'member', permissions: [] })
  input.community.verification = { rulesChannelId: 'channel-news', roleId: 'member' }
  input.catalog.messages.pop()
  input.catalog.templates[0].buttons = [{ id: 'agree', action: 'verify', style: 'success', label: 'Accept' }]
  input.modules = { welcome: true, verification: false, tickets: true, moderation: true, events: true, polls: true, playtesting: true }
  const plan = JSON.parse(await messageCommand(input, ['one', '--json']))
  assert.equal(plan.actions[0].disabled, true)
  assert.equal(plan.canPost, false)
  assert.equal(plan.visible, true)
  assert.match(await buildMessagePage(input), /"verification":false/)
})
