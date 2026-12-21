import { bugPriorities, type GiveawayView } from '@reaperdxni/discord-community'
import type { BotConfig, BotModuleId } from '@reaperdxni/discord-core'
import type { createPractice } from './practice.ts'

export type OperationsTarget = {
  kind: 'ticket' | 'case' | 'event' | 'poll' | 'article' | 'bug' | 'suggestion' | 'giveaway' | 'update'
  id: number
}

type Session = ReturnType<typeof createPractice>
type QueueId = 'appeals' | 'reports' | 'unassignedTickets' | 'assignedTickets' | 'articles' | 'urgentBugs' | 'bugReview' | 'pendingSuggestions' | 'giveaways' | 'updates'
type Schedule = { kind: 'start' | 'end' | 'publication', at: number, state: string, detail: string }
type Item = { target: OperationsTarget, status: string, schedule?: Schedule }
type Queue = { id: QueueId, title: string, label: string, module: BotModuleId | 'knowledgeBase' | 'bugs' | 'suggestions' | 'giveaways' | 'updates', readOnly: boolean, items: Item[] }
type Deadline = { target: OperationsTarget, title: string, at: number, readOnly: boolean }
export type OperationsSummary = NonNullable<ReturnType<typeof operationsSummary>>

// The clock closes participation before staff explicitly end the giveaway.
export function giveawaySummary({ status, input }: GiveawayView, minute: number) {
  if ((status === 'Scheduled' || status === 'Active') && minute >= input.endsAt) {
    return 'Entries closed · Awaiting staff confirmation'
  }
  return status
}

function giveawayTask(item: GiveawayView, minute: number) {
  const { id, input, participantCount } = item
  const status = giveawaySummary(item, minute)
  // Even an unactivated giveaway needs an end decision once the entry window closes.
  const scheduled = status === 'Scheduled'
  const detail = input.title + ' · Entries ' + participantCount
  return {
    target: { kind: 'giveaway', id },
    status: status + ' · ' + detail,
    schedule: {
      kind: scheduled ? 'start' : 'end',
      at: scheduled ? input.startsAt : input.endsAt,
      state: scheduled && minute >= input.startsAt ? 'Activation due' : status,
      detail,
    },
  } satisfies Item
}

