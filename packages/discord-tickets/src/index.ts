import { z } from 'zod'
import { SetupError } from '@reaperdxni/discord-core'

const category = z.enum(['Support', 'Bug report', 'Application'])
export const categories = category.options
function text(limit: number) {
  return z.string().trim().min(1).max(limit).refine(value =>
    !/[\p{Cc}\p{Cs}\u202A-\u202E\u2066-\u2069]/u.test(value.replaceAll('\n', '')))
}
const request = z.strictObject({
  category, subject: text(100).refine(value => !value.includes('\n')), message: text(1500),
})
const action = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('reply'), message: text(1500) }),
  z.strictObject({ type: z.literal('claim') }),
  z.strictObject({ type: z.literal('release') }),
  z.strictObject({ type: z.literal('close'), message: text(500) }),
  z.strictObject({ type: z.literal('reopen') }),
])
type Action = z.infer<typeof action>
type Entry = { actor: string } & (Action | { type: 'open', message: string })
export type Ticket = {
  id: number
  requester: string
  category: z.infer<typeof category>
  subject: string
  assigned: string | null
  closed: boolean
  history: Entry[]
}

export function createDesk(members: { id: string, staff: boolean }[], muted: (id: string) => boolean,
  tickets = new Map<number, Ticket>()) {
  const roster = new Map(members.map(member => [member.id, member.staff]))
  if (roster.size !== members.length) throw new SetupError('Duplicate ticket profile.')
  function canRead(actor: string, ticket: Ticket) {
    return roster.has(actor) && (actor === ticket.requester || roster.get(actor))
  }
  function writable(actor: string) {
    if (!roster.has(actor) || muted(actor)) throw new SetupError('This account cannot change tickets.')
  }
  function read(actor: string, id: number) {
    const ticket = tickets.get(id)
    if (!ticket || !canRead(actor, ticket)) throw new SetupError('Ticket unavailable.')
    return ticket
  }
  return {
    list(actor: string) {
      return Array.from(tickets.values()).filter(ticket => canRead(actor, ticket))
        .map(({ history, ...summary }) => summary).reverse()
    },
    transcript(actor: string, id: number) {
      return structuredClone(read(actor, id))
    },
    open(actor: string, input: z.infer<typeof request>) {
      writable(actor)
      const parsed = request.safeParse(input)
      if (!parsed.success) throw new SetupError('Enter a subject (1–100 characters) and a message (1–1,500 characters).')
      const { category, subject, message } = parsed.data
      const id = tickets.size + 1
      tickets.set(id, { id, category, subject, requester: actor, closed: false, assigned: null,
        history: [{ actor, type: 'open', message }] })
      return id
    },
    act(actor: string, id: number, input: Action) {
      const ticket = read(actor, id)
      writable(actor)
      const parsed = action.safeParse(input)
      if (!parsed.success) throw new SetupError('Enter a reply (1–1,500 characters) or closing reason (1–500 characters).')
      const event = parsed.data
      if (ticket.closed !== (event.type === 'reopen')) throw new SetupError('Action unavailable in this ticket state.')
      if (event.type !== 'reply' || actor !== ticket.requester) {
        if (!roster.get(actor) || actor === ticket.requester) throw new SetupError('A different staff member is required.')
        if (event.type === 'claim') {
          if (ticket.assigned) throw new SetupError('Ticket already assigned.')
          ticket.assigned = actor
        } else if (event.type === 'reopen') {
          ticket.closed = false
          ticket.assigned = null
        } else {
          if (actor !== ticket.assigned) throw new SetupError('Only the assigned staff member can do that.')
          if (event.type === 'release') ticket.assigned = null
          if (event.type === 'close') ticket.closed = true
        }
      }
      ticket.history.push({ actor, ...event })
    },
  }
}
