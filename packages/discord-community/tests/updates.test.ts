import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ModuleDisabled, parseExtensions, schema, SetupError, type SelfRoleContext } from '@reaperdxni/discord-core'
import type { UpdateInput } from '../src/update-policy.ts'
import { createUpdates, restoreUpdates, updateLabel, updateState, type Updates } from '../src/updates.ts'

const draft: UpdateInput = {
  kind: 'Patch notes', title: 'Harvest preview', body: 'New fruit trees', channelId: 'channel-news',
  roleId: 'role-alerts', version: '0.2', sections: [{ heading: 'Fixed', body: 'Pear colors' }],
}
const staff = 'host'
const other = 'editor'

function setup() {
  const context: SelfRoleContext = {
    layout: schema.parse({
      roles: ['Host', 'Player', 'Alerts'],
      categories: [
        { name: 'Public', access: 'standard', text: ['news', 'updates'] },
        { name: 'Private', access: 'private', roles: ['Host'], text: ['staff'] },
      ],
    }),
    permissions: {
      version: 1, everyone: ['ViewChannel', 'ReadMessageHistory', 'SendMessages'],
      roles: [
        { id: 'role-host', permissions: [] }, { id: '@bot', permissions: ['ManageRoles', 'EmbedLinks'] },
        { id: 'role-player', permissions: [] }, { id: 'role-alerts', permissions: [] },
      ],
      members: [
        { id: staff, roleIds: ['role-host'] }, { id: other, roleIds: ['role-host'] },
        { id: 'guest', roleIds: ['role-player'] },
      ],
      overwrites: [],
    },
    administration: { staffRoleIds: ['role-host'] },
    verificationRoleId: 'role-player',
    config: { version: 1, panels: [{
      id: 'news', title: 'News', maxSelections: 1, roles: [{ roleId: 'role-alerts', description: 'News' }],
    }] },
  }
  const clock = { at: 1 }
  const muted = new Set<string>()
  const extensions = { ...parseExtensions(), updates: true }
  const restore = (state: unknown) =>
    restoreUpdates(context, actor => muted.has(actor), () => clock.at, extensions, state)
  return { context, clock, muted, extensions, restore, ...restore({ version: 1, events: [] }) }
}

function scheduled() {
  const session = setup()
  const { service, clock } = session
  const id = service.create(staff, draft)
  clock.at = 2
  service.review(other, id, 1)
  clock.at = 3
  service.schedule(staff, id, 2, 10)
  return { ...session, id }
}

test('templates prefill independent versioned drafts with stable IDs, previews and content-free audit metadata', () => {
  const { service, snapshot, restore } = setup()
  const input = structuredClone(draft)
  assert.equal(service.saveTemplate(staff, 'Seasonal release', input), 1)
  input.sections![0].body = 'Changed by caller'
  const [template] = service.templates(other)
  assert.equal(template.actor, staff)
  assert.deepEqual(template.input, draft)
  const id = service.create(other, template.input)
  assert.equal(id, 1)
  template.input.sections[0].body = 'First day'
  template.input.version = '0.3'
  assert.equal(service.create(staff, template.input), 2)
  assert.deepEqual(service.manage(staff).map(row => row.label), ['UPD-0001', 'UPD-0002'])
  assert.deepEqual(service.preview(other, id), service.preview(other, draft))
  assert.equal(service.preview(other, id).payload.embeds[0].fields?.[0].value, 'Pear colors')
  assert.equal(service.preview(other, 2).payload.embeds[0].footer?.text, '0.3')
  assert.deepEqual(service.audit(staff), [
    { type: 'template', id: 1, actor: staff, at: 1, revision: 1 },
    { type: 'create', id: 1, actor: other, at: 1, revision: 1 },
    { type: 'create', id: 2, actor: staff, at: 1, revision: 1 },
  ])
  const copy = snapshot()
  const resumed = restore(copy)
  copy.events.length = 0
  resumed.snapshot().events.pop()
  resumed.service.manage(other)[0].input.sections.pop()
  resumed.service.history(staff, id)[0].actor = 'guest'
  resumed.service.templates(staff)[0].input.body = 'Changed'
  resumed.service.audit(other).pop()
  assert.deepEqual(resumed.snapshot(), snapshot())
  assert.deepEqual(resumed.service.templates(other)[0].input, draft)
  assert.deepEqual(resumed.service.manage(other)[0].input, draft)
})

