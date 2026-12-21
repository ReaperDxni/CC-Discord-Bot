import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PermissionFlagsBits as P } from 'discord-api-types/v10'
import { type BotConfig, activeBotModuleIds } from '../src/bot.ts'
import type { Bindings } from '../src/observation.ts'
import { evaluateReadiness, parseReadinessReport, serializeReadinessReport,
  type ReadinessRequirement, type ReadinessSource } from '@reaperdxni/discord-core/readiness'
import { schema } from '../src/schema.ts'

const [guildId, botId, primary, secondary, staff, player, chat] =
  Array.from({ length: 7 }, (_, i) => '12345678901234567' + i)
const config = schema.parse({ version: 1, server: { name: 'Draft', description: '' },
  roles: ['staff', 'player'].map(id => ({ id, name: id })), categories: [{
    id: 'public', name: 'Public', access: 'standard', roles: [],
    channels: [{ id: 'chat', name: 'chat', type: 'text' }],
  }] })

function fixture() {
  const bot: BotConfig = { version: 1, modules: {
    welcome: true, verification: true, moderation: true, events: false, polls: true, playtesting: true, tickets: true,
  } }
  const bindings: Bindings = { version: 1, kind: 'discord-bindings', guildId, links: [
    { resourceId: 'staff', discordId: staff }, { resourceId: 'player', discordId: player },
    { resourceId: 'chat', discordId: chat },
  ] }
  const roles = [
    { id: guildId, position: 0, permissions: String(P.ViewChannel), managed: false },
    { id: primary, position: 3, permissions: String(P.SendMessages | P.ManageRoles), managed: true },
    { id: secondary, position: 1, permissions: String(P.EmbedLinks | P.ModerateMembers | (1n << 55n)), managed: false },
    { id: staff, position: 4, permissions: '0', managed: false },
    { id: player, position: 2, permissions: '0', managed: false },
  ]
  const source: ReadinessSource = {
    roles, bot: { id: botId, username: 'Sample', roleIds: [primary, secondary] },
    observation: {
      version: 1, kind: 'discord-observation', guildId, name: 'Sample server',
      capturedAt: '2026-01-01T10:00:00Z', approximateMembers: 120,
      state: {
        guild: 'offline-guild', bot: 'offline-bot',
        roles: roles.slice(1).map(({ id, managed }) => ({ id, managed, name: 'Private role' })),
        channels: [{ id: chat, name: 'chat', type: 0, permission_overwrites: [], settings: { topic: 'Private topic' } }],
      },
    },
  }
  const requirements: ReadinessRequirement[] = [
    { moduleId: 'welcome', resourceId: 'chat', kind: 'channel', permissions: ['SendMessages', 'EmbedLinks'] },
    { moduleId: 'verification', resourceId: 'player', kind: 'assignRole' },
  ]
  function run() {
    return evaluateReadiness(config, bot, { staffRoleIds: ['staff'], testerRoleId: 'player' }, bindings, source, requirements)
  }
  return { run, source, bindings, roles, requirements, rules: source.observation.state.channels[0].permission_overwrites! }
}

test('reports six active modules without assuming destinations or treating staff roles as assignable', () => {
  const { run, source } = fixture()
  const result = run()
  assert.equal(result.guildId, guildId)
  assert.deepEqual(result.bot, { id: botId, username: 'Sample' })
  assert.equal(result.capturedAt, source.observation.capturedAt)
  assert.deepEqual(result.modules.map(m => m.id), activeBotModuleIds)
  assert.deepEqual(result.modules.map(m => m.status),
    ['ready', 'ready', 'unverified', 'ready', 'disabled', 'unverified'])
  assert.deepEqual(result.modules[4].checks, [])
})

