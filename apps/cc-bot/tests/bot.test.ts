import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { parseExtensions, activeBotModuleIds, type BotModuleStatus } from '@reaperdxni/discord-core'
import { offlineCommand, offlineProject } from './offline-project.ts'
import { botCommand, loadBot, loadBotRuntime } from '../src/bot.ts'

const marker = { autoLink: true, botManagement: true, administration: { staffRoleIds: ['host'] } }
const bot = {
  version: 1,
  modules: { welcome: true, verification: true, tickets: false, moderation: true, events: true, polls: true, playtesting: true },
}
const layout = {
  version: 1, server: { name: 'Workshop', description: '' },
  roles: [{ id: 'host', name: 'Host' }, { id: 'guest', name: 'Guest' }],
  categories: [{
    id: 'public', name: 'Public', access: 'standard', roles: [],
    channels: [{ id: 'start', name: 'start', type: 'text' }],
  }],
}
const community = {
  version: 1, welcome: { channelId: 'start', template: 'Private draft' },
  verification: { rulesChannelId: 'start', roleId: 'guest' },
}
const permissions = {
  version: 1, everyone: ['ViewChannel', 'ReadMessageHistory'],
  roles: [{ id: 'host', permissions: [] }, { id: '@bot', permissions: ['ManageRoles'] }, { id: 'guest', permissions: [] }],
  members: [{ id: 'moderator', roleIds: ['host'] }, { id: 'reader', roleIds: [] }], overwrites: [],
}
const messages = {
  version: 1, templates: [{ id: 'note', content: 'Private message' }],
  messages: [{ id: 'example', label: 'Sample', channelId: 'start', templateId: 'note' }],
}

function project(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cc-bot-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = pathToFileURL(dir + '/')
  const write = (file: string, value: unknown) =>
    writeFileSync(join(dir, file), typeof value === 'string' ? value : JSON.stringify(value))
  const run = (status: string, code = 2) => {
    const { output, exitCode } = botCommand(['--json'], root)
    const result = JSON.parse(output)
    assert.equal(result.offline, true)
    if (result.modules === null) assert.equal(result.moduleStatuses, null)
    else {
      const statuses: BotModuleStatus[] = result.moduleStatuses
      assert.deepEqual(statuses.map(row => row.id), activeBotModuleIds)
      for (const row of statuses) {
        assert.equal(row.enabled, result.modules[row.id])
        assert.ok(row.diagnostics.every(item => item.moduleIds.includes(row.id) && item.recommendation.trim()))
        if (!row.enabled) assert.equal(row.readiness, 'disabled')
      }
    }
    assert.equal(result.status, status)
    assert.equal(exitCode, code)
    assert.equal(result.issues.length, code ? 1 : 0)
    assert.doesNotMatch(output, /Private draft|Private message|untrusted|Error:|cc-bot-/)
    return result
  }
  mkdirSync(join(dir, 'config'))
  return { dir, root, write, run }
}

function configured(t: TestContext) {
  const files = project(t)
  files.write('discord-designer.json', marker)
  files.write('config/bot.json', bot)
  files.write('config/server.json', layout)
  files.write('config/permissions.json', permissions)
  files.write('config/community.json', community)
  return files
}

test('absent and disabled markers skip bot and dependency reads, even with an unreadable bot path', t => {
  const { dir, write, run } = project(t)
  mkdirSync(join(dir, 'config/bot.json'))
  assert.equal(run('not-enabled', 0).modules, null)
  write('discord-designer.json', { autoLink: true })
  run('not-enabled', 0)
  write('discord-designer.json', { ...marker, botManagement: false })
  run('not-enabled', 0)
  write('discord-designer.json', marker)
  run('read-error', 1)
})

test('machine-readable marker, config and read errors have distinct states and safe output', t => {
  const { dir, write, run } = project(t)
  write('discord-designer.json', { ...marker, autoLink: 'untrusted' })
  run('invalid-marker')
  write('discord-designer.json', marker)
  run('missing-config')
  write('config/bot.json', { ...bot, untrusted: 'Private draft' })
  assert.equal(run('invalid-config').modules, null)
  write('config/bot.json', JSON.stringify(bot).replace('"tickets"', '"tickets":true,"tickets"'))
  assert.match(run('invalid-config').issues[0], /Duplicate/)
  write('config/bot.json', bot)
  assert.match(run('invalid-dependency').issues[0], /server.json/)
  mkdirSync(join(dir, 'config/server.json'))
  const unreadable = run('read-error', 1).moduleStatuses[0]
  assert.equal(unreadable.readiness, 'blocked')
  assert.equal(unreadable.diagnostics[0].target, 'config/server.json')
})

