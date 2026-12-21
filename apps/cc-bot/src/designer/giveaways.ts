import {
  giveawayInput, giveawayLabel, type GiveawayEvent, type Giveaways, type GiveawayView, type ManagedGiveaway,
} from '@reaperdxni/discord-community'
import { giveawaySummary } from '../operations.ts'
import { node } from './dom.ts'
import { type Button, cancelled, clockQuestion, field, input, panel, PracticeFieldError, remember } from './practice-controls.ts'

export type GiveawayControls = {
  giveaways: Giveaways
  actor: string
  staff: boolean
  muted: boolean
  enabled: boolean
  roles: readonly { id: string, name: string }[]
  latestEnd: number
  minute: number
  advance: (minutes: number) => void
  button: Button
}

const detail = 'giveaway-detail'
const selections = new WeakMap<Giveaways, Map<string, number | 'new'>>()

// The staff workspace selects a record before rendering. Always resolve it from the actor's current view.
export function openGiveaway(giveaways: Giveaways, actor: string, id: number | 'new') {
  let profiles = selections.get(giveaways)
  if (!profiles) {
    profiles = new Map()
    selections.set(giveaways, profiles)
  }
  profiles.set(actor, id)
  return detail
}

function minuteLabel(value: number) {
  return '+' + value + ' min'
}

function numberBox(value: number, min: number, max = Number.MAX_SAFE_INTEGER) {
  const box = node('input')
  box.type = 'number'
  box.required = true
  box.min = String(min)
  box.max = String(max)
  box.value = String(value)
  return box
}

function composer({ actor, giveaways, roles, minute, latestEnd, button }: GiveawayControls) {
  const card = panel('New giveaway')
  card.dataset.result = detail
  const title = input(100, 'Harvest festival')
  const prize = input(500, 'Fictional orchard badge')
  title.required = prize.required = true
  const start = numberBox(minute, minute)
  const end = numberBox(minute + 60, minute + 1)
  const winners = numberBox(1, 1, 100)
  const timing = node('div', '', 'giveaway-fields')
  timing.append(field('Start minute', start), field('End minute', end), field('Winners (1–100)', winners))
  card.append(node('p', 'Only staff can see drafts. Use fictional prizes and never enter a prize key.'),
    field('Title', title), field('Prize description', prize),
    node('small', 'The shared clock is at ' + minuteLabel(minute) + '. Use minutes from the start of the simulation.'),
    timing)

  // A single choice per stable role ID keeps the required and excluded sets disjoint.
  const restrictions = node('fieldset')
  const options = node('div', '', 'giveaway-fields')
  restrictions.append(node('legend', 'Participation rules'),
    node('small', 'Members need every required role. Any excluded role blocks entry. Eligibility is checked again at the draw.'), options)
  const rules = roles.map(({ id, name }) => {
    const box = node('select')
    box.add(new Option('No restriction', ''))
    box.add(new Option('Required', 'required'))
    box.add(new Option('Excluded', 'excluded'))
    options.append(field(name, box))
    return { id, box, clear: remember(actor, 'giveaway-role-' + id, box) }
  })
  if (roles.length) card.append(restrictions)
  const clear = remember(actor, 'new-giveaway', title, prize, start, end, winners)
  const selected = (value: string) => rules.filter(rule => rule.box.value === value).map(rule => rule.id)
  card.append(button('Save draft', () => {
    if (end.valueAsNumber > latestEnd) {
      throw new PracticeFieldError(end, 'Choose an end minute no later than ' + latestEnd + ' within the exercise action limit.')
    }
    const parsed = giveawayInput.safeParse({
      title: title.value, prize: prize.value, startsAt: start.valueAsNumber, endsAt: end.valueAsNumber,
      winnerCount: winners.valueAsNumber, requiredRoleIds: selected('required'), excludedRoleIds: selected('excluded'),
    })
    if (!parsed.success || start.valueAsNumber < minute) {
      const problem = parsed.error?.issues[0].path[0]
      if (problem === 'title') throw new PracticeFieldError(title, 'Enter a visible title of 1–100 characters on one line.')
      if (problem === 'prize') throw new PracticeFieldError(prize, 'Describe a fictional prize in 1–500 characters on one line.')
      if (!start.validity.valid) throw new PracticeFieldError(start, 'Enter a whole start minute of ' + minute + ' or later.')
      if (!end.validity.valid || end.valueAsNumber <= start.valueAsNumber) {
        throw new PracticeFieldError(end, 'Enter a whole end minute after the start minute.')
      }
      throw new PracticeFieldError(winners, 'Choose between 1 and 100 winners using a whole number.')
    }
    const id = giveaways.create(actor, parsed.data)
    clear()
    for (const rule of rules) rule.clear()
    return { focus: openGiveaway(giveaways, actor, id), announcement: giveawayLabel(id) + ' saved as a private draft.' }
  }, 'primary'))
  return card
}