test('applies everyone, aggregated role denies then allows, and finally the aliased bot overwrite', () => {
  const { rules, run } = fixture()
  rules.push(
    { type: 1, id: 'member-1', allow: '0', deny: String(P.ViewChannel) },
    { type: 0, id: secondary, allow: String(P.SendMessages), deny: '0' },
    { type: 0, id: primary, allow: '0', deny: String(P.SendMessages) },
    { type: 0, id: 'offline-guild', allow: '0', deny: String(P.SendMessages | P.ViewChannel) },
  )
  assert.equal(run().modules[0].checks[0].code, 'missingPermission')
  rules.unshift({ type: 1, id: 'offline-bot', allow: String(P.ViewChannel), deny: String(P.EmbedLinks) })
  assert.deepEqual(run().modules[0].checks.map(c => c.code), ['passed', 'passed', 'missingPermission'])
  rules[0].deny = '0'
  assert.equal(run().modules[0].status, 'ready')
})

test('requires guild grants, and even an administrator cannot assign equal or higher roles', () => {
  const { roles, run, rules } = fixture()
  roles[1].permissions = roles[2].permissions = '0'
  const result = run()
  for (const [index, flag] of [[1, 'ManageRoles'], [3, 'ModerateMembers']] as const) {
    assert.ok(result.modules[index].checks.some(c => c.requirement === flag && c.code === 'missingPermission'))
  }
  roles[1].permissions = String(P.Administrator)
  rules.push({ type: 1, id: 'offline-bot', allow: '0', deny: String(P.ViewChannel) })
  assert.equal(run().modules[0].status, 'ready')
  for (const position of [3, 5]) {
    roles[4].position = position
    assert.equal(run().modules[1].checks.at(-1)?.code, 'hierarchy')
    assert.equal(run().modules[1].status, 'blocked')
  }
})

test('never resolves by name and flags invalid links on the affected target', () => {
  const { run, bindings } = fixture()
  bindings.links.pop()
  assert.equal(run().modules[0].checks[0].code, 'missingBinding')
  for (const [discordId, code] of [
    [primary, 'managedRole'], [secondary, 'incompatibleBinding'], [staff, 'duplicateBinding'], [botId, 'staleBinding'],
  ]) {
    bindings.links.push({ resourceId: 'chat', discordId })
    assert.ok(run().bindingBlockers.some(row => row.target === 'chat' && row.code === code))
    assert.equal(run().modules[0].status, 'blocked')
    bindings.links.pop()
  }
  bindings.guildId = botId
  assert.equal(run().modules[0].checks[0].code, 'wrongGuild')
})

test('parent permissions do not prove thread access', () => {
  const { run, requirements, roles } = fixture()
  requirements.push({ moduleId: 'tickets', resourceId: 'chat', kind: 'channel', permissions: ['SendMessagesInThreads'] })
  assert.equal(run().modules[2].status, 'blocked')
  roles[1].permissions = String(P.SendMessagesInThreads)
  assert.equal(run().modules[2].status, 'unverified')
})

test('report round trips without raw capture data and rejects forged or malformed fields', () => {
  const { run, source } = fixture()
  const result = run()
  const text = serializeReadinessReport(result)
  assert.deepEqual(parseReadinessReport(text), result)
  for (const token of ['Private', 'roleIds', 'approximateMembers', 'permission_overwrites', primary]) {
    assert.ok(!text.includes(token))
  }
  for (const invalid of [
    text.replace('"version": 1', '"version": 2'), text.replace('"version": 1', '"version": 1, "version": 1'),
    text.replace('"welcome"', '"polls"'), text.replace('"ready"', '"blocked"'),
    text.replace('"remediation": ""', '"remediation": "Private"'),
    JSON.stringify({ ...result, source }), JSON.stringify({ ...result, bot: source.bot }),
  ]) assert.throws(() => parseReadinessReport(invalid), /Duplicate JSON key|valid version 1/)
  source.roles[1].permissions = 'invalid'
  assert.throws(run, /bot role data/)
})