for (const [file, status] of [['discord-designer.json', 'invalid-marker'], ['config/bot.json', 'invalid-config']]) {
  test('text and JSON diagnostics identify ' + file + ' without quoting invalid input', t => {
    const { root, write, run } = configured(t)
    for (const [source, reason] of [
      ['{"untrusted":', /Invalid JSON/],
      ['{"untrusted":1,"untrusted":2}', /Duplicate JSON key/],
    ] as const) {
      write(file, source)
      const { output, exitCode } = botCommand([], root)
      assert.equal(exitCode, 2)
      assert.ok(output.includes(status))
      assert.doesNotMatch(output, /untrusted|Error:|cc-bot-/)
      const [issue] = run(status).issues
      assert.ok(issue.includes(file))
      assert.match(issue, reason)
      assert.ok(output.includes(issue))
    }
  })
}

test('offline summary is read-only and warns about simulated denials without rendering content', t => {
  const { dir, root, write, run } = configured(t)
  const before = readFileSync(join(dir, 'config/bot.json'))
  assert.equal(loadBot(root).status, 'ready')
  const summary = run('ready', 0)
  assert.deepEqual(summary.modules, bot.modules)
  const statuses: BotModuleStatus[] = summary.moduleStatuses
  assert.deepEqual(statuses.map(row => row.readiness), ['warning', 'ready', 'disabled', 'ready', 'ready', 'ready'])
  assert.deepEqual(statuses[0].diagnostics, [{ ...summary.warnings[0], severity: 'warning', moduleIds: ['welcome'] }])
  assert.match(statuses[0].diagnostics[0].recommendation, /SendMessages/)
  assert.ok(statuses.slice(1).every(row => !row.diagnostics.length))
  assert.equal(summary.version, 1)
  assert.deepEqual(summary.warnings.map((w: { code: string }) => w.code), ['WELCOME_SEND_BLOCKED'])
  write('config/messages.json', messages)
  write('config/threads.json', { version: 1, threads: [] })
  run('ready', 0)
  const { output, exitCode } = botCommand([], root)
  assert.equal(exitCode, 0)
  assert.match(output, /Offline bot management · ready/)
  assert.match(output, /tickets · Disabled/)
  assert.match(output, /WELCOME_SEND_BLOCKED/)
  assert.doesNotMatch(output, /Private draft|Private message/)
  assert.deepEqual(readFileSync(join(dir, 'config/bot.json')), before)
})

test('a missing rule blocks verification and preserves independent delivery warnings', t => {
  const { root, write, run } = configured(t)
  write('config/community.json', { ...community, verification: undefined })
  const { moduleStatuses, modules } = run('invalid-dependency')
  assert.deepEqual(modules, bot.modules)
  assert.equal(moduleStatuses[0].readiness, 'warning')
  assert.equal(moduleStatuses[1].readiness, 'blocked')
  const [problem] = moduleStatuses[1].diagnostics
  assert.equal(problem.code, 'VERIFICATION_RULE_MISSING')
  assert.match(problem.recommendation, /rulesChannelId/)
  assert.equal(moduleStatuses[3].readiness, 'ready')
  const { output, exitCode } = botCommand([], root)
  assert.equal(exitCode, 2)
  assert.match(output, /verification · Enabled · blocked/)
  assert.match(output, /error · verification · VERIFICATION_RULE_MISSING · config\/community.json/)
  assert.match(output, /warning · welcome · WELCOME_SEND_BLOCKED · start/)
  assert.match(output, /simulated category and channel overwrites/)
  assert.ok(output.includes(problem.recommendation))
  assert.throws(() => loadBotRuntime(root), /verification rule/)
})

