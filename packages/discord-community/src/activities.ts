import { z } from 'zod'
import { SetupError } from '@reaperdxni/discord-core'

function line(max: number) {
  return z.string().trim().min(1).max(max).regex(/^[^\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]+$/u)
}
const interval = z.number().int().min(1).max(1440)
const eventInput = z.strictObject({
  title: line(100), startsIn: interval, capacity: z.number().int().min(1).max(500),
})
const pollInput = z.strictObject({
  question: line(160), closesIn: interval,
  options: z.array(line(80)).min(2).max(8).refine(options =>
    new Set(options.map(option => option.normalize('NFKC').toLowerCase())).size === options.length),
})

type Profile = { id: string, staff: boolean }
export type Event = {
  title: string, startsAt: number, capacity: number, cancelled: boolean, queue: string[]
}
export type Poll = {
  question: string, options: string[], closesAt: number, closed: boolean, votes: Map<string, number>
}

export function createActivities(profiles: Profile[], muted: (actor: string) => boolean, now: () => number,
  events = new Map<number, Event>(), polls = new Map<number, Poll>()) {
  const members = new Map(profiles.map(profile => [profile.id, profile.staff]))
  if (members.size !== profiles.length) throw new SetupError('Duplicate activity profile.')

  function member(actor: string) {
    if (!members.has(actor)) throw new SetupError('Unknown activity profile.')
    return members.get(actor)!
  }
  function writable(actor: string, staffOnly = false) {
    const staff = member(actor)
    if (muted(actor)) throw new SetupError('This profile is read-only during a timeout.')
    if (staffOnly && !staff) throw new SetupError('Choose an active staff profile.')
  }
  function upcoming(id: number) {
    const event = events.get(id)
    if (!event || event.cancelled || now() >= event.startsAt) throw new SetupError('Registration is closed.')
    return event
  }
  function openPoll(id: number) {
    const poll = polls.get(id)
    if (!poll || poll.closed || now() >= poll.closesAt) throw new SetupError('Voting is closed.')
    return poll
  }

  return {
    schedule(actor: string, input: z.infer<typeof eventInput>) {
      writable(actor, true)
      const result = eventInput.safeParse(input)
      if (!result.success) throw new SetupError('Enter an event title, 1–500 places and a start in 1–1,440 minutes.')
      const { title, capacity, startsIn } = result.data
      const id = events.size + 1
      events.set(id, { title, capacity, startsAt: now() + startsIn, cancelled: false, queue: [] })
      return id
    },
    events(actor: string) {
      const staff = member(actor)
      return Array.from(events, ([id, event]) => {
        const { title, capacity, startsAt, cancelled, queue } = event
        const position = queue.indexOf(actor)
        return {
          id, title, capacity, startsAt, status: cancelled ? 'Cancelled' : now() >= startsAt ? 'Started' : 'Upcoming',
          attending: Math.min(queue.length, capacity), waiting: Math.max(0, queue.length - capacity),
          place: position < 0 ? null : position < capacity ? 'Going' : 'Waitlist #' + (position - capacity + 1),
          roster: staff ? queue.slice() : undefined,
        }
      }).sort((a, b) => a.startsAt - b.startsAt)
    },
    register(actor: string, id: number) {
      writable(actor)
      const event = upcoming(id)
      if (event.queue.includes(actor)) throw new SetupError('Already registered.')
      event.queue.push(actor)
    },
    leave(actor: string, id: number) {
      writable(actor)
      const event = upcoming(id)
      const index = event.queue.indexOf(actor)
      if (index < 0) throw new SetupError('No registration found.')
      // The first waiting member now falls inside the capacity limit.
      event.queue.splice(index, 1)
    },
    cancel(actor: string, id: number) {
      writable(actor, true)
      upcoming(id).cancelled = true
    },
    ask(actor: string, input: z.infer<typeof pollInput>) {
      writable(actor, true)
      const result = pollInput.safeParse(input)
      if (!result.success) throw new SetupError('Enter a question, 2–8 distinct options and a duration of 1–1,440 minutes.')
      const { question, options, closesIn } = result.data
      const id = polls.size + 1
      polls.set(id, { question, options, closesAt: now() + closesIn, closed: false, votes: new Map() })
      return id
    },
    polls(actor: string) {
      member(actor)
      return Array.from(polls, ([id, poll]) => {
        const { question, options, votes, closesAt } = poll
        const counts = options.map(() => 0)
        for (const index of votes.values()) counts[index]++
        return {
          id, question, closesAt, closed: poll.closed || now() >= closesAt, total: votes.size,
          selected: votes.get(actor) ?? null, options: options.map((label, index) => ({ label, count: counts[index] })),
        }
      }).reverse()
    },
    vote(actor: string, id: number, choice: number | null) {
      writable(actor)
      const poll = openPoll(id)
      if (choice === null) {
        poll.votes.delete(actor)
        return
      }
      if (!Number.isInteger(choice) || choice < 0 || choice >= poll.options.length) {
        throw new SetupError('Choose an available poll option.')
      }
      poll.votes.set(actor, choice)
    },
    close(actor: string, id: number) {
      writable(actor, true)
      openPoll(id).closed = true
    },
  }
}
