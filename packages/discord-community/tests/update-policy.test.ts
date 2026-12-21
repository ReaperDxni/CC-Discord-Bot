import assert from 'node:assert/strict'
import { test } from 'node:test'
import { schema, SetupError, type SelfRoleContext } from '@reaperdxni/discord-core'
import { createMessageSession } from '@reaperdxni/discord-community/messages'
import {
  assessUpdateDelivery, previewUpdate, updateDestinations, updateInput, updateKinds, type UpdateInput,
} from '../src/update-policy.ts'

function sample(): SelfRoleContext {
  return {
    layout: schema.parse({
      roles: ['Host', 'Player', 'Alerts', 'Tester'],
      categories: [
        { name: 'Community', access: 'standard', text: ['updates'], voice: ['Lobby'] },
        { name: 'News', access: 'announcements', roles: ['Host'], text: ['releases'] },
        { name: 'Private', access: 'private', roles: ['Host'], text: ['staff'] },
      ],
    }),
    permissions: {
      version: 1, everyone: ['ViewChannel', 'ReadMessageHistory', 'SendMessages'],
      roles: [
        { id: 'role-host', permissions: [] },
        { id: '@bot', permissions: ['ManageRoles', 'EmbedLinks'] },
        { id: 'role-player', permissions: [] },
        { id: 'role-alerts', permissions: [] },
        { id: 'role-tester', permissions: [] },
      ],
      members: [{ id: 'host', roleIds: ['role-host'] }], overwrites: [],
    },
    administration: { staffRoleIds: ['role-host'], testerRoleId: 'role-tester' },
    verificationRoleId: 'role-player',
    config: { version: 1, panels: [{
      id: 'news', title: 'News', maxSelections: 1,
      roles: [{ roleId: 'role-alerts', description: 'Release notes' }],
    }] },
  }
}

const draft: UpdateInput = {
  kind: 'Patch notes', title: 'A new harvest', body: 'Faster loading.\nUse < or > to switch tabs.',
  version: 'Preview 0.1', channelId: 'channel-updates',
  sections: [{ heading: 'Changed', body: 'Tooltips display {member} literally.' }, { heading: 'Fixed', body: 'Fruit colors' }],
}

test('all four update kinds use the standalone embed renderer without reinterpreting values', () => {
  const context = sample()
  const original = structuredClone(context)
  for (const kind of updateKinds) {
    const preview = previewUpdate(context, { ...draft, kind })
    const session = createMessageSession({
      layout: context.layout, fixture: context.permissions, threads: [],
      community: { version: 1, welcome: { channelId: draft.channelId, template: 'Hello' } },
      catalog: {
        version: 1,
        templates: [{ id: 'news', embeds: [{
          author: kind, title: draft.title, description: draft.body, footer: draft.version,
          fields: [{ name: 'Changed', value: '{value:change}' }, { name: 'Fixed', value: 'Fruit colors' }],
        }] }],
        messages: [{ id: 'notice', templateId: 'news', label: kind, channelId: draft.channelId,
          values: { change: 'Tooltips display {member} literally.' } }],
      },
    })
    const standalone = session.preview('notice', 'host')
    assert.deepEqual(preview.payload, standalone.payload)
    assert.equal(preview.characters, standalone.characters)
    assert.deepEqual(preview.delivery.checks, standalone.checks)
    assert.equal(preview.delivery.canPost, true)
    assert.equal(preview.payload.embeds[0].fields?.[0].value, 'Tooltips display {member} literally.')
    assert.deepEqual(preview.payload.allowed_mentions, { parse: [], replied_user: false })
  }
  assert.deepEqual(context, original)
})

test('strict inputs reject unknown fields, malformed IDs, unsafe text, mentions and overlong sections', () => {
  const attempt = (change: object) => {
    const input = { ...draft, ...change }
    assert.equal(updateInput.safeParse(input).success, false)
    assert.throws(() => previewUpdate(sample(), input), (error: unknown) =>
      error instanceof SetupError && !error.message.includes('private text'))
  }
  for (const change of [
    { kind: 'Other' }, { title: '  ' }, { title: 'A\nB' }, { title: 'A'.repeat(257) },
    { body: '\u200b' }, { body: 'a\u202eb' }, { body: 'b'.repeat(4097) }, { body: 'a\u0000b' },
    { channelId: '#updates' }, { roleId: '@everyone' }, { roleId: 'x'.repeat(65) },
    { version: 1 }, { version: '' }, { version: 'x'.repeat(65) }, { version: '1\n2' },
    { 'private text': true }, { sections: [{ heading: 'Changed', body: 'A', extra: 'private text' }] },
    { sections: [{ heading: 'Changed', body: 'A'.repeat(1025) }] }, { sections: Array(26).fill(draft.sections![0]) },
  ]) attempt(change)
  for (const token of ['@everyone', '@HERE', '<@1>', '<@!2>', '<@&3>', '<#4>', '@e\u200bveryone', '＠here']) {
    const value = 'private text ' + token
    attempt({ title: value })
    attempt({ body: value })
    attempt({ version: value })
    attempt({ sections: [{ heading: value, body: 'Fixed' }] })
    attempt({ sections: [{ heading: 'Fixed', body: value }] })
  }
})

