import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { botModuleIds, parseBotConfig, parseConfig, serializeBotConfig, type BotModuleId } from '@reaperdxni/discord-core'
import { parsePermissions } from '@reaperdxni/discord-core/permissions'
import { parseCommunity } from '@reaperdxni/discord-community'
import { loadBotRuntime } from '../src/bot.ts'
import { localCommunity } from '../src/database/community.ts'
import { openDatabase, tables } from '../src/database/schema.ts'
import { createPractice } from '../src/practice.ts'
import { offlineCommand, offlineProject } from './offline-project.ts'

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cc-bot-project-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = pathToFileURL(dir + '/')
  const files = offlineProject(dir)
  files.switches(true)
  const read = (file: string) => readFileSync(join(dir, file), 'utf8')
  const cli = (...args: string[]) => offlineCommand(dir, 'cli', 0, ...args)
  function summary() {
    const result = JSON.parse(cli('bot', '--json'))
    assert.equal(result.status, 'ready')
    return result
  }
  function saveSwitch(id: BotModuleId, enabled: boolean) {
    const config = parseBotConfig(read('config/bot.json'))
    config.modules[id] = enabled
    writeFileSync(join(dir, 'config/bot.json'), serializeBotConfig(config))
  }
  function setup() {
    const bot = loadBotRuntime(root)
    assert.ok(bot)
    return {
      bot, config: parseConfig(read('config/server.json')), fixture: parsePermissions(read('config/permissions.json')),
      settings: parseCommunity(read('config/community.json')), threads: [],
    }
  }
  function practice(source?: string) {
    const { config, fixture, bot } = setup()
    return createPractice(config, fixture, source, bot)
  }
  const demo = (code = 0) => offlineCommand(dir, 'database/cli', code, 'demo')
  const database = join(dir, 'data/demo.sqlite')
  function snapshot() {
    const db = new DatabaseSync(database, { readOnly: true })
    try {
      return Object.fromEntries(tables.map(table => [table, db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()]))
    } finally { db.close() }
  }
  return { ...files, dir, read, cli, summary, saveSwitch, setup, practice, demo, database, snapshot }
}

test('a saved ticket switch and staff access stay local when reopening two projects with identical IDs', t => {
  const first = workspace(t)
  const second = workspace(t)
  first.catalog()
  const initial = parseBotConfig(first.read('config/bot.json'))
  initial.modules.polls = false
  first.write('config/bot.json', initial)
  const settings = () => ['discord-designer.json', 'config/server.json', 'config/community.json',
    'config/permissions.json', 'config/messages.json'].map(first.read)
  const before = settings()
  second.write('discord-designer.json', {
    autoLink: true, botManagement: true, administration: { staffRoleIds: ['tester'] },
  })
  second.permissions(false)
  const request = { category: 'Support', subject: 'Map', message: 'Where is the orchard?' } as const

  first.saveSwitch('tickets', false)
  assert.deepEqual(first.summary().modules, { ...initial.modules, tickets: false })
  const blocked = first.practice()
  assert.throws(() => blocked.tickets.open('player', request), /tickets module is disabled/)
  assert.equal(blocked.progress.count, 0)
  assert.equal(JSON.parse(first.cli('security', '--json')).coverage.messages, 1)

  // The other project has no message catalog, a different staff role and no ManageRoles grant.
  const other = second.practice()
  const ticket = other.tickets.open('player', request)
  assert.throws(() => other.tickets.act('moderator', ticket, { type: 'claim' }), /Ticket unavailable/)
  other.tickets.act('tester', ticket, { type: 'claim' })
  assert.equal(JSON.parse(second.cli('security', '--json')).coverage.messages, 0)
  assert.match(second.cli('verify'), /Assignment blocked · No role assigned/)

  second.write('config/permissions.json', {})
  assert.throws(second.practice, /config\/permissions\.json/)
  assert.match(offlineCommand(second.dir, 'cli', 1, 'practice'), /Invalid permission fixture/)
  assert.throws(() => first.practice().tickets.open('player', request), /tickets module is disabled/)
  first.saveSwitch('tickets', true)
  assert.deepEqual(first.summary().modules, initial.modules)
  const restored = first.practice()
  const reopened = restored.tickets.open('player', request)
  assert.throws(() => restored.tickets.act('tester', reopened, { type: 'claim' }), /Ticket unavailable/)
  restored.tickets.act('moderator', reopened, { type: 'claim' })
  assert.match(first.cli('verify'), /After confirmation · Member/)
  assert.equal(first.read('config/bot.json'), serializeBotConfig(initial))
  assert.deepEqual(settings(), before)
})

