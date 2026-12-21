import assert from 'node:assert/strict'
import { test } from 'node:test'
import { activeBotModuleIds, type BotConfig } from '@reaperdxni/discord-core'
import { checkBotDependencies, inspectBotDependencies } from '../src/bot.ts'
import { createMessageSession } from '../src/messages.ts'

const config: BotConfig = {
  version: 1,
  modules: { welcome: true, verification: true, tickets: true, moderation: true, events: true, polls: true, playtesting: true },
}
const administration = { staffRoleIds: ['host'] }
const community = {
  version: 1, welcome: { channelId: 'start', template: 'Private draft' },
  verification: { rulesChannelId: 'start', roleId: 'guest' },
}
const files = {
  server: JSON.stringify({
    version: 1, server: { name: 'Workshop', description: '' },
    roles: [{ id: 'host', name: 'Host' }, { id: 'guest', name: 'Guest' }],
    categories: [{
      id: 'public', name: 'Public', access: 'standard', roles: [],
      channels: [{ id: 'start', name: 'start', type: 'text' }],
    }],
  }),
  community: JSON.stringify(community),
  permissions: JSON.stringify({
    version: 1, everyone: ['ViewChannel', 'ReadMessageHistory'],
    roles: [{ id: 'host', permissions: [] }, { id: '@bot', permissions: ['ManageRoles'] }, { id: 'guest', permissions: [] }],
    members: [{ id: 'moderator', roleIds: ['host'] }, { id: 'reader', roleIds: [] }], overwrites: [],
  }),
}

test('inspection returns a safe module report without private community settings', () => {
  const report = inspectBotDependencies(config, administration, files)
  const { diagnostics, warnings, moduleStatuses } = report
  assert.deepEqual(diagnostics, [{ ...warnings[0], severity: 'warning', moduleIds: ['welcome'] }])
  assert.deepEqual(moduleStatuses[0], { id: 'welcome', enabled: true, readiness: 'warning', diagnostics })
  assert.deepEqual(warnings.map(row => row.code), ['WELCOME_SEND_BLOCKED'])
  assert.deepEqual(Object.keys(warnings[0]).sort(), ['code', 'message', 'recommendation', 'target'])
  assert.deepEqual(checkBotDependencies(config, administration, files), warnings)
  assert.doesNotMatch(JSON.stringify(report), /Private draft/)
})

test('missing files and malformed optional files report independent errors without cascading reference failures', () => {
  const broken = { server: undefined, community: undefined, permissions: 'untrusted', threads: '{}', messages: '{}' }
  const { diagnostics, warnings } = inspectBotDependencies(config, administration, broken)
  assert.deepEqual(warnings, [])
  assert.deepEqual(diagnostics.map(item => item.target), Object.keys(broken).map(name => 'config/' + name + '.json'))
  assert.deepEqual(diagnostics[0].moduleIds, activeBotModuleIds)
  assert.deepEqual(diagnostics[1].moduleIds, ['welcome', 'verification'])
  assert.deepEqual(diagnostics[2].moduleIds, activeBotModuleIds)
  assert.ok(diagnostics.every(item => item.severity === 'error' && item.recommendation.length && item.code && item.message))
  assert.doesNotMatch(JSON.stringify(diagnostics), /untrusted|Error:|stack/)
  assert.throws(() => checkBotDependencies(config, administration, broken), /Missing config\/server.json/)
})

test('only stale staff roles block active exercises', () => {
  const stale = { staffRoleIds: ['removed'], testerRoleId: 'former' }
  const { diagnostics } = inspectBotDependencies(config, stale, files)
  assert.deepEqual(diagnostics.filter(item => item.severity === 'error').map(item => [item.target, item.moduleIds]), [
    ['administration.staffRoleIds', ['tickets', 'moderation', 'events', 'polls']],
  ])
  assert.throws(() => checkBotDependencies(config, stale, files), /administration.staffRoleIds/)
})