test('only explicit review permits immediate publication and final states cannot be reopened', () => {
  const { service, clock, snapshot, restore } = setup()
  const id = service.create(staff, draft)
  assert.equal(service.manage(staff)[0].status, 'Draft')
  assert.throws(() => service.publish(staff, id, 1), /Review/)
  assert.throws(() => service.schedule(staff, id, 1, 10), /Review/)
  service.review(other, id, 1)
  assert.equal(service.manage(staff)[0].status, 'Reviewed')
  assert.throws(() => service.review(staff, id, 2), /only once/)
  clock.at = 2
  service.publish(staff, id, 2)
  const next = restore(snapshot()).service
  const [row] = next.manage(other)
  assert.equal(row.status, 'Published')
  assert.equal(row.reviewedBy, other)
  assert.equal(row.publishedAt, 2)
  assert.equal(row.scheduledAt, null)
  assert.throws(() => next.create(staff, draft), /already exists/)
  assert.throws(() => next.publish(staff, id, 2), /latest/)
  for (const action of ['publish', 'review', 'cancel'] as const) {
    assert.throws(() => next[action](staff, id, 3), /final/)
  }
  assert.throws(() => next.edit(staff, id, 3, draft), /final/)
  assert.throws(() => next.schedule(staff, id, 3, 10), /final/)
  assert.deepEqual(next.history(staff, id), snapshot().events)
})

test('changing content, channel or notification audience invalidates approval and any pending schedule', () => {
  const { service, id, clock, restore, snapshot } = scheduled()
  const revised = { ...draft, channelId: 'channel-updates' }
  service.edit(staff, id, 3, revised)
  const [row] = service.manage(other)
  assert.equal(row.status, 'Draft')
  assert.equal(row.scheduledAt, null)
  assert.equal(row.reviewedAt, null)
  assert.equal(row.reviewedBy, null)
  clock.at = 10
  assert.throws(() => service.publish(staff, id, 3), /latest/)
  assert.throws(() => service.publish(staff, id, 4), /Review/)
  service.review(staff, id, 4)
  service.edit(other, id, 5, { ...revised, version: '0.3' })
  assert.throws(() => service.schedule(staff, id, 6, 11), /Review/)
  service.review(other, id, 6)
  service.edit(staff, id, 7, { ...revised, version: '0.3', roleId: undefined })
  const resumed = restore(JSON.parse(JSON.stringify(snapshot()))).service
  assert.equal(resumed.manage(staff, id)[0].reviewedBy, null)
  assert.throws(() => resumed.publish(staff, id, 8), /Review/)
  const history = resumed.history(other, id)
  assert.deepEqual(history.map(e => e.revision), [1, 2, 3, 4, 5, 6, 7, 8])
  assert.deepEqual(history[0], { type: 'create', id, input: draft, actor: staff, revision: 1, at: 1 })
})

test('schedules require a future time and an explicit due action, including after restart', () => {
  const { service, clock, restore, snapshot } = setup()
  const id = service.create(staff, draft)
  service.review(staff, id, 1)
  for (const at of [-1, 0, 1, 1.5, Infinity, NaN]) {
    assert.throws(() => service.schedule(staff, id, 2, at), SetupError)
  }
  service.schedule(staff, id, 2, 10)
  const before = snapshot()
  clock.at = 9
  assert.throws(() => service.publish(other, id, 3), /not due/)
  assert.throws(() => service.schedule(other, id, 3, 12), /Review/)
  assert.equal(service.manage(staff)[0].due, false)
  assert.deepEqual(snapshot(), before)
  for (const time of [10, 15]) {
    clock.at = time
    const resumed = restore(before)
    assert.equal(resumed.service.manage(staff)[0].status, 'Scheduled')
    assert.equal(resumed.service.manage(staff)[0].due, true)
    assert.deepEqual(resumed.snapshot(), before)
    resumed.service.publish(other, id, 3)
    const published = restore(resumed.snapshot())
    const [row] = published.service.manage(staff)
    assert.equal(row.status, 'Published')
    assert.equal(row.scheduledAt, 10)
    assert.equal(row.publishedAt, time)
    assert.equal(row.due, false)
    assert.throws(() => published.service.publish(staff, id, 3), /latest/)
    assert.throws(() => published.service.publish(staff, id, 4), /final/)
    assert.equal(published.snapshot().events.filter(e => e.type === 'publish').length, 1)
  }
})

test('cancellation remains available for draft, reviewed and scheduled updates after delivery drift', () => {
  const { service, clock, context, restore, snapshot, id } = scheduled()
  const second = service.create(staff, { ...draft, version: '0.3' })
  const third = service.create(staff, { ...draft, version: '0.4' })
  service.review(other, third, 1)
  context.layout.categories[0].channels.shift()
  service.cancel(staff, id, 3)
  service.cancel(staff, second, 1)
  service.cancel(staff, third, 2)
  clock.at = 10
  const resumed = restore(snapshot()).service
  for (const item of resumed.manage(staff)) {
    assert.equal(item.status, 'Cancelled')
    assert.equal(item.due, false)
    for (const method of ['cancel', 'review', 'publish'] as const) {
      assert.throws(() => resumed[method](staff, item.id, item.revision), /final/)
    }
    assert.throws(() => resumed.edit(staff, item.id, item.revision, draft), /final/)
    assert.throws(() => resumed.schedule(staff, item.id, item.revision, 20), /final/)
  }
})

