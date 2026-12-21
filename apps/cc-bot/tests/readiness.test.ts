import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PermissionFlagsBits as P } from 'discord-api-types/v10'
import { parseReadinessReport } from '@reaperdxni/discord-core/readiness'
import { offlineCommand, offlineProject } from './offline-project.ts'

const [guildId, bot, integration, guide, tester, member, welcome, rules] =
  Array.from({ length: 8 }, (_, i) => '12345678901234567' + i)

function project(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cc-readiness-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { write, switches } = offlineProject(dir)
  switches(true)
  write('config/community.json', {
    version: 1, welcome: { channelId: 'welcome', template: 'Private draft {channel:rules}' },
    verification: { rulesChannelId: 'rules', roleId: 'member' },
  })
  write('config/messages.json', {
    version: 1, messages: [{ id: 'notice', label: 'Notice', templateId: 'intro', channelId: 'rules' }],
    templates: [{ id: 'intro', embeds: [{ title: 'Private draft' }],
      buttons: [{ id: 'accept', label: 'Accept', action: 'verify', style: 'primary' }] }],
  })
  mkdirSync(join(dir, 'observations'))
  const links = Object.entries({ guide, tester, member, welcome, rules }).map(([resourceId, discordId]) => ({ resourceId, discordId }))
  const bindings = { version: 1, kind: 'discord-bindings', guildId, links }
  write('observations/server.bindings.json', bindings)
  const report = join(dir, 'observations/check.readiness.json')
  return { dir, report, write, bindings }
}

