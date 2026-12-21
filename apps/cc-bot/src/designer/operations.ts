import { updateLabel, bugLabel, giveawayLabel, suggestionLabel } from '@reaperdxni/discord-community'
import type { OperationsSummary, OperationsTarget } from '../operations.ts'
import { node } from './dom.ts'

const names = { suggestion: 'Suggestion', bug: 'Bug', ticket: 'Ticket', case: 'Case', event: 'Event', poll: 'Poll', article: 'Article' }
const activityLabels: Record<keyof OperationsSummary['activity'], string> = {
  closedTickets: 'Tickets closed', resolvedReports: 'Reports resolved', reviewedAppeals: 'Appeals reviewed',
  warnings: 'Warnings issued', timeouts: 'Timeouts issued',
  registrations: 'Event registrations', waitlisted: 'Waitlist entries', votes: 'Votes cast',
}

function metric(label: string, value: number) {
  const pair = node('div')
  if (!value) pair.className = 'ops-zero'
  pair.append(node('dt', label), node('dd', String(value)))
  return pair
}

type Schedule = OperationsSummary['queues'][number]['items'][number]['schedule']

function scheduledDetail(button: HTMLButtonElement, { kind, state, detail, at }: NonNullable<Schedule>, minute: number) {
  const badge = node('span', state, 'ops-state')
  badge.dataset.state = state
  const heading = node('span', '', 'ops-timing')
  heading.append(badge)
  const remaining = at - minute
  if (kind === 'publication') {
    const timing = remaining > 0 ? 'In ' + remaining + ' min' : remaining < 0 ? -remaining + ' min overdue' : 'At deadline'
    heading.append(node('span', timing + ' · +' + at + ' min'))
    button.setAttribute('aria-description', timing)
  } else {
    const deadline = kind === 'start' ? 'Start' : 'End'
    const relative = remaining > 0 ? 'in ' + remaining + ' min' : remaining === 0 ? 'now'
      : -remaining + (kind === 'start' ? ' min overdue' : ' min ago')
    const timing = deadline + ' at minute ' + at + ' · ' + relative
    heading.append(node('span', timing))
    // Keep the record name stable while announcing a missed activation separately.
    const activation = kind === 'start' && remaining <= 0 ? state + '. ' : ''
    button.setAttribute('aria-description', activation + timing)
  }
  const content = node('span', '', 'ops-detail')
  content.append(heading, node('span', detail))
  return content
}

export function taskCount(total: number) {
  return total + (total === 1 ? ' open task' : ' open tasks')
}