test('binding blockers cannot coexist with successful module or draft destinations', () => {
  const { run, bindings, requirements } = fixture()
  const welcome = run()
  bindings.links[2].discordId = botId
  const stale = run()
  assert.equal(stale.bindingBlockers[0].code, 'staleBinding')
  assert.deepEqual(parseReadinessReport(serializeReadinessReport(stale)), stale)
  welcome.bindingBlockers = stale.bindingBlockers
  const draft = structuredClone(stale)
  draft.drafts.push({ id: 'notice', status: 'ready', checks: welcome.modules[0].checks })
  for (const invalid of [welcome, draft]) {
    assert.throws(() => serializeReadinessReport(invalid), /valid version 1/)
    assert.throws(() => parseReadinessReport(JSON.stringify(invalid)), /valid version 1/)
  }
  requirements.length = 0
  bindings.links[1].discordId = primary
  const unresolved = run()
  assert.equal(unresolved.modules[1].status, 'unverified')
  assert.ok(unresolved.modules.every(item => item.id !== 'playtesting'))
  assert.deepEqual(parseReadinessReport(serializeReadinessReport(unresolved)), unresolved)
})

test('enabled modules require complete permission pairs on each target', () => {
  const { run, roles } = fixture()
  roles[4].position = 5
  const result = run()
  assert.equal(result.modules[1].status, 'blocked')
  for (const [index, flag] of [[1, 'RoleHierarchy'], [1, 'ManageRoles'], [0, 'ViewChannel'],
    [0, 'SendMessages'], [2, 'ReadMessageHistory']] as const) {
    const invalid = structuredClone(result)
    const item = invalid.modules[index]
    item.checks = item.checks.filter(row => row.requirement !== flag)
    if (flag === 'RoleHierarchy') item.status = 'ready'
    assert.throws(() => serializeReadinessReport(invalid), /valid version 1/)
    assert.throws(() => parseReadinessReport(JSON.stringify(invalid)), /valid version 1/)
  }
  result.modules[1].checks[1].target = 'other'
  assert.throws(() => serializeReadinessReport(result), /valid version 1/)
})

test('ready verification requires history and sending on the rules channel alongside role assignment', () => {
  const { run, requirements, roles } = fixture()
  requirements.push({ moduleId: 'verification', resourceId: 'chat', kind: 'channel',
    permissions: ['ReadMessageHistory', 'SendMessages'] })
  roles[1].permissions = String(P.SendMessages | P.ManageRoles | P.ReadMessageHistory)
  const result = run()
  const verification = result.modules[1]
  assert.equal(verification.status, 'ready')
  assert.ok(verification.checks.some(row => row.target === 'player' && row.requirement === 'RoleHierarchy'))
  // A second complete channel cannot supply a missing permission for chat.
  const second = verification.checks.filter(row => row.target === 'chat').map(row => ({ ...row, target: 'rules' }))
  verification.checks.push(...second)
  assert.deepEqual(parseReadinessReport(serializeReadinessReport(result)), result)

  for (const flag of ['ReadMessageHistory', 'SendMessages']) {
    const invalid = structuredClone(result)
    const item = invalid.modules[1]
    item.checks = item.checks.filter(row => row.target !== 'chat' || row.requirement !== flag)
    assert.equal(item.checks.length, verification.checks.length - 1)
    assert.throws(() => serializeReadinessReport(invalid), /valid version 1/)
    assert.throws(() => parseReadinessReport(JSON.stringify(invalid)), /valid version 1/)
  }
})

test('channel permissions can differ but binding availability must agree across modules and drafts', () => {
  const { run, requirements, bindings } = fixture()
  requirements.push({ moduleId: 'verification', resourceId: 'chat', kind: 'channel',
    permissions: ['ReadMessageHistory', 'SendMessages'] })
  const denied = run()
  const verification = denied.modules[1]
  assert.equal(verification.status, 'blocked')
  assert.deepEqual(verification.checks.filter(row => row.target === 'chat').map(row => row.code),
    ['passed', 'missingPermission', 'passed'])
  assert.deepEqual(parseReadinessReport(serializeReadinessReport(denied)), denied)

  bindings.links = bindings.links.filter(link => link.resourceId !== 'chat')
  const missing = run()
  const history = missing.modules[1].checks.find(row => row.requirement === 'ReadMessageHistory')!
  assert.equal(history.code, 'missingBinding')
  assert.deepEqual(parseReadinessReport(serializeReadinessReport(missing)), missing)

  // Only verification checks history. No other module repeats this permission for chat.
  const mixed = structuredClone(denied)
  mixed.modules[1].checks = verification.checks.map(row => row.requirement === 'ReadMessageHistory' ? history : row)
  const conflictingDraft = structuredClone(denied)
  conflictingDraft.drafts.push({ id: 'notice', status: 'blocked', checks: missing.modules[0].checks })
  for (const invalid of [mixed, conflictingDraft]) {
    assert.throws(() => serializeReadinessReport(invalid), /valid version 1/)
    assert.throws(() => parseReadinessReport(JSON.stringify(invalid)), /valid version 1/)
  }
})