// Exercise the real CLI, including credential gating, with a GET-only REST test double.
function run(dir: string, mode: string, expected: number, target = guildId) {
  const source = new URL('../src/', import.meta.url)
  const grants = P.ViewChannel | P.SendMessages | P.ReadMessageHistory | P.ManageRoles
  const allowed = mode === 'ready' ? grants | P.ModerateMembers | P.EmbedLinks : grants
  const api = {
    '/users/@me': { id: bot, bot: true, username: 'Orchard Helper', email: 'private' },
    ['/guilds/' + guildId]: {
      id: mode === 'wrong' ? bot : guildId, name: 'Orchard Club',
      roles: [guildId, member, integration, tester, guide].map((id, i) => ({
        id, name: 'Role ' + i, position: mode === 'ready' && id === integration ? 5 : i,
        managed: id === integration, permissions: id === integration ? String(allowed) : '0',
      })),
    },
    ['/guilds/' + guildId + '/members/' + bot]: { user: { id: bot }, roles: [integration] },
    ['/guilds/' + guildId + '/channels']: [welcome, rules].map((id, position) => ({
      id, position, guild_id: guildId, name: 'Renamed ' + position, type: 0, topic: 'private',
      permission_overwrites: mode === 'blocked' && id === welcome
        ? [{ id: bot, type: 1, deny: String(P.ViewChannel), allow: '0' }] : [],
    })),
  }
  const rest = `
    import { writeSync } from 'node:fs'
    export class RateLimitError extends Error {}
    export class REST {
      setToken() { return this }
      async get(route) {
        writeSync(3, route + '\\n')
        if ('${mode}' === 'rate') throw new RateLimitError('private')
        if ('${mode}' === 'offline') throw new Error('private')
        return ${JSON.stringify(api)}[route]
      }
    }
  `
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { registerHooks } from 'node:module'
    import { pathToFileURL } from 'node:url'
    import net from 'node:net'
    net.Socket.prototype.connect = () => { throw Error('Forbidden network access') }
    registerHooks({ resolve(specifier, context, next) {
      if (specifier === '@discordjs/rest') return { url: 'data:text/javascript,${encodeURIComponent(rest).replaceAll("'", '%27')}', shortCircuit: true }
      return next(specifier, context)
    } })
    const { repoRoot } = await import('${source}config.ts')
    repoRoot.href = pathToFileURL(process.cwd() + '/').href
    await import('${source}cli.ts')
  `, 'cli', 'readiness', guildId, 'server', 'check'], {
    cwd: dir, env: { DISCORD_GUILD_ID: target, DISCORD_BOT_TOKEN: 'synthetic-only' },
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
  })
  assert.equal(child.status, expected, child.stderr || child.stdout)
  const output = child.stdout + child.stderr
  assert.doesNotMatch(output, /synthetic-only|permission_overwrites|email|Private draft/)
  return { output, calls: child.output[3]!.trim().split('\n').filter(Boolean) }
}

test('readiness CLI reports six active modules, separate drafts and exact GET targets', t => {
  const { dir, report } = project(t)
  const { calls, output } = run(dir, 'blocked', 2)
  assert.deepEqual(calls, ['/users/@me', '/guilds/' + guildId, '/guilds/' + guildId + '/members/' + bot, '/guilds/' + guildId + '/channels'])
  assert.match(output, /Orchard Club.*Orchard Helper/)
  assert.match(output, /welcome · ViewChannel · missingPermission/)
  assert.doesNotMatch(output, /tester · RoleHierarchy|playtesting/i)
  const text = readFileSync(report, 'utf8')
  assert.doesNotMatch(text, /private|synthetic-only|permission_overwrites|email|roleIds/i)
  if (process.platform !== 'win32') assert.equal(statSync(report).mode & 0o077, 0)
  const result = parseReadinessReport(text)
  assert.equal(result.guildId, guildId)
  assert.equal(result.bot.id, bot)
  assert.deepEqual(result.modules.map(m => m.status), ['blocked', 'blocked', 'unverified', 'blocked', 'unverified', 'unverified'])
  assert.ok(result.modules[0].checks.some(c => c.target === 'rules' && c.code === 'passed'))
  assert.ok(result.modules[1].checks.some(c => c.requirement === 'EmbedLinks' && c.code === 'missingPermission'))
  assert.ok(result.modules[2].checks.some(c => c.requirement === 'ReadMessageHistory' && c.code === 'unverified'))
  assert.equal(result.drafts[0].status, 'blocked')
  assert.match(offlineCommand(dir, 'cli', 1, 'readiness', guildId, 'server', 'check'), /already exists/)
  assert.equal(readFileSync(report, 'utf8'), text)
})

test('good grants pass and absent destinations remain unverified', t => {
  const { dir, report } = project(t)
  assert.match(run(dir, 'ready', 0).output, /verification · ready/)
  const result = parseReadinessReport(readFileSync(report, 'utf8'))
  assert.deepEqual(result.modules.map(m => m.status), ['ready', 'ready', 'unverified', 'ready', 'unverified', 'unverified'])
  assert.equal(result.drafts[0].status, 'ready')
})

test('invalid inputs never start the adapter and failed captures leave no report', t => {
  const { dir, report, write, bindings } = project(t)
  for (const args of [[], [guildId, '../server', 'check'], [guildId, 'server', '../check']]) {
    assert.match(offlineCommand(dir, 'cli', 1, 'readiness', ...args), /Expected readiness/)
  }
  assert.deepEqual(run(dir, 'ready', 1, bot).calls, [])
  for (const [mode, reason] of [['rate', /rate limit/], ['offline', /connectivity/], ['wrong', /Unexpected server ID/]] as const) {
    const { output } = run(dir, mode, 1)
    assert.match(output, reason)
    assert.doesNotMatch(output, /private|Orchard|\bat .*\.ts/i)
    assert.equal(existsSync(report), false)
  }
  write('observations/server.bindings.json', { ...bindings, guildId: bot })
  assert.match(offlineCommand(dir, 'cli', 1, 'readiness', guildId, 'server', 'check'), /selected Discord server/)
  assert.equal(existsSync(report), false)
})

test('a stale link blocks only its affected destinations and is saved for offline review', t => {
  const { dir, report, write, bindings } = project(t)
  const target = bindings.links.find(link => link.resourceId === 'rules')!
  target.discordId = '123456789012345699'
  write('observations/server.bindings.json', bindings)
  const { output } = run(dir, 'ready', 2)
  assert.match(output, /rules · Binding · staleBinding/)
  const result = parseReadinessReport(readFileSync(report, 'utf8'))
  assert.equal(result.bindingBlockers[0].target, 'rules')
  assert.deepEqual(result.modules.filter(m => m.status === 'blocked').map(m => m.id), ['welcome', 'verification'])
  assert.equal(result.drafts[0].status, 'blocked')
})