test('disabled verification permits an absent rule but still validates saved settings', () => {
  const disabled = { ...config, modules: { ...config.modules, verification: false } }
  const absent = { ...files, community: JSON.stringify({ ...community, verification: undefined }) }
  const { diagnostics } = inspectBotDependencies(config, administration, absent)
  assert.deepEqual(diagnostics.map(item => item.moduleIds), [['verification'], ['welcome']])
  assert.match(diagnostics[0].recommendation, /rulesChannelId/)
  assert.throws(() => checkBotDependencies(config, administration, absent), /Add a verification rule/)
  assert.deepEqual(inspectBotDependencies(disabled, administration, absent).moduleStatuses[1].diagnostics, [])
  for (const roleId of ['host', 'removed']) {
    const verification = { ...community.verification, roleId }
    const invalid = { ...files, community: JSON.stringify({ ...community, verification }) }
    const result = inspectBotDependencies(disabled, administration, invalid)
    assert.deepEqual(result.diagnostics.map(item => item.moduleIds), [['verification'], ['welcome']])
  }
})

test('invalid onboarding references stay separate and private while the wrapper preserves its first error', () => {
  const invalid = { ...files, community: JSON.stringify({
    ...community, welcome: { ...community.welcome, template: 'Private draft {channel:untrusted}' },
    verification: { ...community.verification, rulesChannelId: 'untrusted' },
  }) }
  const { diagnostics, warnings } = inspectBotDependencies(config, administration, invalid)
  assert.deepEqual(diagnostics.map(item => item.moduleIds), [['verification'], ['welcome']])
  assert.deepEqual(warnings, [])
  assert.doesNotMatch(JSON.stringify(diagnostics), /untrusted|Private draft|Error:/)
  assert.throws(() => checkBotDependencies(config, administration, invalid),
    /Check the welcome template, channels and verification role in config\/community.json./)
})

test('a broken verification role does not inherit warnings for a shared welcome channel', () => {
  const invalid = { ...files,
    community: JSON.stringify({ ...community, verification: { ...community.verification, roleId: 'removed' } }),
    permissions: JSON.stringify({ ...JSON.parse(files.permissions), everyone: ['ViewChannel'] }),
  }
  const { moduleStatuses: [welcome, verification] } = inspectBotDependencies(config, administration, invalid)
  assert.ok(welcome.diagnostics.some(row => row.code === 'ONBOARDING_CHANNEL_UNAVAILABLE'))
  assert.deepEqual(verification.diagnostics.map(row => row.code), ['VERIFICATION_REFERENCE_INVALID'])
})

test('incomplete verification reports the field and still evaluates welcome delivery', () => {
  for (const field of ['roleId', 'rulesChannelId'] as const) {
    for (const value of [undefined, 'untrusted input']) {
      const verification = { ...community.verification, [field]: value }
      const invalid = { ...files, community: JSON.stringify({ ...community, verification }) }
      const report = inspectBotDependencies(config, administration, invalid)
      const [welcome, rules] = report.moduleStatuses
      assert.equal(welcome.readiness, 'warning')
      assert.deepEqual(welcome.diagnostics.map(item => item.code), ['WELCOME_SEND_BLOCKED'])
      assert.equal(rules.readiness, 'blocked')
      assert.deepEqual(rules.diagnostics.map(item => item.code), ['VERIFICATION_INVALID'])
      assert.ok(rules.diagnostics[0].recommendation.includes('verification.' + field))
      assert.doesNotMatch(JSON.stringify(report), /Private draft|untrusted input|duplicate keys/)
      assert.throws(() => checkBotDependencies(config, administration, invalid), /verification rule/)
    }
  }
})

