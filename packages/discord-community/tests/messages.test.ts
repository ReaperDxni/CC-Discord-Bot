import { test } from 'node:test'
import assert from 'node:assert/strict'
import { schema } from '@reaperdxni/discord-core'
import { auditPermissions } from '@reaperdxni/discord-core/permissions'
import { createMessageSession, parseMessages, previewBroadcast, type MessageInputs } from '@reaperdxni/discord-community/messages'

function sample(): MessageInputs {
  return {
    layout: schema.parse({
      roles: ['Member', 'Host'],
      categories: [
        { name: 'Public', access: 'standard', text: ['entry', 'rules'], voice: ['Lobby'] },
        { name: 'Private', access: 'private', roles: ['Host'], text: ['staff'] },
      ],
    }),
    fixture: {
      version: 1, everyone: ['ViewChannel', 'ReadMessageHistory', 'SendMessages', 'SendMessagesInThreads'],
      roles: [
        { id: 'role-host', permissions: [] },
        { id: '@bot', permissions: ['ManageRoles', 'EmbedLinks'] },
        { id: 'role-member', permissions: [] },
      ],
      members: [{ id: 'guest', roleIds: [] }, { id: 'other', roleIds: [] }], overwrites: [],
    },
    community: {
      version: 1, welcome: { channelId: 'channel-entry', template: 'Welcome {member}!' },
      verification: { rulesChannelId: 'channel-rules', roleId: 'role-member' },
    },
    threads: [],
    catalog: {
      version: 1, templates: [
        { id: 'card', embeds: [{ title: '{value:heading}', description: '{member} · {channel:channel-rules}', color: '#000000' }],
          buttons: [{ id: 'agree', action: 'verify', style: 'primary', label: 'Accept' }] },
        { id: 'hello', content: '{welcome}', buttons: [
          { id: 'next', action: 'open', style: 'secondary', label: 'Next', messageId: 'rules' },
          { id: 'ask', action: 'respond', style: 'success', label: 'Help', response: 'Hi {member}' },
        ] },
      ], messages: [
        { id: 'rules', templateId: 'card', label: 'Rules', channelId: 'channel-rules', values: { heading: 'Read this' } },
        { id: 'welcome', templateId: 'hello', label: 'Welcome', channelId: 'channel-entry' },
      ],
    },
  }
}

test('welcome reuse, embed colors, single-pass substitutions, safe mentions and navigation', () => {
  const input = sample()
  input.catalog.messages[0].values!.heading = '@everyone {member}'
  const session = createMessageSession(input)
  const plan = session.preview('rules', 'guest', '<@123> {server}')
  assert.deepEqual(plan.payload.allowed_mentions, { parse: [], replied_user: false })
  assert.equal(plan.payload.embeds[0].color, 0)
  assert.equal(plan.payload.embeds[0].title, '＠everyone {member}')
  assert.equal(plan.payload.embeds[0].description, '＜＠123＞ {server} · #rules')
  assert.equal(plan.payload.components[0].components[0].custom_id, 'rules:agree')
  assert.equal(session.preview('welcome', 'guest', 'Alex').payload.content, 'Welcome Alex!')
  assert.deepEqual(session.interact('welcome', 'guest', 'welcome:next'), { status: 'open', messageId: 'rules' })
  assert.deepEqual(session.interact('welcome', 'guest', 'welcome:ask', '@here'), { status: 'response', text: 'Hi ＠here' })
  assert.throws(() => session.interact('welcome', 'guest', 'rules:agree'), /unavailable/)
})

test('direct broadcasts share catalog and delivery validation without member or onboarding context', () => {
  const { layout, fixture, catalog } = sample()
  const bot = auditPermissions(layout, fixture).members.find(member => member.id === 'bot')!
  const item = catalog.messages[0]
  const template = catalog.templates[0]
  const preview = () => previewBroadcast(layout, bot, item, template)
  assert.throws(preview, /without buttons/)
  delete template.buttons
  assert.throws(preview, /member placeholders/)
  template.embeds![0].description = '{welcome}'
  assert.throws(preview, /Welcome placeholder/)
  delete template.embeds![0].description
  item.values!.heading = 'Literal {welcome} and {member}'
  assert.equal(preview().payload.embeds[0].title, item.values!.heading)
  item.threadId = 'thread'
  assert.throws(preview, /direct broadcast/)
  delete item.threadId
  item.channelId = 'channel-lobby'
  assert.throws(preview, /text channel/)
  item.templateId = 'missing'
  assert.throws(preview, /Unknown template/)
})

