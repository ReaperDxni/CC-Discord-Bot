import type { createPractice } from '../practice.ts'
import { get, node } from './dom.ts'
import { clockButton, decisionButton, disableControls, field, input, message, panel, remember, type Button } from './practice-controls.ts'

type Session = ReturnType<typeof createPractice>
type Profile = Session['profiles'][number]

function numberBox(value: number, max: number) {
  const box = input(4, '')
  box.type = 'number'
  box.min = '1'
  box.max = String(max)
  box.value = String(value)
  return box
}

function badge(text: string, active: boolean) {
  return node('span', text, active ? 'activity-state active' : 'activity-state')
}

function identifyActivity(card: HTMLElement, kind: 'Event' | 'Poll', id: number, multiple: boolean) {
  const key = kind.toLowerCase() + '-' + id
  card.dataset.result = key
  const badge = node('span', kind + ' ', 'record-number')
  badge.id = key + '-label'
  const number = node('span', '#' + id)
  number.id = key + '-number'
  badge.append(number)
  card.querySelector('h2')!.prepend(badge, ' ')
  if (!multiple) return
  // Keep the original label, including the current vote count, and add its record number.
  card.querySelectorAll('button').forEach((action, index) => {
    action.id = key + '-action-' + index
    const suffix = action.textContent.endsWith(' ' + kind.toLowerCase()) ? number : badge
    action.setAttribute('aria-labelledby', action.id + ' ' + suffix.id)
  })
}

function empty(title: string, staff: boolean, enabled: boolean) {
  const card = panel(title)
  if (!enabled) return card
  card.append(node('p', staff ? 'Use the form to create the first example.' :
    'Select a staff profile under Act as to create an example. Switch back to participate.'))
  return card
}

export function drawActivities(session: Session, profile: Profile, button: Button) {
  const { activities, cases } = session
  const actor = profile.id
  const muted = cases.muted(actor)
  const staff = profile.staff && !muted
  const modules = BOT_RUNTIME?.config.modules
  const eventsEnabled = modules?.events !== false
  const pollsEnabled = modules?.polls !== false

  const events = get('events-view')
  const calendar = node('div', '', 'activity-list')
  if (staff) {
    const form = panel('Schedule an event')
    const title = input(100, 'Weekend challenge')
    const capacity = numberBox(5, 500)
    const start = numberBox(60, 1440)
    const clear = remember(actor, 'new-event', title, capacity, start)
    form.append(field('Event title', title), field('Places', capacity), field('Starts in minutes', start),
      button('Create event', () => {
        const id = activities.schedule(actor, {
          title: title.value, capacity: capacity.valueAsNumber, startsIn: start.valueAsNumber,
        })
        clear()
        return 'event-' + id
      }, 'primary'), node('small', 'The waitlist fills open places in registration order. Advancing the clock also affects polls and timeouts.'))
    if (!eventsEnabled) disableControls(form)
    events.append(form)
  }
  const scheduled = activities.events(actor)
  for (const event of scheduled) {
    const card = panel(event.title)
    const open = event.status === 'Upcoming'
    const line = node('div', '', 'activity-meta')
    line.append(badge(open ? 'Starts in ' + (event.startsAt - cases.minute) + ' min' : event.status, open),
      node('span', event.attending + ' / ' + event.capacity + ' going · ' + event.waiting + ' waiting'))
    card.append(line)
    if (event.roster?.length) {
      card.append(node('div', 'Going · ' + event.roster.slice(0, event.capacity).join(', ')))
      if (event.waiting) card.append(node('div', 'Waitlist · ' + event.roster.slice(event.capacity).join(', ')))
    }
    const actions = node('div', '', 'actions')
    if (open && event.place) actions.append(badge(event.place, true))
    if (open && !muted) {
      const registration = event.place
        ? button('Leave event', () => activities.leave(actor, event.id))
        : button(event.attending === event.capacity ? 'Join waitlist' : 'Join event',
          () => activities.register(actor, event.id), 'primary')
      registration.dataset.result = 'registration-' + event.id
      actions.append(registration)
      if (staff) actions.append(decisionButton(button, 'Cancel event', () => ({
        question: 'Cancel event #' + event.id + ' “' + event.title + '”? Registration will close and this cannot be undone.',
        commit: () => activities.cancel(actor, event.id),
      })))
      if (!eventsEnabled) disableControls(actions)
      if (staff) actions.append(clockButton(button, cases, actor, event.startsAt))
    }
    if (actions.childElementCount) card.append(actions)
    identifyActivity(card, 'Event', event.id, scheduled.length > 1)
    calendar.append(card)
  }
  if (!calendar.childElementCount) calendar.append(empty('No events scheduled', staff, eventsEnabled))
  events.append(calendar)

  const polls = get('polls-view')
  const ballots = node('div', '', 'activity-list')
  if (staff) {
    const form = panel('Create a poll')
    const question = input(160, 'Which map should we play?')
    const options = message('Forest\nCoast\nCity')
    options.rows = 4
    const duration = numberBox(30, 1440)
    const clear = remember(actor, 'new-poll', question, options, duration)
    form.append(field('Question', question), field('Options · one per line', options),
      field('Voting time in minutes', duration),
      button('Create poll', () => {
        const id = activities.ask(actor, {
          question: question.value, options: options.value.trim().split('\n'), closesIn: duration.valueAsNumber,
        })
        clear()
        return 'poll-' + id
      }, 'primary'), node('small', 'Use 2–8 options. Each account gets one vote. Advancing the clock also affects events and timeouts.'))
    if (!pollsEnabled) disableControls(form)
    polls.append(form)
  }
  const questions = activities.polls(actor)
  for (const poll of questions) {
    const card = panel(poll.question)
    const line = node('div', '', 'activity-meta')
    line.append(badge(poll.closed ? 'Closed' : 'Closes in ' + (poll.closesAt - cases.minute) + ' min', !poll.closed),
      node('span', poll.total + (poll.total === 1 ? ' vote' : ' votes')))
    card.append(line)
    for (const [index, option] of poll.options.entries()) {
      const percent = poll.total ? Math.round(option.count * 100 / poll.total) : 0
      const choice = button('', () => activities.vote(actor, poll.id, index), 'vote')
      choice.setAttribute('aria-pressed', String(index === poll.selected))
      choice.disabled = !pollsEnabled || muted || poll.closed
      const bar = node('span', '', 'vote-bar')
      bar.style.width = percent + '%'
      choice.append(bar, node('span', option.label), node('span', option.count + ' · ' + percent + '%', 'push'))
      card.append(choice)
    }
    if (!poll.closed && !muted) {
      const actions = node('div', '', 'actions')
      if (poll.selected !== null) actions.append(button('Withdraw vote', () => activities.vote(actor, poll.id, null)))
      if (staff) actions.append(decisionButton(button, 'Close poll', () => ({
        question: 'Close poll #' + poll.id + ' “' + poll.question + '”? Members will no longer be able to vote or change their votes.',
        commit: () => activities.close(actor, poll.id),
      })))
      if (!pollsEnabled) disableControls(actions)
      if (staff) actions.append(clockButton(button, cases, actor, poll.closesAt))
      if (actions.childElementCount) card.append(actions)
    }
    identifyActivity(card, 'Poll', poll.id, questions.length > 1)
    ballots.append(card)
  }
  if (!ballots.childElementCount) ballots.append(empty('No polls yet', staff, pollsEnabled))
  polls.append(ballots)
}