test('missing shared dependencies identify every affected switch without editing V1 files', t => {
  const { dir, run } = configured(t)
  const layoutFile = join(dir, 'config/server.json')
  const before = readFileSync(layoutFile)
  rmSync(join(dir, 'config/permissions.json'))
  const rows: BotModuleStatus[] = run('invalid-dependency').moduleStatuses
  for (const row of rows) {
    assert.equal(row.readiness, row.enabled ? 'blocked' : 'disabled')
    assert.equal(row.diagnostics[0].code, 'DEPENDENCY_MISSING')
    assert.match(row.diagnostics[0].recommendation, /Restore config\/permissions.json/)
  }
  assert.deepEqual(readFileSync(layoutFile), before)
})

test('verification requires a valid rule only when enabled and still validates saved references', t => {
  const { write, run } = configured(t)
  write('config/community.json', { ...community, verification: undefined })
  assert.match(run('invalid-dependency').issues[0], /verification rule/)
  write('config/bot.json', { ...bot, modules: { ...bot.modules, verification: false } })
  run('ready', 0)
  write('config/community.json', { ...community, verification: { ...community.verification, roleId: 'removed' } })
  run('invalid-dependency')
  write('config/community.json', { ...community, welcome: { channelId: 'start', template: '{channel:removed}' } })
  run('invalid-dependency')
})

for (const roleId of ['host', 'tester']) {
  test('verification rejects the ' + roleId + ' role even without privileges and accepts an ordinary member role', t => {
    const { write, run } = configured(t)
    const roles = [...layout.roles, { id: 'tester', name: 'Tester' }]
    write('config/server.json', { ...layout, roles })
    write('discord-designer.json', { ...marker, administration: { ...marker.administration, testerRoleId: 'tester' } })
    write('config/permissions.json', {
      ...permissions, roles: [{ id: '@bot', permissions: ['ManageRoles'] }, ...roles.map(({ id }) => ({ id, permissions: [] }))],
    })
    write('config/community.json', { ...community, verification: { ...community.verification, roleId } })
    const [issue] = run('invalid-dependency').issues
    assert.match(issue, /ordinary member role/)
    assert.match(issue, /config\/community\.json/)
    write('config/bot.json', { ...bot, modules: { ...bot.modules, verification: false } })
    run('invalid-dependency')
    write('config/community.json', community)
    write('config/bot.json', bot)
    run('ready', 0)
  })
}

test('all drafts must render for every profile in either order and for the fallback guest', t => {
  const { write, run } = configured(t)
  const short = { id: 'one', roleIds: [] }
  const long = { id: 'second_profile', roleIds: [] }
  write('config/messages.json', {
    ...messages,
    templates: [...messages.templates, { id: 'long', content: 'a'.repeat(1996) + '{member}' }],
    messages: [...messages.messages, { ...messages.messages[0], id: 'second', templateId: 'long' }],
  })
  write('config/permissions.json', { ...permissions, members: [short] })
  run('ready', 0)
  for (const members of [[short, long], [long, short], []]) {
    write('config/permissions.json', { ...permissions, members })
    assert.match(run('invalid-dependency').issues[0], /config\/messages\.json/)
  }
})

test('stale administration, permissions, thread, message and placeholder references fail validation', t => {
  const { write, run } = configured(t)
  for (const administration of [{ staffRoleIds: ['removed'] }]) {
    write('discord-designer.json', { ...marker, administration })
    assert.match(run('invalid-dependency').issues[0], /administration/)
  }
  write('discord-designer.json', marker)
  write('config/permissions.json', { ...permissions, members: [{ id: 'sample', roleIds: ['removed'] }] })
  run('invalid-dependency')
  write('config/permissions.json', permissions)
  write('config/threads.json', { version: 1, threads: [
    { id: 'thread', channelId: 'removed', visibility: 'public', memberIds: [] },
  ] })
  run('invalid-dependency')
  write('config/threads.json', { version: 1, threads: [] })
  write('config/messages.json', { ...messages, messages: [{ ...messages.messages[0], channelId: 'removed' }] })
  run('invalid-dependency')
  write('config/messages.json', { ...messages, templates: [{ id: 'note', content: '{channel:removed}' }] })
  run('invalid-dependency')
})

test('CLI rejects unsupported options with JSON output and exit code 1', () => {
  const result = spawnSync(process.execPath, ['src/cli.ts', 'bot', '--json', '--write'], {
    cwd: new URL('../', import.meta.url), encoding: 'utf8', env: {},
  })
  assert.equal(result.status, 1)
  assert.equal(result.stderr, '')
  assert.deepEqual(JSON.parse(result.stdout), { offline: true, error: 'Expected bot [--json].' })
})

