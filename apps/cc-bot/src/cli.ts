import { existsSync } from 'node:fs'
import { assertLiveCompatible, compare, SetupError, simulationPreview } from '@reaperdxni/discord-core'
import { loadConfig, repoRoot } from './config.ts'
import { loadBotRuntime } from './bot.ts'

async function run() {
  const [command, ...args] = process.argv.slice(2)
  if (command === 'bot') {
    const { botCommand } = await import('./bot.ts')
    const { output, exitCode } = botCommand(args)
    process.exitCode = exitCode
    return output
  }
  if (command === 'readiness') {
    const { readinessCommand } = await import('./readiness.ts')
    const { output, exitCode } = await readinessCommand(args)
    process.exitCode = exitCode
    return output
  }
  if (command === 'observe' || command === 'compare') {
    const { observeCommand, compareCommand } = await import('./observations.ts')
    return command === 'observe' ? observeCommand(args) : compareCommand(args, loadConfig())
  }
  const config = loadConfig()
  if (command === 'plan' && !args.length) return compare(config).preview
  if (command === 'simulate' && !args.length) return simulationPreview(config)
  if (command === 'snapshot' || command === 'plan' || command === 'simulate') {
    const { scenarioCommand } = await import('./scenarios.ts')
    return scenarioCommand(command, args, config)
  }
  if (command === 'messages') {
    const { messageCommand, loadMessages } = await import('./messages/command.ts')
    return messageCommand(loadMessages(config), args)
  }
  if (command === 'practice') {
    const { loadPermissions } = await import('./permissions.ts')
    const { practicePreview } = await import('./practice.ts')
    return practicePreview(config, loadPermissions(), args, loadBotRuntime())
  }
  if (command === 'security') {
    const { loadCommunity } = await import('./community.ts')
    const { loadPermissions, loadThreads } = await import('./permissions.ts')
    const { auditServer, securityCommand } = await import('./security.ts')
    const { loadMessageCatalog } = await import('./messages/command.ts')
    const report = auditServer(config, loadCommunity(), loadPermissions(), loadThreads(), loadMessageCatalog(true))
    const { output, failed } = securityCommand(report, args)
    if (failed) process.exitCode = 2
    return output
  }
  if (command === 'permissions') {
    const { loadCommunity } = await import('./community.ts')
    const { loadPermissions, loadThreads, permissionPreview } = await import('./permissions.ts')
    return permissionPreview(config, loadCommunity(), loadPermissions(), args, loadThreads())
  }
  if (command === 'verify') {
    const { loadCommunity, verificationPreview } = await import('./community.ts')
    const { loadPermissions, loadThreads } = await import('./permissions.ts')
    const modules = loadBotRuntime()?.config.modules
    const access = modules?.verification ? { fixture: loadPermissions(), threads: loadThreads() } : undefined
    return verificationPreview(config, loadCommunity(), args, modules, access)
  }
  if (command === 'welcome') {
    const { loadCommunity, welcomePreview } = await import('./community.ts')
    return welcomePreview(config, loadCommunity(), args, loadBotRuntime()?.config.modules)
  }
  const inspecting = command === 'inspect' && !args.length
  const applying = command === 'apply' && args.length === 1 && /^[a-f0-9]{16}$/.test(args[0])
  if (!inspecting && !applying) {
    throw new SetupError('Expected bot, plan, simulate, snapshot, messages, permissions, security, practice, welcome, verify, observe, readiness, compare, inspect or apply <confirmation code from inspect>.')
  }
  assertLiveCompatible(config)
  const env = new URL('.env', repoRoot)
  if (existsSync(env)) process.loadEnvFile(env)
  const guild = process.env.DISCORD_GUILD_ID
  const token = process.env.DISCORD_BOT_TOKEN
  if (!guild || !/^\d{17,20}$/.test(guild) || !token?.trim()) {
    throw new SetupError('Check DISCORD_GUILD_ID and DISCORD_BOT_TOKEN in .env.')
  }
  const { runSetup } = await import('./setup.ts')
  try {
    return await runSetup(config, guild, token, args[0])
  } catch (error) {
    // Keep HTTP error objects and request data out of the console.
    if (error instanceof SetupError) throw error
    throw new SetupError('Discord request failed. Check the bot token, permissions and server ID, then retry with `npm run inspect`.')
  }
}

run().then(console.log).catch(error => {
  if (error instanceof SetupError) console.error(error.message)
  else console.error('Unable to run the command. Check config/server.json and your local environment.')
  process.exitCode = 1
})