for (const id of botModuleIds) {
  test('saving and restoring only ' + id + ' preserves the other switches and SQLite records across runs', t => {
    const project = workspace(t)
    const initial = parseBotConfig(project.read('config/bot.json'))
    project.saveSwitch(id, false)
    assert.deepEqual(project.setup().bot.config.modules, { ...initial.modules, [id]: false })
    if (id === 'welcome' || id === 'verification') {
      assert.match(project.cli('welcome'), id === 'welcome' ? /join skipped/ : /Welcome to Orchard Club, Alex!/)
      assert.match(project.cli('verify'), id === 'verification' ? /No role assigned/ : /After confirmation · Member/)
    }

    // Welcome has no persistent records. Each other module has one primary record in the demo.
    const records = {
      verification: 'verifications', tickets: 'tickets', moderation: 'cases',
      events: 'events', polls: 'polls',
    }
    project.demo()
    const before = project.snapshot()
    for (const [module, table] of Object.entries(records)) {
      assert.equal(before[table].length, id === module ? 0 : 1, table)
    }

    project.saveSwitch(id, true)
    assert.deepEqual(project.setup().bot.config.modules, initial.modules)
    if (id === 'welcome') assert.match(project.cli('welcome'), /Welcome to Orchard Club, Alex!/)
    if (id === 'verification') assert.match(project.cli('verify'), /After confirmation · Member/)
    project.demo()
    const after = project.snapshot()
    assert.deepEqual(after.applications, [])
    for (const table of Object.values(records)) assert.equal(after[table].length, 1, table)
    for (const table of tables) assert.deepEqual(after[table].slice(0, before[table].length), before[table], table)
    assert.equal(after.audit.length, 15)
  })
}

test('a stale draft destination during a staff change cannot restore the previous operator', t => {
  const project = workspace(t)
  project.catalog()
  const original = project.practice()
  original.cases.issue('moderator', 'player', { type: 'warning', reason: 'Reminder' })
  const saved = original.progress.serialize()
  project.demo()
  const before = project.snapshot()
  project.write('discord-designer.json', {
    autoLink: true, botManagement: true, administration: { staffRoleIds: ['tester'] },
  })
  const catalog = JSON.parse(project.read('config/messages.json'))
  project.write('config/messages.json', {})
  assert.throws(() => project.practice(saved), /config\/messages\.json/)
  catalog.messages[0].channelId = 'removed'
  project.write('config/messages.json', catalog)
  assert.throws(() => project.practice(saved), /config\/messages\.json/)
  assert.match(project.demo(1), /config\/messages\.json/)
  assert.deepEqual(project.snapshot(), before)
  assert.ok(JSON.parse(project.cli('permissions', '--json')).verificationImpact)
  assert.match(project.cli('security', '--json'), /MESSAGE_TARGET_INVALID/)

  project.catalog()
  assert.throws(() => project.practice(saved), /different server or profile setup/)
  const db = openDatabase(project.database)
  try {
    const current = localCommunity(db, 'cc-offline', project.setup())
    assert.deepEqual(current.view('moderator').cases, [])
    assert.throws(() => current.transcript('moderator', 1), /Ticket unavailable/)
    assert.throws(() => current.revoke('moderator', 1, 'Resolved'), /active staff/)
    assert.equal(current.transcript('tester', 1).assigned, 'moderator')
    current.revoke('tester', 1, 'Resolved')
    assert.equal(current.view('tester').cases[0].status, 'revoked')
  } finally { db.close() }
})
