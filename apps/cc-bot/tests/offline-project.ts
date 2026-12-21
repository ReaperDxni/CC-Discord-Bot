import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { botModuleIds } from '@reaperdxni/discord-core'

// Install before the first application import. A separate pipe records violations
// even when a command handles the exception and exits with its expected status.
export const offlineGuard = String.raw`
  import { registerHooks, syncBuiltinESMExports } from 'node:module'
  import fs, { writeSync } from 'node:fs'
  import net from 'node:net'
  import tls from 'node:tls'
  import http from 'node:http'
  import https from 'node:https'

  function deny(operation) {
    writeSync(3, operation + '\n')
    throw new Error('Forbidden offline operation')
  }
  registerHooks({
    resolve(specifier, context, next) {
      if (/^@reaperdxni\/discord-core\/(live|observe)$/.test(specifier)) deny('Discord adapter')
      if (/^@discordjs\/rest(?:\/|$)/.test(specifier)) deny('REST client')
      const resolved = next(specifier, context)
      if (/\/discord-core\/src\/(discord|observe)\.ts(?:[?#]|$)/.test(resolved.url)) deny('Discord adapter')
      if (resolved.url.includes('/@discordjs/rest/')) deny('REST client')
      return resolved
    },
  })
  process.loadEnvFile = () => deny('.env')
  for (const [api, method] of [[fs, 'readFileSync'], [fs, 'readFile'], [fs.promises, 'readFile']]) {
    const read = api[method]
    api[method] = function (path, ...args) {
      if (/(?:^|[\\/])\.env$/.test(String(path))) deny('.env read')
      return read.call(this, path, ...args)
    }
  }
  globalThis.fetch = () => deny('fetch')
  net.Socket.prototype.connect = () => deny('socket')
  tls.connect = () => deny('TLS')
  for (const transport of [http, https]) {
    transport.get = transport.request = () => deny('HTTP')
  }
  syncBuiltinESMExports()
`

export function offlineCommand(dir: string, entry: 'cli' | 'database/cli' | 'designer/build', code: number, ...args: string[]) {
  const source = new URL('../src/', import.meta.url)
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    ${offlineGuard}
    import { pathToFileURL } from 'node:url'
    const { repoRoot } = await import('${source}config.ts')
    repoRoot.href = pathToFileURL(process.cwd() + '/').href
    await import('${source}${entry}.ts')
  `, entry, ...args], {
    cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    env: { DISCORD_GUILD_ID: '123456789012345670', DISCORD_BOT_TOKEN: 'offline-only-test-token' },
  })
  assert.equal(child.output[3], '', 'Forbidden offline operation in ' + [entry, ...args].join(' ') + '\n' + child.output[3])
  assert.doesNotMatch(child.stdout + child.stderr, /offline-only-test-token|DISCORD_BOT_TOKEN=unused|npm run apply -- /)
  assert.equal(child.status, code, child.stderr || child.stdout)
  return code ? child.stderr : child.stdout
}

export function offlineProject(dir: string) {
  const write = (name: string, value: unknown) => writeFileSync(join(dir, name), JSON.stringify(value))
  mkdirSync(join(dir, 'config'))
  write('discord-designer.json', {
    autoLink: true, botManagement: true, administration: { staffRoleIds: ['guide'], testerRoleId: 'tester' },
  })
  const roles = [{ id: 'guide', name: 'Guide' }, { id: 'tester', name: 'Tester' }, { id: 'member', name: 'Member' }]
  write('config/server.json', {
    version: 1, server: { name: 'Orchard Club', description: '' }, roles,
    categories: [
      { id: 'start', name: 'Start here', access: 'standard', roles: [],
        channels: ['welcome', 'rules'].map(id => ({ id, name: id, type: 'text' })) },
      { id: 'club', name: 'Community', access: 'standard', roles: [],
        channels: ['garden-chat', 'events', 'help'].map(id => ({ id, name: id, type: 'text' })) },
      { id: 'testing', name: 'Testing', access: 'private', roles: ['tester', 'guide'],
        channels: [{ id: 'feedback', name: 'apple-notes', type: 'text' }] },
      { id: 'staff', name: 'Staff', access: 'private', roles: ['guide'],
        channels: [{ id: 'team', name: 'shed-notes', type: 'text' }] },
    ],
  })
  const permissions = (manageRoles: boolean) => write('config/permissions.json', {
    version: 1, everyone: ['ViewChannel', 'ReadMessageHistory', 'SendMessages'], overwrites: [],
    // The bot can assign the member role but cannot grant tester access.
    roles: ['guide', 'tester', '@bot', 'member'].map(id => ({
      id, permissions: id === '@bot' && manageRoles ? ['ManageRoles'] : [],
    })),
    members: [
      { id: 'newcomer', roleIds: [] }, { id: 'player', roleIds: ['member'] },
      { id: 'tester', roleIds: ['tester'] }, { id: 'moderator', roleIds: ['guide'] },
    ],
  })
  permissions(true)
  write('config/community.json', {
    version: 1, welcome: { channelId: 'welcome', template: 'Welcome to {server}, {member}!' },
    verification: { rulesChannelId: 'rules', roleId: 'member' },
  })
  const catalog = () => write('config/messages.json', {
    version: 1,
    messages: [{ id: 'rules', label: 'Community rules', templateId: 'intro', channelId: 'rules' }],
    templates: [{ id: 'intro', content: 'Be kind and keep conversations on topic.',
      buttons: [{ id: 'agree', action: 'verify', style: 'success', label: 'Accept rules' }] }],
  })
  const switches = (enabled: boolean) => write('config/bot.json', {
    version: 1, modules: Object.fromEntries(botModuleIds.map(id => [id, enabled])),
  })
  return { write, switches, catalog, permissions }
}
