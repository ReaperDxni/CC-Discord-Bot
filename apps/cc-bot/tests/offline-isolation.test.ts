import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { offlineCommand, offlineGuard, offlineProject } from './offline-project.ts'

test('the offline guard records even caught attempts before any application code runs', () => {
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    ${offlineGuard}
    import { loadEnvFile } from 'node:process'
    import { get } from 'node:https'
    for (const dependency of ['@reaperdxni/discord-core/live', '@reaperdxni/discord-core/observe', '@discordjs/rest']) {
      try { await import(dependency) } catch {}
    }
    try { loadEnvFile('nonexistent-test-file') } catch {}
    try { fs.readFileSync('nonexistent-test-folder/.env') } catch {}
    try { await fetch('invalid:') } catch {}
    try { get('invalid:') } catch {}
    try { new net.Socket().connect(-1) } catch {}
  `], { encoding: 'utf8', env: {}, stdio: ['ignore', 'pipe', 'pipe', 'pipe'] })
  assert.equal(child.status, 0, child.stderr)
  assert.equal(child.output[3], 'Discord adapter\nDiscord adapter\nREST client\n.env\n.env read\nfetch\nHTTP\nsocket\n')
})

test('offline plans, saved comparisons and both browser previews stay isolated from Discord', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cc-offline-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const { write, switches, catalog } = offlineProject(dir)
  switches(true)
  catalog()
  write('config/threads.json', { version: 1, threads: [] })
  writeFileSync(join(dir, '.env'), 'DISCORD_BOT_TOKEN=unused')
  const cli = (...args: string[]) => offlineCommand(dir, 'cli', 0, ...args)

  for (const command of ['plan', 'simulate', 'permissions', 'security', 'messages']) {
    assert.match(cli(command), /Offline/)
  }
  assert.match(cli('snapshot', 'orchard'), /Offline snapshot created/)
  copyFileSync(new URL('fixtures/empty.snapshot.json', import.meta.url), join(dir, 'empty.snapshot.json'))
  for (const command of ['plan', 'simulate']) {
    assert.match(cli(command, 'empty.snapshot.json'), /Offline/)
  }

  mkdirSync(join(dir, 'observations'))
  copyFileSync(new URL('fixtures/orchard-observation.json', import.meta.url), join(dir, 'observations/before.observation.json'))
  write('observations/server.bindings.json', {
    version: 1, kind: 'discord-bindings', guildId: '123456789012345670',
    links: [{ resourceId: 'welcome', discordId: '123456789012345674' }],
  })
  assert.match(cli('compare', 'before', 'server'), /Offline comparison[\s\S]*1 linked[\s\S]*rename text welcome/)

  offlineCommand(dir, 'designer/build', 0)
  for (const name of ['designer', 'messages']) {
    const html = readFileSync(join(dir, '.local', name + '.html'), 'utf8')
    assert.match(html, /Orchard Club/)
    assert.doesNotMatch(html, /@discordjs\/rest|discord-core\/(live|observe)\b|DISCORD_BOT_TOKEN|offline-only-test-token|loadEnvFile/)
  }
})
