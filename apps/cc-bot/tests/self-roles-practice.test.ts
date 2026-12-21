import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { parseConfig, ModuleDisabled } from '@reaperdxni/discord-core'
import { parsePermissions } from '@reaperdxni/discord-core/permissions'
import { parseCommunity } from '@reaperdxni/discord-community'
import { botCommand, loadBotRuntime } from '../src/bot.ts'
import { createPractice, practicePreview } from '../src/practice.ts'
import { localCommunity } from '../src/database/community.ts'
import { openDatabase } from '../src/database/schema.ts'
import { offlineProject } from './offline-project.ts'

test('saved notification settings drive readiness, practice, strict replay and independent SQLite history', t => {
  const dir = mkdtempSync(join(tmpdir(), 'notification-settings-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = pathToFileURL(dir + '/')
  const project = offlineProject(dir)
  project.switches(true)
  const read = (file: string) => readFileSync(join(dir, 'config', file + '.json'), 'utf8')
  const config = parseConfig(read('server'))
  const fixture = parsePermissions(read('permissions'))
  const settings = parseCommunity(read('community'))
  config.roles.push({ id: 'news', name: 'News' })
  fixture.roles.push({ id: 'news', permissions: [] })
  project.write('config/server.json', config)
  project.write('config/permissions.json', fixture)
  project.write('config/extensions.json', { version: 1, modules: { selfRoles: true } })
  assert.match(botCommand([], root).output, /Configure panels/)
  project.write('config/self-roles.json', { version: 1, panels: [{}] })
  assert.equal(botCommand([], root).exitCode, 2)
  project.write('config/self-roles.json', { version: 1, panels: [
    { id: 'updates', title: 'Updates', maxSelections: 1, roles: [
      { roleId: 'news', description: 'Release information' },
      { roleId: 'guide', description: 'Protected option' },
    ] },
  ] })
  assert.match(botCommand([], root).output, /1 of 2 eligible/)
  const bot = loadBotRuntime(root)!
  assert.match(practicePreview(config, fixture, [], bot), /Previewed, added and removed/)
  const session = createPractice(config, fixture, undefined, bot)
  session.selfRoles!.add('player', 'news', 0)
  const saved = session.progress.serialize()
  const forged = JSON.parse(saved)
  forged.actions[0][2] = 'guide'
  assert.throws(() => createPractice(config, fixture, JSON.stringify(forged), bot), /Invalid offline simulation/)
  const db = openDatabase(join(dir, 'test.sqlite'), true)
  t.after(() => db.close())
  const local = localCommunity(db, 'test', { config, fixture, settings, threads: [], bot })
  assert.equal(local.selfRoles.current('player').revision, 0)
  local.selfRoles.add('player', 'news', 0)
  assert.equal(local.selfRoles.history('player').length, 1)
  project.write('config/extensions.json', { version: 1, modules: {} })
  const restored = createPractice(config, fixture, saved, loadBotRuntime(root))
  assert.deepEqual(restored.selfRoles!.current('player').selectedRoleIds, ['news'])
  assert.throws(() => restored.selfRoles!.remove('player', 'news', 1), ModuleDisabled)
})