test('the offline CLI reloads saved modules and keeps permission checks and audit independent', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cc-actions-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { switches, catalog, write } = offlineProject(dir)
  const run = (...args: string[]) => offlineCommand(dir, 'cli', 0, ...args)
  switches(false)
  const audit = run('security', '--json')
  assert.equal(JSON.parse(audit).coverage.messages, 0)
  const access = run('permissions', '--json')
  assert.ok(JSON.parse(access).verificationImpact)
  assert.match(run('welcome'), /join skipped/)
  assert.match(run('verify'), /No role assigned/)
  assert.equal(run('practice').match(/· Disabled/g)?.length, 4)
  catalog()
  const rules = () => JSON.parse(run('messages', 'rules', 'newcomer', '--json'))
  assert.equal(rules().actions[0].disabled, true)
  switches(true)
  assert.match(run('welcome'), /Welcome to Orchard Club, Alex!/)
  assert.match(run('verify'), /After confirmation · Member/)
  assert.match(run('practice'), /Ticket #1/)
  assert.equal(rules().actions[0].disabled, undefined)
  write('config/bot.json', { version: 1 })
  assert.match(offlineCommand(dir, 'cli', 1, 'verify'), /config\/bot.json/)
  assert.equal(run('permissions', '--json'), access)
  assert.equal(JSON.parse(run('security', '--json')).coverage.messages, 1)
  write('config/threads.json', {})
  assert.match(offlineCommand(dir, 'cli', 1, 'permissions'), /thread/i)
})

test('only unmanaged projects may use the legacy runtime fallback', t => {
  const { root, write } = configured(t)
  assert.deepEqual(loadBotRuntime(root), { config: bot, administration: marker.administration, extensions: parseExtensions() })
  write('config/community.json', {})
  assert.throws(() => loadBotRuntime(root), /community.json/)
  write('discord-designer.json', { botManagement: 'false' })
  assert.throws(() => loadBotRuntime(root), /discord-designer.json/)
  write('discord-designer.json', { autoLink: true })
  assert.equal(loadBotRuntime(root), undefined)
})

test('verify follows the bot assignment check when ManageRoles is removed and restored', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cc-verification-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { switches, permissions } = offlineProject(dir)
  switches(true)
  const verify = () => offlineCommand(dir, 'cli', 0, 'verify')
  const blocked = () => {
    const report = JSON.parse(offlineCommand(dir, 'cli', 0, 'bot', '--json'))
    const denied = report.warnings.some((warning: { code: string }) => warning.code === 'VERIFICATION_ASSIGNMENT_BLOCKED')
    const verification = report.moduleStatuses[1]
    assert.equal(verification.readiness, denied ? 'warning' : 'ready')
    if (denied) assert.match(verification.diagnostics[0].recommendation, /ManageRoles/)
    else assert.deepEqual(verification.diagnostics, [])
    return denied
  }
  permissions(false)
  assert.equal(blocked(), true)
  const result = verify()
  assert.match(result, /Assignment blocked · No role assigned[\s\S]+ManageRoles/)
  assert.doesNotMatch(result, /After confirmation|Repeated confirmation/)
  permissions(true)
  assert.equal(blocked(), false)
  assert.match(verify(), /Hypothetical role assignment[\s\S]+After confirmation · Member/)
})

test('practice reports missing active staff and participants without blocking onboarding', t => {
  const { dir, write, run } = configured(t)
  const staff = { id: 'staff', roleIds: ['host'] }
  const member = { id: 'member', roleIds: [] }
  for (const [members, codes] of [
    [[], ['PRACTICE_STAFF_MISSING', 'PRACTICE_MEMBER_MISSING']],
    [[member], ['PRACTICE_STAFF_MISSING']],
    [[staff], ['PRACTICE_MEMBER_MISSING']],
    [[{ ...staff, timedOut: true }, member], ['PRACTICE_STAFF_MISSING']],
    [[staff, { ...member, timedOut: true }], ['PRACTICE_MEMBER_MISSING']],
  ] as const) {
    write('config/permissions.json', { ...permissions, members })
    const rows: BotModuleStatus[] = run('ready', 0).moduleStatuses
    assert.deepEqual(rows.slice(0, 2).map(row => row.readiness), ['warning', 'ready'])
    for (const row of rows.slice(2)) {
      assert.equal(row.readiness, row.enabled ? 'blocked' : 'disabled')
      assert.deepEqual(row.diagnostics.map(item => item.code), codes)
    }
    const error = offlineCommand(dir, 'cli', 1, 'practice')
    assert.match(error, codes[0] === 'PRACTICE_STAFF_MISSING' ? /active sample moderator/ : /eligible sample member/)
  }
  assert.match(offlineCommand(dir, 'cli', 0, 'verify'), /After confirmation/)
})