test('stale and duplicate requests, invalid content, destinations, role references and clocks leave history unchanged', () => {
  const { service, snapshot, clock, id } = scheduled()
  service.saveTemplate(staff, 'Release', draft)
  const second = service.create(staff, { ...draft, version: '0.3' })
  const before = snapshot()
  assert.throws(() => service.saveTemplate(staff, ' RELEASE ', draft), /already exists/)
  for (const name of ['', '@everyone', 'line\nbreak', 'a'.repeat(81)]) {
    assert.throws(() => service.saveTemplate(staff, name, draft), SetupError)
  }
  assert.throws(() => service.create(staff, { ...draft, title: ' Harvest preview ' }), /already exists/)
  assert.throws(() => service.create(staff, { ...draft, roleId: undefined }), /already exists/)
  assert.throws(() => service.edit(staff, second, 1, draft), /already exists/)
  assert.throws(() => service.edit(staff, id, 3, draft), /unchanged/)
  for (const patch of [
    { title: '' }, { body: '@everyone' }, { version: '<@1>' }, { sections: [{ heading: 'Feature', body: '<@&1>' }] },
    { channelId: 'channel-staff' }, { channelId: 'missing' }, { roleId: 'role-host' }, { roleId: 'missing' },
    { staff: true }, { approved: true },
  ]) {
    const input = { ...draft, title: 'Other title', ...patch }
    assert.throws(() => service.create(staff, input), SetupError)
    assert.throws(() => service.edit(staff, id, 3, input), SetupError)
    assert.throws(() => service.saveTemplate(staff, 'Other', input), SetupError)
  }
  for (const revision of [0, 1, 2, 4, NaN, 3.5]) {
    for (const method of ['cancel', 'review', 'publish'] as const) {
      assert.throws(() => service[method](staff, id, revision), /latest/)
    }
    assert.throws(() => service.schedule(staff, id, revision, 12), /latest/)
    assert.throws(() => service.edit(staff, id, revision, draft), /latest/)
  }
  for (const value of [-1, 0, NaN, 1.5, Infinity]) {
    assert.throws(() => service.manage(staff, value), /unavailable/)
    assert.throws(() => updateLabel(value), /unavailable/)
  }
  for (const value of [-1, 0, NaN, 1.5, Infinity]) {
    clock.at = value
    assert.throws(() => service.cancel(staff, id, 3), /clock/)
  }
  assert.deepEqual(snapshot(), before)
})

function writeActions(service: Updates, actor: string) {
  return [
    () => service.create(actor, draft),
    () => service.saveTemplate(actor, 'Template', draft),
    () => service.preview(actor, draft),
    () => service.edit(actor, 1, 3, draft),
    () => service.review(actor, 1, 3),
    () => service.schedule(actor, 1, 3, 10),
    () => service.publish(actor, 1, 3),
    () => service.cancel(actor, 1, 3),
  ]
}

test('current staff identity, roles and timeouts gate every action and every private read', () => {
  const { service, muted, context, snapshot } = scheduled()
  const before = snapshot()
  function denied(actor: string, reason: RegExp) {
    for (const action of [
      ...writeActions(service, actor), () => service.templates(actor), () => service.manage(actor),
      () => service.preview(actor, 1), () => service.history(actor, 1), () => service.audit(actor),
    ]) assert.throws(action, reason)
  }
  for (const actor of ['guest', 'unknown', 'bot']) denied(actor, /staff/)
  muted.add(other)
  denied(other, /timeout/)
  context.permissions.members[0].timedOut = true
  denied(staff, /timeout/)
  context.permissions.members[0].timedOut = false
  context.permissions.members.push({ id: staff, roleIds: [] })
  denied(staff, /staff/)
  context.permissions.members.pop()
  context.permissions.members[0].roleIds = []
  denied(staff, /staff/)
  context.permissions.members[0].roleIds = ['role-host']
  context.administration.staffRoleIds = []
  denied(staff, /staff/)
  assert.deepEqual(snapshot(), before)
})

test('disabled and default-off updates allow only authorized reads of existing data, including after restore', () => {
  const { service, snapshot, context, extensions, restore } = scheduled()
  service.saveTemplate(staff, 'Template', draft)
  const before = snapshot()
  extensions.updates = false
  const resumed = restore(before)
  for (const current of [service, resumed.service]) {
    assert.equal(current.manage(staff)[0].status, 'Scheduled')
    assert.deepEqual(current.templates(other)[0].input, draft)
    assert.deepEqual(current.history(other, 1), before.events.slice(0, 3))
    assert.equal(current.preview(staff, 1).delivery.canPost, true)
    assert.equal(current.audit(other).length, 4)
    assert.throws(() => current.manage('guest'), /staff/)
    for (const action of writeActions(current, staff)) assert.throws(action, ModuleDisabled)
  }
  const off = createUpdates(context, () => false, () => 1)
  assert.throws(() => off.create(staff, draft), ModuleDisabled)
  assert.deepEqual(snapshot(), before)
  assert.deepEqual(resumed.snapshot(), before)
})