test('one target cannot represent both a role and a channel across modules and drafts', () => {
  const { run } = fixture()
  const report = run()
  const channel = report.modules[0].checks
  for (const role of ['player', 'staff']) {
    const checks = channel.map(row => ({ ...row, target: role }))
    const mixedModule = structuredClone(report)
    mixedModule.modules[0].checks = checks
    const mixedDraft = structuredClone(report)
    mixedDraft.drafts.push({ id: 'notice', status: 'ready', checks })
    for (const invalid of [mixedModule, mixedDraft]) {
      assert.throws(() => parseReadinessReport(JSON.stringify(invalid)), /valid version 1/)
      assert.throws(() => serializeReadinessReport(invalid), /valid version 1/)
    }
  }

  // Unverified module placeholders are not resource IDs.
  for (const row of report.modules[1].checks) row.target = 'tickets'
  assert.deepEqual(parseReadinessReport(serializeReadinessReport(report)), report)
})

test('a missing staff binding conflicts with a resolved resource in another module or draft', () => {
  const { run, bindings } = fixture()
  const report = run()
  const moderation = report.modules.find(item => item.id === 'moderation')!
  const staffCheck = moderation.checks.find(row => row.requirement === 'StaffRole')!
  staffCheck.code = 'missingBinding'
  staffCheck.remediation = 'Review and bind this resource to a Discord ID.'
  moderation.status = 'blocked'
  report.drafts.push({ id: 'notice', status: 'ready',
    checks: report.modules[0].checks.map(row => ({ ...row, target: 'draft-channel' })) })
  staffCheck.target = 'unbound'
  assert.deepEqual(parseReadinessReport(serializeReadinessReport(report)), report)
  for (const target of ['chat', 'draft-channel', 'player']) {
    staffCheck.target = target
    assert.throws(() => parseReadinessReport(JSON.stringify(report)), /valid version 1/, target)
    assert.throws(() => serializeReadinessReport(report), /valid version 1/, target)
  }

  // ManageRoles is a guild grant independent of the target role's binding.
  bindings.links = bindings.links.filter(link => link.resourceId !== 'player')
  const missingRole = run()
  assert.deepEqual(missingRole.modules[1].checks.map(row => row.code), ['passed', 'missingBinding'])
  assert.deepEqual(parseReadinessReport(serializeReadinessReport(missingRole)), missingRole)
})

test('legacy captures validate the seventh module before any presentation filtering', () => {
  const snapshot = fixture().run()
  const staff = snapshot.modules[3].checks.filter(row => row.requirement === 'StaffRole')
  const assignment = snapshot.modules[1].checks
  snapshot.modules.push({ id: 'playtesting', enabled: true, status: 'ready', checks: [...staff, ...assignment] })
  assert.deepEqual(parseReadinessReport(serializeReadinessReport(snapshot)), snapshot)
  for (const checks of [assignment, staff, [...staff, assignment[0]]]) {
    const invalid = structuredClone(snapshot)
    invalid.modules[6].checks = checks
    assert.throws(() => parseReadinessReport(JSON.stringify(invalid)), /valid version 1/)
  }
  for (const index of [0, 3, 5]) {
    const partial = structuredClone(snapshot)
    partial.modules.splice(index, 1)
    assert.throws(() => parseReadinessReport(JSON.stringify(partial)), /valid version 1/)
  }
})