test('moderation checks protection and role order separately from ordinary participation', t => {
  const { write, run } = configured(t)
  const staff = { id: 'staff', roleIds: ['host'] }
  const member = { id: 'member', roleIds: ['guest'] }
  const [host, botRole, guest] = permissions.roles
  for (const restricted of [
    { members: [staff, { ...member, owner: true }] },
    { roles: [host, botRole, { ...guest, permissions: ['Administrator'] }] },
    { roles: [botRole, guest, host] },
  ]) {
    write('config/permissions.json', { ...permissions, members: [staff, member], ...restricted })
    const rows: BotModuleStatus[] = run('ready', 0).moduleStatuses
    assert.equal(rows[3].readiness, 'blocked')
    assert.equal(rows[3].diagnostics[0].code, 'MODERATION_TARGET_MISSING')
    assert.deepEqual(rows.slice(4).map(row => row.readiness), ['ready', 'ready'])
  }
})

test('extension switches are independent of V1 settings and retired tester references', t => {
  const { write, run } = configured(t)
  write('discord-designer.json', { ...marker, administration: { staffRoleIds: ['host'], testerRoleId: 'removed' } })
  const before = run('ready', 0)
  assert.ok(Object.values(before.extensions).every(value => value === false))
  for (const id of Object.keys(before.extensions)) {
    write('config/extensions.json', { version: 1, modules: { [id]: true } })
    const after = run('ready', 0)
    assert.deepEqual(after.extensions, { ...before.extensions, [id]: true })
    assert.deepEqual(after.moduleStatuses, before.moduleStatuses)
    assert.deepEqual(after.modules, before.modules)
  }
  for (const modules of [{ bugs: 1 }, { unknown: true }, null]) {
    write('config/extensions.json', { version: 1, modules })
    assert.match(run('invalid-config').issues[0], /extensions.json/)
  }
})

test('extension diagnostics identify known fields without echoing private keys or values', t => {
  const { write, run } = configured(t)
  for (const [source, reason] of [
    [String.raw`{"version":1,"modules":{"bugs":true,"bu\u0067s":false}}`, /Duplicate JSON key "bugs"/],
    ['{"version":1,"modules":{"selfRoles":"untrusted"}}', /modules\.selfRoles to true or false/],
    ['{"version":"untrusted","modules":{}}', /configuration version 1/],
    ['{"version":1,"modules":{"untrusted":true}}', /Unknown extension configuration field/],
    ['{"version":1,"modules":{"untrusted":true,"untrusted":false}}', /Duplicate JSON key\./],
    ['{"untrusted":', /Invalid JSON/],
  ] as const) {
    write('config/extensions.json', source)
    const issue = run('invalid-config').issues[0]
    assert.match(issue, /config\/extensions\.json/)
    assert.match(issue, reason)
    assert.doesNotMatch(issue, /untrusted/)
  }
})

test('optional bug criteria reach offline runtime and fail safely on invalid rules', t => {
  const { root, write, run } = configured(t)
  write('config/bug-triage.json', { urgentTerms: ['orchard freeze'], readyQuality: 90 })
  assert.equal(loadBotRuntime(root)?.criteria?.readyQuality, 90)
  for (const invalid of [{ lowQuality: 90, readyQuality: 80 }, { privateExample: true }, '{"minimumTerms":1,"minimumTerms":2}']) {
    write('config/bug-triage.json', invalid)
    const issue = run('invalid-config').issues[0]
    assert.match(issue, /bug-triage.json/)
    assert.doesNotMatch(issue, /privateExample/)
  }
})