// Use the same scoped reads as the detail views. Even counts must respect case hierarchy.
export function operationsSummary(session: Session, actor: string, modules?: BotConfig['modules']) {
  const { cases, tickets, activities } = session
  if (!session.profiles.some(profile => profile.id === actor && profile.staff) || cases.muted(actor)) return null

  const history = cases.search(actor)
  const desk = tickets.list(actor).reverse()
  const events = activities.events(actor)
  const polls = activities.polls(actor)
  const disabled = (id: BotModuleId) => modules?.[id] === false

  // Oldest first within each priority. An appeal can arrive long after the original decision.
  const appeals = history.filter(entry => entry.status === 'appealed')
    .sort((a, b) => a.appeal!.at - b.appeal!.at || a.id - b.id)
  const reports = history.filter(entry => entry.type === 'report').reverse()
  const unassigned = desk.filter(ticket => !ticket.closed && !ticket.assigned)
  const assigned = desk.filter(ticket => !ticket.closed && ticket.assigned)
  function queue(id: QueueId, title: string, label: string, module: BotModuleId, kind: OperationsTarget['kind'],
    records: { id: number, status?: string }[], status?: string): Queue {
    return { id, title, label, module, readOnly: disabled(module),
      items: records.map(record => ({ target: { kind, id: record.id }, status: status ?? record.status ?? title })) }
  }
  const queues = [
    queue('appeals', 'Open appeals', 'Appeal', 'moderation', 'case', appeals, 'Appeal'),
    queue('reports', 'Pending reports', 'Report', 'moderation', 'case', reports),
    queue('unassignedTickets', 'Unassigned tickets', 'Unassigned ticket', 'tickets', 'ticket', unassigned, 'Unassigned'),
    queue('assignedTickets', 'Assigned tickets', 'Assigned ticket', 'tickets', 'ticket', assigned, 'Assigned'),
  ]

  const bugs = session.bugs.queue(actor).filter(row => row.urgent || row.review)
    .sort((a, b) => bugPriorities.indexOf(b.priority) - bugPriorities.indexOf(a.priority)
      || a.createdAt - b.createdAt || a.id - b.id)
  if (session.bugsEnabled || bugs.length) {
    function bugQueue(urgent: boolean): Queue {
      return {
        id: urgent ? 'urgentBugs' : 'bugReview', module: 'bugs', readOnly: !session.bugsEnabled,
        title: urgent ? 'Urgent bugs' : 'Bugs awaiting review', label: urgent ? 'Urgent bug' : 'Bug review',
        items: bugs.filter(row => row.urgent === urgent)
          .map(({ id, status, priority }) => ({ target: { kind: 'bug', id }, status: status + ' · ' + priority })),
      }
    }
    queues.unshift(bugQueue(true))
    queues.push(bugQueue(false))
  }

  const giveaways = session.giveaways.manage(actor).filter(row =>
    row.status === 'Scheduled' || row.status === 'Active' || row.status === 'Ended')
    .map(item => giveawayTask(item, cases.minute))
    .sort((a, b) => a.schedule.at - b.schedule.at || a.target.id - b.target.id)
  if (session.giveawaysEnabled || giveaways.length) queues.push({
    id: 'giveaways', title: 'Open giveaways', label: 'Giveaway', module: 'giveaways',
    readOnly: !session.giveawaysEnabled, items: giveaways,
  })
  const upcoming = session.updates?.manage(actor).filter(row => row.status === 'Scheduled')
    .sort((a, b) => a.scheduledAt! - b.scheduledAt! || a.id - b.id) ?? []
  if (session.updatesEnabled || upcoming.length) queues.push({
    id: 'updates', title: 'Scheduled updates', label: 'Update', module: 'updates',
    readOnly: !session.updatesEnabled,
    items: upcoming.map(item => ({
      target: { kind: 'update', id: item.id },
      schedule: { kind: 'publication', state: item.due ? 'Due now' : 'Scheduled', detail: item.input.title, at: item.scheduledAt! },
      status: (item.due ? 'Due now' : 'Scheduled') + ' · +' + item.scheduledAt + ' min · ' + item.input.title,
    })),
  })
  const pending = session.suggestions.queue(actor).filter(row => row.review)
  if (session.suggestionsEnabled || pending.length) queues.push({
    id: 'pendingSuggestions', title: 'Pending suggestions', label: 'Suggestion', module: 'suggestions',
    readOnly: !session.suggestionsEnabled,
    items: pending.map(({ id, status }) => ({ target: { kind: 'suggestion', id }, status })),
  })

  const drafts = session.knowledge.manage(actor).filter(item => !item.publication)
    .sort((a, b) => a.createdAt - b.createdAt || a.id - b.id)
  if (session.knowledgeEnabled || drafts.length) queues.push({
    id: 'articles', title: 'Article drafts', label: 'Article draft', module: 'knowledgeBase',
    readOnly: !session.knowledgeEnabled,
    items: drafts.map(({ id, revision }) => ({ target: { kind: 'article', id }, status: 'Draft · Revision ' + revision })),
  })

  const deadlines: Deadline[] = []
  for (const { id, title, startsAt, status } of events) {
    if (status === 'Upcoming') deadlines.push({ target: { kind: 'event', id }, title, at: startsAt, readOnly: disabled('events') })
  }
  for (const { id, question, closesAt, closed } of polls) {
    if (!closed) deadlines.push({ target: { kind: 'poll', id }, title: question, at: closesAt, readOnly: disabled('polls') })
  }
  deadlines.sort((a, b) => a.at - b.at || a.target.id - b.target.id)

  return {
    minute: cases.minute, queues, deadlines,
    workload: {
      total: queues.reduce((sum, queue) => sum + queue.items.length, 0),
      appeals: appeals.length, reports: reports.length, unassignedTickets: unassigned.length,
      assignedTickets: assigned.length,
    },
    activity: {
      closedTickets: desk.filter(ticket => ticket.closed).length,
      resolvedReports: history.filter(entry => entry.report && entry.type !== 'report').length,
      reviewedAppeals: history.filter(entry => entry.appeal?.outcome).length,
      warnings: history.filter(entry => entry.type === 'warning').length,
      timeouts: history.filter(entry => entry.type === 'timeout').length,
      registrations: events.reduce((sum, event) => event.status === 'Cancelled' ? sum : sum + event.attending, 0),
      waitlisted: events.reduce((sum, event) => event.status === 'Cancelled' ? sum : sum + event.waiting, 0),
      votes: polls.reduce((sum, poll) => sum + poll.total, 0),
    },
  }
}