test('the 6,000 character limit includes kind, title, version and all section headings and values', () => {
  const input = { ...draft, body: 'a'.repeat(4096), sections: [{ heading: 'A', body: 'b'.repeat(1024) }] }
  const context = sample()
  const remaining = 6000 - previewUpdate(context, input).characters
  input.sections.push({ heading: 'B', body: 'c'.repeat(remaining - 1) })
  assert.equal(previewUpdate(context, input).characters, 6000)
  input.sections[1].body += '!'
  assert.throws(() => previewUpdate(context, input), /6,000/)
})

test('stable channel IDs survive renames and moves, while missing, ambiguous or restricted targets fail closed', () => {
  const context = sample()
  assert.deepEqual(updateDestinations(context), [
    { id: 'channel-updates', name: 'updates' }, { id: 'channel-releases', name: 'releases' },
  ])
  const [category, news] = context.layout.categories
  const channel = category.channels.find(item => item.id === draft.channelId)!
  channel.name = 'renamed'
  channel.type = 'announcement'
  assert.equal(previewUpdate(context, draft).channelName, 'renamed')
  for (const channelId of ['renamed', 'channel-missing', 'channel-lobby', 'channel-staff']) {
    assert.throws(() => previewUpdate(context, { ...draft, channelId }), /public|Missing/)
  }
  news.channels.push(channel)
  assert.throws(() => previewUpdate(context, draft), /ambiguous/)
  category.channels = category.channels.filter(item => item !== channel)
  assert.equal(previewUpdate(context, draft).delivery.canPost, false)
  channel.nsfw = true
  assert.throws(() => previewUpdate(context, draft), /unrestricted/)
  channel.nsfw = false
  channel.type = 'forum'
  assert.throws(() => previewUpdate(context, draft), /text or announcement/)
})

test('a bot or member exception cannot make an unreadable destination public', () => {
  for (const permission of ['ViewChannel', 'ReadMessageHistory'] as const) {
    const context = sample()
    context.permissions.overwrites.push(
      { channelId: draft.channelId, roleId: '@everyone', allow: [], deny: [permission] },
      { channelId: draft.channelId, memberId: 'bot', allow: [permission], deny: [] },
      { channelId: draft.channelId, memberId: 'host', allow: [permission], deny: [] },
    )
    assert.throws(() => previewUpdate(context, draft), /ViewChannel and ReadMessageHistory/)
    assert.deepEqual(updateDestinations(context), [{ id: 'channel-releases', name: 'releases' }])
  }
})

test('restricted posting keeps its explanation and each assessment checks current grants without exposing content', () => {
  const context = sample()
  const input = { ...draft, channelId: 'channel-releases' }
  const check = () => assessUpdateDelivery(context, input)
  assert.equal(check().canPost, false)
  assert.match(check().reason, /SendMessages.*Channel deny/)
  assert.equal(JSON.stringify(check()).includes(draft.title), false)
  context.permissions.overwrites.push({ channelId: input.channelId, memberId: 'bot', allow: ['SendMessages'], deny: [] })
  assert.equal(check().canPost, true)
  context.permissions.roles[1].permissions = ['ManageRoles']
  assert.equal(check().canPost, false)
  assert.match(check().reason, /EmbedLinks/)
  context.permissions.overwrites[0].deny = ['ViewChannel']
  assert.match(check().reason, /SendMessages.*Requires ViewChannel.*EmbedLinks/)
})

test('only allowlisted, access-neutral notification roles are eligible and references cannot ping', () => {
  const context = sample()
  const input = { ...draft, roleId: 'role-alerts' }
  const preview = previewUpdate(context, input)
  assert.equal(preview.roleId, input.roleId)
  assert.equal(preview.delivery.canPost, true)
  assert.equal(JSON.stringify(preview.payload).includes(input.roleId), false)
  assert.deepEqual(preview.payload.allowed_mentions, { parse: [], replied_user: false })
  const { layout, permissions } = context
  assert.equal(assessUpdateDelivery({ layout, permissions }, input).canPost, false)
  assert.equal(assessUpdateDelivery({ layout, permissions }, draft).canPost, true)
  assert.match(assessUpdateDelivery(context, { ...input, roleId: 'unlisted' }).reason, /listed/)
  for (const roleId of ['role-host', 'role-player', 'role-tester', 'missing']) {
    context.config.panels[0].roles[0].roleId = roleId
    const result = assessUpdateDelivery(context, { ...input, roleId })
    assert.equal(result.canPost, false)
    assert.match(result.reason, /staff, tester and verification roles|Unknown notification role/)
  }
})

test('permission drift after preview invalidates the role, including managed, hierarchy and channel changes', () => {
  const input = { ...draft, roleId: 'role-alerts' }
  const blocked = (change: (context: SelfRoleContext) => void, reason: RegExp) => {
    const context = sample()
    assert.equal(previewUpdate(context, input).delivery.canPost, true)
    change(context)
    const result = assessUpdateDelivery(context, input)
    assert.equal(result.canPost, false)
    assert.match(result.reason, reason)
  }
  blocked(s => { s.permissions.roles[3].managed = true }, /managed/)
  blocked(s => s.permissions.roles.reverse(), /below the bot/)
  blocked(s => { s.permissions.roles[1].permissions = ['EmbedLinks'] }, /ManageRoles/)
  blocked(s => s.permissions.roles[3].permissions.push('Administrator'), /server grants/)
  blocked(s => s.layout.categories[1].roles.push(input.roleId), /restricted posting/)
  blocked(s => s.permissions.overwrites.push({
    channelId: 'channel-releases', roleId: input.roleId, allow: ['SendMessages'], deny: [],
  }), /overrides/)
})