test('verification is idempotent and only changes the selected sample in this session', () => {
  const input = sample()
  const original = structuredClone(input)
  const session = createMessageSession(input)
  const press = (member: string) => session.interact('rules', member, 'rules:agree').status
  assert.equal(press('guest'), 'assigned')
  assert.equal(press('guest'), 'unchanged')
  assert.equal(press('other'), 'assigned')
  assert.deepEqual(input, original)
  assert.equal(createMessageSession(input).interact('rules', 'guest', 'rules:agree').status, 'assigned')
})

test('buttons reject hidden channels, timeouts, sensitive grants and hierarchy violations', () => {
  const attempt = (change: (s: MessageInputs) => void) => {
    const input = sample()
    change(input)
    assert.throws(() => createMessageSession(input).interact('rules', 'guest', 'rules:agree'), /unavailable|blocked|rules channel/)
  }
  attempt(s => { s.fixture.members[0].timedOut = true })
  attempt(s => { s.fixture.roles.reverse() })
  attempt(s => { s.fixture.roles[2].permissions.push('Administrator') })
  attempt(s => { s.catalog.messages[0].channelId = 'channel-entry' })
  attempt(s => s.fixture.overwrites.push({ channelId: 'channel-staff', roleId: 'role-member', allow: ['ViewChannel'], deny: [] }))
  const input = sample()
  input.fixture.overwrites.push({ channelId: 'channel-rules', memberId: 'guest', allow: [], deny: ['ViewChannel'] })
  const session = createMessageSession(input)
  assert.equal(session.preview('rules', 'guest').visible, false)
  assert.throws(() => session.interact('welcome', 'guest', 'welcome:next'), /hidden/)
  assert.throws(() => session.interact('rules', 'guest', 'rules:agree'), /unavailable/)
})

test('posting, embedding and thread replies are evaluated separately', () => {
  const input = sample()
  const preview = () => createMessageSession(input).preview('rules', 'guest')
  input.fixture.roles[1].permissions = []
  assert.equal(preview().canPost, false)
  input.fixture.roles[1].permissions.push('EmbedLinks')
  input.fixture.overwrites.push({ channelId: 'channel-rules', memberId: 'bot', allow: [], deny: ['SendMessages'] })
  assert.equal(preview().canPost, false)
  delete input.catalog.templates[0].buttons
  input.catalog.messages[0].threadId = 'one'
  input.threads.push({ id: 'one', channelId: 'channel-rules', visibility: 'private', memberIds: ['guest'], archived: true })
  assert.equal(preview().canPost, false)
  input.threads[0].memberIds.push('bot')
  assert.equal(preview().canPost, true)
  assert.equal(preview().wouldUnarchive, true)
  input.threads[0].locked = true
  assert.equal(preview().canPost, false)
  assert.equal(preview().wouldUnarchive, false)
})

test('limits count all rendered embed text and expanded member names', () => {
  const input = sample()
  const card = input.catalog.templates[0]
  const preview = () => createMessageSession(input).preview('rules', 'guest', 'Alex')
  card.embeds = [{ description: 'x'.repeat(4096) }, { title: '{value:heading}', footer: 'y'.repeat(1895) }]
  assert.equal(preview().characters, 6000)
  card.embeds[1].footer += '!'
  assert.throws(preview, /6,000/)
  card.embeds = [{ title: '{value:heading}', description: 'x'.repeat(4093) + '{member}' }]
  assert.throws(preview, /4096/)
  card.embeds = [{ title: '{value:heading}', fields: [{ name: 'Title', value: 'x'.repeat(1025) }] }]
  assert.throws(preview, /1024/)
  card.embeds = [{ title: '{value:heading}' }]
  card.content = 'x'.repeat(1997) + '{member}'
  assert.throws(preview, /2000/)
  delete card.content
  card.buttons![0].label = 'x'.repeat(81)
  assert.throws(preview, /80/)
})

test('catalog rejects invalid JSON, duplicate identifiers, dangling references and unsupported targets', () => {
  assert.throws(() => parseMessages('{"version":1,"version":2}'), /Duplicate JSON/)
  assert.throws(() => parseMessages(' '.repeat(262145)), /256 KiB/)
  const invalid = (mutate: (s: MessageInputs) => void) => {
    const input = sample()
    mutate(input)
    assert.throws(() => createMessageSession(input).preview('rules', 'guest'))
  }
  invalid(s => s.catalog.templates.push(s.catalog.templates[0]))
  invalid(s => s.catalog.messages.push(s.catalog.messages[0]))
  invalid(s => s.catalog.templates[0].buttons!.push(s.catalog.templates[0].buttons![0]))
  invalid(s => { s.catalog.messages[0].templateId = 'missing' })
  invalid(s => { s.catalog.messages[0].channelId = 'channel-lobby' })
  invalid(s => { s.catalog.messages[0].threadId = 'missing' })
  invalid(s => { s.catalog.templates[0].content = '{unknown}' })
  invalid(s => { s.catalog.templates[0].content = '{channel:channel-staff}' })
  invalid(s => { s.catalog.templates[0].embeds = Array(11).fill({ title: 'Title' }) })
  invalid(s => { s.catalog.templates[0].embeds![0].fields = Array(26).fill({ name: 'A', value: 'B' }) })
  invalid(s => { s.catalog.templates[0].buttons = Array(6).fill(s.catalog.templates[0].buttons![0]) })
  invalid(s => { s.catalog.messages[0].values = {} })
  invalid(s => { s.catalog.messages[0].values!.extra = 'Unused' })
  invalid(s => { s.catalog.templates[0].buttons![0].id = 'a'.repeat(66) })
  invalid(s => { s.catalog.messages.pop(); s.catalog.templates[1].buttons![0] = {
    id: 'jump', action: 'open', label: 'Jump', style: 'primary', messageId: 'missing',
  } })
})