function entryControls({ actor, giveaways, button, minute, enabled, muted }: GiveawayControls, item: GiveawayView) {
  const box = node('section', '', 'giveaway-section')
  box.append(node('h3', 'Your entry'))
  if (item.entered) box.append(node('strong', 'You entered this giveaway.'))
  else if (!enabled || muted) box.append(node('p', 'You have no entry for this giveaway.'))
  if (minute >= item.input.endsAt) box.append(node('p', 'Entries and withdrawals are closed.'))
  else if (enabled && !muted) {
    if (!item.eligible) box.append(node('p', 'Ineligible. Your roles do not meet the participation rules.', 'giveaway-notice'))
    else if (!item.entered) box.append(node('p', 'You meet the participation rules.'))
    if (item.status === 'Scheduled') box.append(node('p', 'Waiting for staff to activate this giveaway.'))
  }
  if (enabled && !muted && (item.canEnter || item.canWithdraw)) {
    const action = item.canEnter ? 'enter' : 'withdraw'
    const change = button(item.canEnter ? 'Enter giveaway' : 'Withdraw entry', () => {
      giveaways[action](actor, item.id, item.entryRevision)
      return { focus: 'giveaway-entry', announcement: item.label + (item.canEnter ? ' entered.' : ' entry withdrawn.') }
    }, item.canEnter ? 'primary' : '')
    change.dataset.result = 'giveaway-entry'
    box.append(change)
  }
  return box
}

function history(events: GiveawayEvent[]) {
  const log = node('details', '', 'giveaway-history')
  log.append(node('summary', 'Staff history · ' + events.length + (events.length === 1 ? ' action' : ' actions')))
  const list = node('ol')
  const labels = {
    create: 'Saved draft', schedule: 'Scheduled', activate: 'Activated', end: 'Ended', cancel: 'Cancelled',
    enter: 'Entered', withdraw: 'Withdrew', draw: 'Draw', reroll: 'Reroll',
  }
  for (const event of events.toReversed()) {
    const row = node('li')
    row.append(node('small', minuteLabel(event.at) + ' · ' + event.actor), node('strong', labels[event.type]))
    if (event.type === 'draw' || event.type === 'reroll') {
      row.append(' · ' + event.eligible.length + ' eligible · Winners — ' + event.winners.join(', '))
      if (event.type === 'reroll') row.append(node('p', 'Reason — ' + event.reason))
    }
    list.append(row)
  }
  log.append(list)
  return log
}

