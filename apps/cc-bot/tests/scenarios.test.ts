import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { schema } from '@reaperdxni/discord-core'
import { scenarioCommand } from '../src/scenarios.ts'

test('snapshot CLI protects saved files and compares the draft without changing the scenario', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cc-scenario-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const config = schema.parse({ roles: [], categories: [{ name: 'Open', access: 'standard', text: ['chat'] }] })
  const command = (name: string, ...args: string[]) => scenarioCommand(name, args, config, root)
  const file = '.local/before.snapshot.json'
  assert.match(await command('snapshot', 'before'), /before.snapshot.json/)
  const read = () => readFileSync(join(root, file), 'utf8')
  const original = read()
  config.categories[0].channels[0].name = 'lobby'
  await assert.rejects(command('snapshot', 'before'), /already exists/)
  assert.match(await command('plan', file), /rename text lobby/)
  const plan = JSON.parse(await command('plan', file, '--json'))
  assert.equal(plan.changes[0].before, 'chat')
  assert.equal(plan.changes[0].after, 'lobby')
  assert.ok(!('confirmation' in plan))
  assert.match(await command('simulate', file), /Remaining changes: 0/)
  assert.equal(read(), original)
  await assert.rejects(command('snapshot', '../other'), /name/)
  await assert.rejects(command('plan', file, '--apply'), /Expected plan/)
  await assert.rejects(command('simulate', file, '--json'), /Expected plan/)
  await assert.rejects(command('plan', join(import.meta.dirname, '../package.json')), /inside the repository/)
  writeFileSync(join(root, 'other.json'), '{"token":"private-value"}')
  await assert.rejects(command('plan', 'other.json'), { message: 'Expected a version 1 offline snapshot.' })
})