test('bot grants are checked at review, scheduling and publication while blocked drafts keep diagnostics', () => {
  const { service, snapshot, context } = setup()
  const block = () => context.permissions.overwrites.push({
    channelId: draft.channelId, memberId: 'bot', allow: [], deny: ['SendMessages'],
  })
  block()
  const id = service.create(staff, draft)
  assert.equal(service.preview(other, id).delivery.canPost, false)
  assert.throws(() => service.review(other, id, 1), /SendMessages/)
  context.permissions.overwrites.pop()
  service.review(other, id, 1)
  const before = snapshot()
  block()
  assert.throws(() => service.schedule(other, id, 2, 10), /SendMessages/)
  assert.throws(() => service.publish(staff, id, 2), /SendMessages/)
  assert.deepEqual(snapshot(), before)
})

test('permission loss or unsafe roles block due publication on both sides of a restart without losing history', () => {
  const { service, clock, context, snapshot, restore, id } = scheduled()
  const before = snapshot()
  clock.at = 10
  context.permissions.roles[1].permissions = ['ManageRoles']
  const restart = restore(before)
  for (const current of [service, restart.service]) {
    assert.throws(() => current.publish(staff, id, 3), /EmbedLinks/)
  }
  context.permissions.roles[1].permissions.push('EmbedLinks')
  context.permissions.roles[3].managed = true
  assert.throws(() => restart.service.publish(staff, id, 3), /NotificationRole/)
  assert.deepEqual(restart.snapshot(), before)
  assert.deepEqual(snapshot(), before)
  context.permissions.roles[3].managed = false
  restart.service.publish(staff, id, 3)
  context.permissions.members.shift()
  context.layout.categories[0].channels.shift()
  const past = restore(restart.snapshot()).service
  assert.equal(past.manage(other)[0].status, 'Published')
  assert.equal(past.history(other, id).at(-1)?.actor, staff)
  assert.throws(() => past.history(staff, id), /staff/)
})

test('replay rejects malformed events, unsafe input, skipped reviews, early or repeated publication and stale schedules', () => {
  const { service, clock, snapshot, restore, id } = scheduled()
  clock.at = 10
  service.publish(staff, id, 3)
  service.saveTemplate(staff, 'Release', draft)
  service.create(staff, { ...draft, title: 'Second update' })
  assert.ok(updateState.safeParse(snapshot()).success)
  const invalid = { message: 'Invalid update history.' }
  const reject = (index: number, patch: object) => {
    const state = snapshot()
    Object.assign(state.events[index], patch)
    assert.throws(() => restore(state), invalid)
  }
  reject(0, { id: 2 })
  reject(0, { revision: 2 })
  reject(0, { actor: 'bot' })
  reject(0, { private: 'private' })
  reject(0, { input: { ...draft, body: '@everyone' } })
  reject(1, { at: 0 })
  reject(1, { type: 'publish' })
  reject(1, { type: 'cancel' })
  reject(1, { type: 'edit', input: { ...draft, version: '0.4' } })
  reject(2, { revision: 2 })
  reject(2, { scheduledAt: 3 })
  reject(3, { at: 9 })
  reject(4, { name: '@here' })
  reject(4, { revision: 2 })
  reject(5, { input: draft })
  reject(5, { at: 9 })
  const repeated = snapshot()
  repeated.events.push({ type: 'publish', actor: staff, id, revision: 5, at: 10 })
  assert.throws(() => restore(repeated), invalid)
  const stale = snapshot()
  stale.events.splice(3, 1, { type: 'edit', actor: staff, id, revision: 4, at: 10, input: { ...draft, sections: [] } },
    { type: 'publish', actor: staff, id, revision: 5, at: 10 })
  assert.throws(() => restore(stale), invalid)
  assert.throws(() => restore({ ...snapshot(), version: 2 }), invalid)
  assert.throws(() => restore({ ...snapshot(), extra: true }), invalid)
})

test('render-equivalent text cannot bypass publication deduplication', () => {
  const { service } = setup()
  const id = service.create(staff, { ...draft, body: 'Price < $5' })
  service.review(staff, id, 1)
  service.publish(staff, id, 2)
  assert.throws(() => service.create(staff, { ...draft, body: 'Price ＜ $5' }), /already exists/)
})