function reroll({ actor, giveaways, button }: GiveawayControls, item: ManagedGiveaway) {
  const box = node('div', '', 'giveaway-reroll')
  const reason = input(500, 'Why do you need a new draw?')
  reason.required = true
  const clear = remember(actor, 'giveaway-reroll-' + item.id + '-' + item.revision, reason)
  const help = node('small', 'This replaces all current winners. Previous winners cannot win again. Only staff see the reason.')
  help.id = 'giveaway-reroll-help'
  reason.setAttribute('aria-describedby', help.id)
  box.append(field('Reroll reason', reason), help, button('Reroll winners', () => {
    if (!reason.value.trim()) throw new PracticeFieldError(reason, 'Enter a reason for replacing the winners.')
    if (!confirm('Replace all winners of ' + item.label + '? The previous result and your reason will stay in staff history.')) return cancelled
    giveaways.reroll(actor, item.id, item.revision, reason.value)
    clear()
    return { announcement: item.label + ' rerolled. The previous result is in staff history.' }
  }))
  return box
}

function staffControls(controls: GiveawayControls, item: ManagedGiveaway) {
  const { actor, giveaways, minute, advance, enabled, button } = controls
  const { id, label, revision, input, status, eligibleCount } = item
  const box = node('section', '', 'giveaway-section')
  box.append(node('h3', enabled && status !== 'Cancelled' ? 'Staff controls' : 'Staff details'))
  if (item.winners.length) box.append(node('strong', 'Current winners · ' + item.winners.join(', ')))
  const short = eligibleCount < input.winnerCount && (status === 'Ended' || status === 'Drawn')
  if (status !== 'Cancelled' && status !== 'Draft' && !(enabled && short)) {
    box.append(node('p', eligibleCount + (status === 'Drawn' ? ' eligible for a reroll.' : ' eligible for the draw.')))
  }
  if (enabled) {
    const row = node('div', '', 'actions')
    function transition(action: 'schedule' | 'activate' | 'end' | 'cancel' | 'draw', text: string, warning: string) {
      row.append(button(text, () => {
        if (!confirm(text + ' · ' + label + '? ' + warning)) return cancelled
        giveaways[action](actor, id, revision)
        const messages = { schedule: 'scheduled.', activate: 'open for entries.', end: 'ended.', cancel: 'cancelled.', draw: 'winners selected.' }
        return { announcement: label + ' ' + messages[action] }
      }, action === 'cancel' ? '' : 'primary'))
    }
    if (item.canSchedule) transition('schedule', 'Schedule giveaway', 'Members will see the prize, rules and times.')
    if (item.canActivate) transition('activate', 'Activate giveaway', 'Members will see the giveaway and can enter now.')
    if (item.canEnd) transition('end', 'End giveaway', 'This records the end of registration. Drawing winners is a separate step.')
    if (item.canDraw) transition('draw', 'Draw winners', 'Eligibility will be checked again. Members will see their results.')
    if (item.canCancel) transition('cancel', 'Cancel giveaway', 'This cannot be undone. No winners will be selected.')
    if (row.childElementCount) box.append(row)
    if (status === 'Scheduled' || status === 'Active') {
      const minutes = Math.min(1440, (status === 'Scheduled' ? input.startsAt : input.endsAt) - minute)
      if (minutes > 0) {
        box.append(node('small', 'The shared clock also affects other giveaways, events, polls and timeouts.'),
          button('Advance clock by ' + minutes + ' min', () => {
            if (!confirm(clockQuestion(minute, minute + minutes))) return cancelled
            advance(minutes)
            return { announcement: 'Shared clock advanced to ' + minuteLabel(minute + minutes) + '.' }
          }))
      }
    }
    if (status === 'Draft' && minute >= input.endsAt) {
      box.append(node('p', 'The draft expired. Cancel it and create another giveaway.', 'giveaway-notice'))
    }
    if (short) {
      const advice = status === 'Drawn' ? 'Previous winners cannot win again.' : 'Check timeouts or cancel the giveaway.'
      box.append(node('p', 'Not enough eligible participants. ' + input.winnerCount + ' needed, ' +
        eligibleCount + ' available. ' + advice, 'giveaway-notice'))
    }
    if (item.canReroll) box.append(reroll(controls, item))
  }
  box.append(history(giveaways.history(actor, id)))
  return box
}

