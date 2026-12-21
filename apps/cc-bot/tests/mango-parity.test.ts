import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import type { BotDiagnostic, BotModuleStatus } from '@reaperdxni/discord-core/bot'
import { loadBot } from '../src/bot.ts'
import { overviewSummary } from '../src/designer/overview.ts'
import { offlineCommand, offlineProject } from './offline-project.ts'

test('saved Mango switches and delivery diagnostics agree across Overview and the bot CLI', t => {
  const dir = mkdtempSync(join(tmpdir(), 'orchard-parity-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { write } = offlineProject(dir)
  write('config/messages.json', {
    version: 1, templates: [{ id: 'news', content: 'Harvest day' }],
    messages: [{ id: 'harvest', label: 'News', templateId: 'news', channelId: 'events' }],
  })
  const permissions = JSON.parse(readFileSync(join(dir, 'config/permissions.json'), 'utf8'))
  const key = ({ code, target, severity }: BotDiagnostic) => [code, target, severity]
  for (const restored of [false, true]) {
    const modules = { welcome: true, verification: true, tickets: restored, moderation: true,
      events: true, polls: false, playtesting: true }
    write('config/bot.json', { version: 1, modules })
    write('config/permissions.json', { ...permissions,
      everyone: restored ? permissions.everyone : ['ViewChannel', 'ReadMessageHistory'] })
    const cli = JSON.parse(offlineCommand(dir, 'cli', 0, 'bot', '--json'))
    const statuses: BotModuleStatus[] = cli.moduleStatuses
    const dashboard = overviewSummary({ ...loadBot(pathToFileURL(dir + '/')), changes: [] })
    assert.deepEqual(cli.modules, modules)
    assert.equal(statuses.length, 6)
    assert.deepEqual(dashboard.modules.map(row => [row.id, row.setting, row.state]),
      statuses.map(row => [row.id, modules[row.id] ? 'Enabled' : 'Off', row.readiness]))
    // Project findings only appear in the CLI warnings list. Module diagnostics include severity.
    const expected = new Map<string, BotDiagnostic>()
    for (const warning of cli.warnings) expected.set(JSON.stringify([warning.code, warning.target]),
      { ...warning, severity: 'warning' })
    for (const row of statuses) {
      for (const item of row.diagnostics) expected.set(JSON.stringify([item.code, item.target]), item)
    }
    assert.deepEqual(dashboard.diagnostics.map(key).sort(), [...expected.values()].map(key).sort())
    const project = dashboard.diagnostics.filter(item => !item.moduleIds.length)
    assert.deepEqual(project.map(key), restored ? [] : [['MESSAGE_SEND_BLOCKED', 'harvest', 'warning']])
    assert.equal(dashboard.modules.find(row => row.id === 'welcome')?.state, restored ? 'ready' : 'warning')
  }
})
