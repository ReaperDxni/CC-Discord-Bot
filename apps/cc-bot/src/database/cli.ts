import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { requireModuleWrite, SetupError, type BotModuleId } from '@reaperdxni/discord-core'
import { loadBotRuntime } from '../bot.ts'
import { communityProfiles, rehearseWarning } from '../practice.ts'
import { repoRoot, loadConfig } from '../config.ts'
import { loadCommunity } from '../community.ts'
import { loadPermissions, loadThreads } from '../permissions.ts'
import { localCommunity } from './community.ts'
import { checkDatabase, openDatabase, saveBackup, requiredTables, transaction } from './schema.ts'

const scope = 'cc-offline'
const usage = 'Expected db init, status, check, audit, backup, accept-rules <sample-id> or demo.'

function runDemo(service: ReturnType<typeof localCommunity>, setup: Parameters<typeof localCommunity>[2]) {
  const { config, fixture, bot } = setup
  const lines: string[] = []
  const enabled = (module: BotModuleId) => !bot || bot.config.modules[module]
  const modules = ['verification', 'tickets', 'events', 'polls', 'moderation'] as const
  for (const id of modules) if (!enabled(id)) lines.push(id + ' · Disabled')
  if (!modules.some(enabled)) return lines

  const member = 'newcomer'
  const current = service.view(member)
  const profiles = communityProfiles(config, fixture, bot?.administration)
  const operators = profiles.filter(person => person.staff && !person.timedOut && person.id !== member)
  const staff = operators.find(person => person.id === 'moderator')?.id ?? operators[0]?.id
  let created = false
  if (enabled('verification') && current.verifiedAt === null) created = service.acceptRules(member)
  if (!staff) {
    if (enabled('tickets') || enabled('events') || enabled('polls') || enabled('moderation')) {
      lines.push('Staff exercises skipped · Add an active sample operator to the permission fixture.')
    }
  } else {
    if (enabled('tickets') && !current.tickets.length) {
      const ticket = service.open(member, { category: 'Support', subject: 'Demo session', message: 'Where do I sign up?' })
      service.act(staff, ticket, { type: 'claim' })
      service.act(staff, ticket, { type: 'reply', message: 'See the event list.' })
      created = true
    }
    if (enabled('events') && !current.events.length) {
      const event = service.schedule(staff, { title: 'Weekend', startsIn: 60, capacity: 1 })
      service.register(member, event)
      if (profiles.some(person => person.id === 'player' && !person.timedOut)) service.register('player', event)
      created = true
    }
    if (enabled('polls') && !current.polls.length) {
      const poll = service.ask(staff, { question: 'Choose a map', options: ['Forest', 'Coast'], closesIn: 60 })
      service.vote(member, poll, 1)
      created = true
    }
    if (enabled('moderation')) {
      if (!service.search(staff).length) {
        rehearseWarning(service, profiles, staff, member)
        created = true
      }
      for (const entry of service.search(staff, { member, type: 'warning' })) {
        lines.push('Case #' + entry.id + ' · ' + entry.events.map(event => event.type).join(' → '))
      }
    }
  }
  lines.push(created ? 'Created fictional activity. Run the demo again to reopen it.' : 'No new activity.')
  const saved = service.view(member)
  if (saved.tickets.length) lines.push('Ticket entries · ' + service.transcript(member, saved.tickets[0].id).history.length)
  if (saved.events.length) lines.push('Waiting · ' + saved.events[0].waiting)
  if (saved.polls.length) lines.push('Votes · ' + saved.polls[0].total)
  return lines
}

async function run() {
  const [command = 'status', ...args] = process.argv.slice(2)
  if (command === 'accept-rules' ? args.length !== 1 || !/^[A-Za-z0-9_-]{1,64}$/.test(args[0]) :
    args.length || !['init', 'status', 'check', 'audit', 'backup', 'demo'].includes(command)) throw new SetupError(usage)
  const demo = command === 'demo'
  const dir = fileURLToPath(new URL('data/', repoRoot))
  const file = demo ? 'demo.sqlite' : 'community.sqlite'
  const initialize = command === 'init' || demo
  const write = initialize || command === 'accept-rules'
  const bot = write ? loadBotRuntime() : undefined
  if (command === 'accept-rules') requireModuleWrite(bot?.config.modules, 'verification')
  if (initialize) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = openDatabase(join(dir, file), initialize)
  try {
    checkDatabase(db)
    if (command === 'backup') {
      const folder = join(dir, 'backups')
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      const name = 'community-' + randomUUID() + '.sqlite'
      await saveBackup(db, join(folder, name))
      return 'Verified offline backup · data/backups/' + name
    }
    const lines = ['Offline only · data/' + file + ' · Integrity OK']
    if (command === 'check') return lines[0]
    if (command === 'audit') {
      const entries = db.prepare(`SELECT seq,at,actor,action,resource FROM audit
        WHERE scope=? ORDER BY seq DESC LIMIT 20`).all(scope)
      if (!entries.length) lines.push('No activity recorded.')
      for (const entry of entries) {
        const time = new Date(Number(entry.at)).toISOString()
        const resource = entry.resource === null ? '' : ' #' + entry.resource
        lines.push(time + ' · ' + entry.actor + ' · ' + entry.action + resource)
      }
      return lines.join('\n')
    }
    transaction(db, write, () => {
      if (write) {
        const setup = {
          config: loadConfig(), fixture: loadPermissions(), settings: loadCommunity(), bot,
          threads: loadThreads(),
        }
        const service = localCommunity(db, scope, setup)
        if (command === 'accept-rules') {
          lines.push(service.acceptRules(args[0]) ? 'Sample verification saved.' : 'Already verified.')
        }
        if (demo) lines.push(...runDemo(service, setup))
      }
      for (const table of requiredTables) {
        if (demo && table === 'applications') continue
        const row = db.prepare(`SELECT count(*) AS total FROM ${table} WHERE scope=?`).get(scope)!
        lines.push(table + ' · ' + row.total)
      }
    })
    return lines.join('\n')
  } finally { db.close() }
}

run().then(console.log).catch(error => {
  console.error(error instanceof SetupError ? error.message : 'Local database operation failed. Check file access and database health.')
  process.exitCode = 1
})