test('optional verification and empty sample lists still allow read-only rules previews', () => {
  const input = sample()
  delete input.community.verification
  input.fixture.members = []
  const session = createMessageSession(input)
  assert.deepEqual(session.profiles, ['guest'])
  assert.deepEqual(session.preview('rules', 'guest').payload.components, [])
  assert.throws(() => session.interact('rules', 'guest', 'rules:agree'), /unavailable/)
  assert.equal(input.fixture.members.length, 0)
})

test('announcements accept direct drafts and forums require an existing thread under the right parent', () => {
  const input = sample()
  const target = input.layout.categories[0].channels.find(channel => channel.id === 'channel-rules')!
  const preview = () => createMessageSession(input).preview('rules', 'guest')
  delete input.catalog.templates[0].buttons
  target.type = 'announcement'
  assert.equal(preview().canPost, true)
  target.type = 'forum'
  assert.throws(preview, /existing thread/)
  input.threads.push({ id: 'post', channelId: target.id, visibility: 'public', memberIds: [] })
  input.catalog.messages[0].threadId = 'post'
  assert.equal(preview().canPost, true)
  input.fixture.overwrites.push({ channelId: target.id, memberId: 'bot', allow: [], deny: ['SendMessagesInThreads'] })
  assert.equal(preview().canPost, false)
  input.threads[0].channelId = 'channel-entry'
  assert.throws(preview, /incorrect parent/)
})

test('thread invitations distinguish the reader from the sender even after profile changes', () => {
  const input = sample()
  delete input.catalog.templates[0].buttons
  input.threads.push({ id: 'private', channelId: 'channel-rules', visibility: 'private', memberIds: ['guest', 'bot'] })
  input.catalog.messages[0].threadId = 'private'
  const session = createMessageSession(input)
  assert.equal(session.preview('rules', 'other').canPost, true)
  assert.equal(session.preview('rules', 'other').visible, false)
  assert.throws(() => session.interact('welcome', 'other', 'welcome:next'), /hidden/)
  assert.equal(session.interact('welcome', 'guest', 'welcome:next').status, 'open')
})

test('disabled onboarding preserves templates, delivery checks and other buttons but denies direct verification', () => {
  const input = sample()
  input.catalog.templates[0].buttons!.push({
    id: 'help', action: 'respond', label: 'Help', response: 'Ask a host', style: 'secondary',
  })
  const baseline = createMessageSession(input).preview('rules', 'guest')
  input.modules = { welcome: false, verification: false, tickets: true, moderation: true, events: true, polls: true, playtesting: true }
  const session = createMessageSession(input)
  const welcome = session.preview('welcome', 'guest')
  assert.equal(welcome.welcomeDisabled, true)
  assert.equal(welcome.payload.content, 'Welcome guest!')
  assert.equal(session.interact('welcome', 'guest', 'welcome:next').status, 'open')
  const rules = session.preview('rules', 'guest')
  assert.deepEqual(rules.checks, baseline.checks)
  assert.deepEqual(rules.payload.embeds, baseline.payload.embeds)
  assert.equal(rules.actions[0].disabled, true)
  assert.equal(rules.payload.components[0].components[0].disabled, true)
  assert.equal(rules.actions[1].disabled, undefined)
  assert.equal(session.interact('rules', 'guest', 'rules:help').status, 'response')
  for (const profile of session.profiles) {
    assert.throws(() => session.interact('rules', profile, 'rules:agree'), /Verification disabled/)
  }
  input.modules.verification = true
  const restored = createMessageSession(input)
  assert.deepEqual(restored.preview('rules', 'guest'), baseline)
  assert.equal(restored.interact('rules', 'guest', 'rules:agree').status, 'assigned')
  input.community.welcome.channelId = 'removed'
  assert.throws(() => createMessageSession(input).preview('welcome', 'guest'), /welcome channel/)
})
