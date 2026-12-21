import type { DatabaseSync } from 'node:sqlite'
import { SetupError } from '@reaperdxni/discord-core'
import type { Ticket } from '@reaperdxni/discord-tickets'
import type { RecordEntry } from '@reaperdxni/discord-moderation'
import type { Application, Event, Poll } from '@reaperdxni/discord-community'
import { runOne, type collections } from './schema.ts'

type Collection = typeof collections[number]
type Entry = Ticket['history'][number]

// A transaction gets its own mutable state. Never reuse these objects after a rollback.
// Domain IDs are consecutive, starting at one. Reject gaps rather than reusing an ID.
export function records(db: DatabaseSync, scope: string) {
  function load<T extends object>(name: Collection, defaults?: () => Partial<T>) {
    const data = new Map<number, T>()
    for (const row of db.prepare(`SELECT id, body FROM ${name} WHERE scope=? ORDER BY id`).iterate(scope)) {
      const body = JSON.parse(String(row.body))
      if (row.id !== data.size + 1 || (body.id !== undefined && body.id !== row.id)) {
        throw new SetupError('Inconsistent community record IDs. Review the database backup.')
      }
      data.set(row.id, { ...body, ...defaults?.() })
    }
    return data
  }
  function put(name: Exclude<Collection, 'applications'>, id: number, body: object) {
    runOne(db, `INSERT INTO ${name}(scope,id,body) VALUES (?,?,?)
      ON CONFLICT(scope,id) DO UPDATE SET body=excluded.body`, scope, id, JSON.stringify(body))
  }
  function ticketRecords() {
    const tickets = load<Ticket>('tickets', () => ({ history: [] }))
    for (const row of db.prepare('SELECT * FROM ticket_history WHERE scope=? ORDER BY ticket,position').iterate(scope)) {
      const history = tickets.get(Number(row.ticket))!.history
      if (row.position !== history.length + 1) throw new SetupError('Inconsistent ticket history.')
      const entry = { actor: row.actor, type: row.action, ...(row.message === null ? {} : { message: row.message }) }
      history.push(entry as Entry)
    }
    function save(id: number, at: number) {
      const { history, ...ticket } = tickets.get(id)!
      const last = history.at(-1)!
      put('tickets', id, ticket)
      runOne(db, 'INSERT INTO ticket_history(scope,ticket,position,actor,action,message,at) VALUES (?,?,?,?,?,?,?)',
        scope, id, history.length, last.actor, last.type, 'message' in last ? last.message : null, at)
    }
    return { tickets, save }
  }
  function eventRecords() {
    const events = load<Event>('events', () => ({ queue: [] }))
    for (const row of db.prepare('SELECT * FROM registrations WHERE scope=? ORDER BY position').iterate(scope)) {
      events.get(Number(row.event))!.queue.push(String(row.member))
    }
    function save(id: number) {
      const { queue, ...event } = events.get(id)!
      put('events', id, event)
    }
    return { events, save }
  }
  function pollRecords() {
    const polls = load<Poll>('polls', () => ({ votes: new Map() }))
    for (const row of db.prepare('SELECT * FROM votes WHERE scope=?').iterate(scope)) {
      polls.get(Number(row.poll))!.votes.set(String(row.member), Number(row.choice))
    }
    function save(id: number) {
      const { votes, ...poll } = polls.get(id)!
      put('polls', id, poll)
    }
    return { polls, save }
  }

  return {
    tickets: ticketRecords, events: eventRecords, polls: pollRecords,
    saveCase: (id: number, entry: RecordEntry) => put('cases', id, entry),
    cases: () => Array.from(load<RecordEntry>('cases').values()),
    applications: () => load<Application>('applications'),
  }
}