export function drawOperations(view: HTMLElement, summary: OperationsSummary | null, open: (target: OperationsTarget) => void,
  selection: string, select: (value: string) => void) {
  view.replaceChildren()
  if (!summary) {
    const notice = node('div', '', 'ops-restricted')
    notice.setAttribute('role', 'status')
    notice.append(node('h2', 'Staff access required'),
      node('p', 'Choose an active staff profile under Act as to view queues, deadlines and activity.'))
    view.append(notice)
    return
  }

  const { workload, deadlines, minute, activity, queues } = summary
  function record(target: OperationsTarget, detail: string, readOnly: boolean, title?: string, schedule?: Schedule) {
    const button = node('button')
    button.type = 'button'
    const { kind, id } = target
    const label = kind === 'update' ? updateLabel(id) :
      kind === 'giveaway' ? giveawayLabel(id) :
      kind === 'bug' ? bugLabel(id) :
      kind === 'suggestion' ? suggestionLabel(id) : names[kind] + ' #' + id
    const text = node('span', '', 'ops-name')
    text.append(node('strong', label + (title ? ' · ' + title : '')))
    if (readOnly) text.append(node('small', 'Read only', 'ops-locked'))
    button.className = schedule || title ? 'ops-record ops-stacked' : 'ops-record'
    button.append(text, schedule ? scheduledDetail(button, schedule, minute) : node('span', detail, 'ops-detail'))
    button.setAttribute('aria-label', ['View ' + label, title, detail, readOnly && 'Read only'].filter(Boolean).join(', '))
    button.onclick = () => open(target)
    return button
  }

  const root = node('div', '', 'community-operations')
  const counts = node('dl', '', 'ops-counts')
  counts.setAttribute('aria-label', 'Open workload')
  counts.append(metric(workload.total === 1 ? 'Open task' : 'Open tasks', workload.total))
  for (const { id, label, items } of queues) {
    const pair = metric(items.length === 1 ? label : label + 's', items.length)
    if (id === 'urgentBugs' && items.length) pair.className = 'ops-urgent'
    counts.append(pair)
  }

  const tasks = node('section')
  tasks.append(node('h2', 'Priority queues'))
  const filter = node('select')
  filter.append(new Option('All queues', ''))
  const controls = node('div', '', 'ops-filter')
  const label = node('label', 'Filter by queue')
  label.append(filter)
  const clear = node('button', 'Clear filter')
  clear.type = 'button'
  controls.append(label, clear)
  const results = node('div')
  const feedback = node('p', '', 'ops-feedback')
  feedback.setAttribute('role', 'status')
  feedback.setAttribute('aria-atomic', 'true')
  tasks.append(controls, feedback, results)
  const groups = queues.map(queue => {
    filter.append(new Option(queue.title, queue.id))
    const group = node('div')
    group.dataset.queue = queue.id
    const heading = node('h3', queue.title)
    heading.append(node('span', String(queue.items.length)))
    if (queue.readOnly) heading.append(node('small', 'Module disabled', 'ops-locked'))
    group.append(heading)
    if (queue.id === 'urgentBugs' && queue.items.length) {
      group.append(node('p', 'Critical reports stay here even at a lower staff priority. Highest priority first, then oldest report.'))
    } else if (queue.items.length > 1) {
      if (queue.id === 'bugReview') group.append(node('p', 'Highest priority first, then oldest report.'))
      if (queue.id === 'giveaways') group.append(node('p', 'Ordered by the next start or end time.'))
      if (queue.id === 'updates') group.append(node('p', 'Scheduled updates show the earliest due time first. Times follow the simulation clock.'))
    }
    for (const { target, status, schedule } of queue.items) {
      group.append(record(target, status[0].toUpperCase() + status.slice(1), queue.readOnly, undefined, schedule))
    }
    return { queue, group }
  })
  results.append(...groups.map(({ group }) => group))
  function applyFilter() {
    const selected = queues.find(queue => queue.id === filter.value)
    clear.hidden = !selected
    for (const { group, queue } of groups) {
      group.hidden = selected ? selected !== queue : !queue.items.length
    }
    feedback.classList.toggle('ops-empty', selected ? !selected.items.length : !workload.total)
    if (!selected) {
      feedback.textContent = workload.total ? 'Showing ' + taskCount(workload.total) + ' across all queues.'
        : 'All caught up. New requests will appear here.'
      return
    }
    feedback.textContent = selected.items.length
      ? 'Showing ' + selected.items.length + ' of ' + taskCount(workload.total) + '.'
      : 'No open tasks in this queue.'
  }

  function changeFilter() {
    select(filter.value)
    applyFilter()
  }
  filter.onchange = changeFilter
  clear.onclick = () => {
    filter.value = ''
    filter.focus()
    changeFilter()
  }
  if (queues.some(queue => queue.id === selection)) filter.value = selection
  applyFilter()

  const schedule = node('section')
  schedule.append(node('h2', 'Events & polls'), node('p', 'Simulation minute ' + minute))
  if (!deadlines.length) schedule.append(node('p', 'No upcoming events or open polls.', 'ops-empty'))
  for (const { target, title, at, readOnly } of deadlines) {
    const action = target.kind === 'event' ? 'Starts' : 'Closes'
    schedule.append(record(target, action + ' in ' + (at - minute) + ' min', readOnly, title))
  }

  const report = node('section')
  report.append(node('h2', 'Activity report'), node('p', 'Totals visible to this profile in the current simulation.'))
  const totals = node('dl')
  for (const key of Object.keys(activityLabels) as (keyof typeof activityLabels)[]) {
    totals.append(metric(activityLabels[key], activity[key]))
  }
  report.append(totals)
  const side = node('div', '', 'ops-side')
  side.append(schedule, report)
  root.append(counts, tasks, side)
  view.append(root)
}