test('retain valid draft warnings across unrelated errors and filter only invalid drafts', () => {
  const layout = JSON.parse(files.server)
  layout.categories[0].channels.push({ id: 'updates', name: 'updates', type: 'text' })
  const draft = { id: 'news', label: 'News', templateId: 'news', channelId: 'updates' }
  const catalog = {
    version: 1, templates: [{ id: 'news', content: 'Private draft' }], messages: [draft],
  }
  const inspect = (stale: boolean) => inspectBotDependencies(config,
    stale ? { ...administration, testerRoleId: 'removed' } : administration,
    { ...files, server: JSON.stringify(layout), messages: JSON.stringify(catalog) })
  const baseline = inspect(false)
  const stale = inspect(true)
  assert.ok(baseline.warnings.some(item => item.code === 'MESSAGE_SEND_BLOCKED' && item.target === 'news'))
  assert.equal(stale.configurationError, undefined)
  assert.deepEqual(stale.warnings, baseline.warnings)
  catalog.templates.push({ id: 'invalid', content: '{channel:removed}' })
  catalog.messages.push({ ...draft, id: 'broken', templateId: 'invalid' }, { ...draft, id: 'gone', channelId: 'removed' })
  const mixed = inspect(false)
  assert.equal(mixed.configurationError?.code, 'MESSAGE_PREVIEW_INVALID')
  assert.deepEqual(mixed.warnings, baseline.warnings)
  assert.doesNotMatch(JSON.stringify(mixed), /Private draft|channel:removed/)
})

test('broken welcome substitutions only block welcome and retain independent checks', () => {
  const permissions = JSON.parse(files.permissions)
  permissions.roles[1].permissions = []
  const draft = { id: 'news', label: 'News', templateId: 'news', channelId: 'start' }
  const catalog = {
    version: 1, templates: [{ id: 'hello', content: '{welcome}' }, { id: 'news', content: 'Private draft' }],
    messages: [{ ...draft, id: 'hello', templateId: 'hello' }, draft],
  }
  for (const template of ['Private draft {untrusted}', 'Private draft {channel:untrusted}']) {
    const broken = {
      ...files, permissions: JSON.stringify(permissions), messages: JSON.stringify(catalog),
      community: JSON.stringify({ ...community, welcome: { ...community.welcome, template } }),
    }
    for (const enabled of [true, false]) {
      const switches = { ...config, modules: { ...config.modules, welcome: enabled } }
      const report = inspectBotDependencies(switches, administration, broken)
      const [welcome, verification, ...others] = report.moduleStatuses
      assert.equal(welcome.readiness, enabled ? 'blocked' : 'disabled')
      assert.deepEqual(report.configurationError?.moduleIds, ['welcome'])
      assert.deepEqual(verification.diagnostics.map(item => item.code), ['VERIFICATION_ASSIGNMENT_BLOCKED'])
      assert.ok(others.every(item => item.readiness === 'ready'))
      assert.deepEqual(report.warnings.filter(item => item.code === 'MESSAGE_SEND_BLOCKED').map(item => item.target), ['news'])
      assert.doesNotMatch(JSON.stringify(report), /untrusted|Private draft|Error:|stack/)
      assert.throws(() => checkBotDependencies(switches, administration, broken))
    }
    const mixed = inspectBotDependencies(config, administration, {
      ...broken, messages: broken.messages.replace('Private draft', '{channel:removed}'),
    })
    assert.ok(mixed.diagnostics.some(item => item.code === 'MESSAGE_PREVIEW_INVALID'))
  }
})

test('unsafe draft destination names fail both readiness and message sessions', () => {
  const layout = JSON.parse(files.server)
  layout.categories[0].channels.push({ id: 'news', name: 'news\u202eunsafe', type: 'text' })
  const catalog = {
    version: 1 as const, templates: [{ id: 'news', content: 'Private draft' }],
    messages: [{ id: 'news', label: 'News', templateId: 'news', channelId: 'news' }],
  }
  const broken = { ...files, server: JSON.stringify(layout), messages: JSON.stringify(catalog) }
  assert.throws(() => createMessageSession({ layout, community: JSON.parse(files.community),
    fixture: JSON.parse(files.permissions), threads: [], catalog }), /Invalid characters/)
  const report = inspectBotDependencies(config, administration, broken)
  assert.equal(report.configurationError?.code, 'MESSAGE_PREVIEW_INVALID')
  assert.deepEqual(report.warnings.map(item => item.code), ['WELCOME_SEND_BLOCKED'])
  assert.doesNotMatch(JSON.stringify(report), /unsafe|Private draft|Error:/)
  assert.throws(() => checkBotDependencies(config, administration, broken), /messages.json/)
})