function giveawayCard(controls: GiveawayControls, item: GiveawayView | ManagedGiveaway) {
  const { input, status, participantCount } = item
  const card = panel(item.label + ' · ' + input.title)
  card.dataset.result = detail
  const meta = node('div', '', 'activity-meta')
  meta.append(node('span', status, 'activity-state' + (status === 'Active' ? ' active' : '')),
    node('span', participantCount + (participantCount === 1 ? ' participant' : ' participants')),
    node('span', input.winnerCount + (input.winnerCount === 1 ? ' winner' : ' winners')))
  const facts = node('dl', '', 'giveaway-facts')
  function fact(name: string, value: string) {
    const group = node('div')
    group.append(node('dt', name), node('dd', value))
    facts.append(group)
  }
  const names = (ids: string[]) => ids.map(id => controls.roles.find(role => role.id === id)?.name ?? id).join(', ')
  fact('Fictional prize', input.prize)
  fact('Entry window', minuteLabel(input.startsAt) + ' to ' + minuteLabel(input.endsAt))
  if (input.requiredRoleIds.length) fact('Required roles (all)', names(input.requiredRoleIds))
  if (input.excludedRoleIds.length) fact('Excluded roles (any)', names(input.excludedRoleIds))
  if (!input.requiredRoleIds.length && !input.excludedRoleIds.length) fact('Roles', 'No role restrictions')
  card.append(meta, facts)
  if (item.announcement) card.append(node('div', item.announcement, 'giveaway-announcement'))
  if ('revision' in item) card.append(staffControls(controls, item))
  if (status !== 'Draft' && status !== 'Drawn' && status !== 'Cancelled') card.append(entryControls(controls, item))
  if (status === 'Cancelled') card.append(node('p', 'Cancelled. No winners will be selected.'))
  return card
}

export function drawGiveaways(view: HTMLElement, controls: GiveawayControls, requestedId?: number) {
  const { actor, giveaways, button, staff, enabled, muted } = controls
  view.replaceChildren()
  view.classList.add('giveaway-view')
  const manage = staff && !muted
  if (manage && requestedId !== undefined) openGiveaway(giveaways, actor, requestedId)
  const rows = (manage ? giveaways.manage(actor) : giveaways.list(actor)).reverse()
  const selection = selections.get(giveaways)?.get(actor)
  const creating = enabled && manage && (!rows.length || selection === 'new')
  const current = creating ? undefined : rows.find(item => item.id === selection) ?? rows[0]

  if (!enabled || muted) view.append(node('p', enabled ? 'Giveaways are read-only during a timeout.'
    : 'Giveaways disabled. Existing giveaways are read-only.', 'giveaway-notice'))
  const layout = node('div', '', 'giveaway-layout')
  const sidebar = panel(manage ? 'All giveaways' : 'Community giveaways')
  if (manage && enabled) sidebar.append(button('New giveaway', () => openGiveaway(giveaways, actor, 'new'), 'primary'))
  const list = node('div', '', 'giveaway-list')
  for (const item of rows) {
    const row = button(item.label + ' · ' + item.input.title, () => openGiveaway(giveaways, actor, item.id), 'ticket-row')
    row.setAttribute('aria-pressed', String(current?.id === item.id))
    row.append(node('small', giveawaySummary(item, controls.minute) + (item.entered && item.status === 'Active' ? ' · Entered' : '')))
    list.append(row)
  }
  if (rows.length) sidebar.append(list)
  else sidebar.append(node('p', !enabled ? 'No saved giveaways for this profile.'
    : manage ? 'Save a draft to start your first giveaway.' : 'No public giveaways yet. Staff can schedule or activate a draft.'))
  layout.append(sidebar)
  if (creating) layout.append(composer(controls))
  if (current) layout.append(giveawayCard(controls, current))
  view.append(layout)
}
