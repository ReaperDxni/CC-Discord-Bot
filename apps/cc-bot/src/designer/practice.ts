import { drawUpdates, openUpdate } from './updates.ts'
import { drawSelfRoles } from './self-roles.ts'
import { drawGiveaways } from './giveaways.ts'
import { drawSuggestions } from './suggestions.ts'
import { searchKnowledge } from '@reaperdxni/discord-community'
import { drawBugs } from './bugs.ts'
import { drawKnowledge, ticketAssistance } from './knowledge.ts'
import { SetupError, type Config } from '@reaperdxni/discord-core'
import type { PermissionFixture } from '@reaperdxni/discord-core/permissions'
import { categories, type Ticket } from '@reaperdxni/discord-tickets'
import { practiceByteLimit } from '../practice-session.ts'
import { createPractice } from '../practice.ts'
import { operationsSummary, type OperationsTarget } from '../operations.ts'
import { drawOperations, taskCount } from './operations.ts'
import {
  type ActionResult, cancelled, clearFieldError, disableControls, field, input, message, panel, PracticeFieldError,
  checkEditorDraft, hasDrafts, readText, remember, resetDrafts,
} from './practice-controls.ts'
import { drawActivities } from './activities.ts'
import { drawModeration, revealSelectedCase } from './moderation.ts'
import { download, get, node } from './dom.ts'

declare const PERMISSION_FIXTURE: PermissionFixture
declare const REPOSITORY_CONFIG: Config
const modules = BOT_RUNTIME?.config.modules
const operator = get('operator') as HTMLSelectElement
const error = get('practice-error')
const support = get('tickets-view')
const moderation = get('moderation-view')
let queueFilter = ''
const workload = get('workload-view')
const practiceViews = [support, moderation, workload, get('events-view'), get('polls-view'),
  get('updates-view'), get('self-roles-view'), get('giveaways-view'), get('suggestions-view'), get('bugs-view'), get('knowledge-view')]
const shortcut = get('open-workload')
const feedback = get('workload-status')
let protectionError = false
moderation.addEventListener('input', event => {
  clearFieldError()
  if (protectionError && event.target instanceof Element && event.target.closest('.protection')) {
    error.textContent = ''
    protectionError = false
  }
})
type Session = ReturnType<typeof createPractice>
let session: Session | undefined
let layout: Config
let selected: number | undefined

function fail(problem: unknown, source?: HTMLElement) {
  protectionError = !!source?.closest('.protection')
  error.textContent = problem instanceof SetupError ? problem.message : 'Unable to run this exercise.'
}

function focusResult(result: string) {
  const card = document.querySelector<HTMLElement>('[data-result="' + result + '"]')
  const destination = card?.matches('button:enabled') ? card : card?.querySelector<HTMLElement>('h2, strong')
  if (destination?.getClientRects().length) {
    if (destination !== card) destination.tabIndex = -1
    const activity = destination.closest('.activity-list .practice-card')
    if (activity) {
      activity.parentElement!.querySelector('[aria-current]')?.removeAttribute('aria-current')
      activity.setAttribute('aria-current', 'true')
      if (destination.matches('h2')) activity.scrollIntoView({ block: 'nearest' })
    }
    destination.focus()
  }
}

function openRecord({ kind, id }: OperationsTarget) {
  if (kind === 'update') {
    if (!session?.updates) return
    openUpdate(session.updates, operator.value, id)
    get('updates').click()
    draw()
    return focusResult('update-detail')
  }
  if (kind === 'giveaway') {
    get('giveaways').click()
    draw(undefined, undefined, undefined, undefined, id)
    return focusResult('giveaway-detail')
  }
  if (kind === 'suggestion') {
    get('suggestions').click()
    draw(undefined, undefined, undefined, id)
    return focusResult('suggestion-detail')
  }
  if (kind === 'bug') {
    get('bugs').click()
    draw(undefined, undefined, id)
    return focusResult('bug-detail')
  }
  if (kind === 'article') {
    get('knowledge').click()
    draw(undefined, id)
    return focusResult('knowledge-editor')
  }
  const tabs = { ticket: 'tickets', case: 'moderation', event: 'events', poll: 'polls' }
  if (kind === 'ticket') selected = id
  if (kind === 'ticket' || kind === 'case') draw(kind === 'case' ? id : undefined)
  get(tabs[kind]).click()
  focusResult(kind === 'ticket' ? 'ticket' : kind + '-' + id)
}

function button(label: string, run: () => ActionResult, style = '', refresh = true) {
  const b = node('button', label, style)
  b.type = 'button'
  function clearFeedback() {
    error.textContent = ''
    clearFieldError()
    feedback.textContent = ''
  }
  b.onclick = () => {
    try {
      const result = run()
      if (result === cancelled) {
        b.focus()
        return
      }
      clearFeedback()
      if (!refresh) return
      const focus = (typeof result === 'object' ? result.focus : result) ??
        b.closest<HTMLElement>('[data-result]')?.dataset.result
      const total = draw()
      if (focus) focusResult(focus)
      if (typeof result === 'object') {
        feedback.textContent = result.announcement + (total === undefined ? '' : ' ' + taskCount(total) + ' remaining.')
      }
    } catch (problem) {
      clearFeedback()
      if (problem instanceof PracticeFieldError) return problem.show()
      fail(problem, b)
      error.tabIndex = -1
      error.focus()
    }
  }
  return b
}

function knowledgeControls(sim: Session, actor: string, staff: boolean) {
  return { knowledge: sim.knowledge, search: searchKnowledge, actor, staff,
    muted: sim.cases.muted(actor), enabled: sim.knowledgeEnabled, button }
}

function newTicket(sim: Session, actor: string, staff: boolean) {
  const { tickets } = sim
  const card = panel('New ticket')
  const type = node('select')
  for (const name of categories) type.add(new Option(name, name))
  const subject = input(100, 'What do you need help with?')
  const body = message('Describe the issue using fictional details.')
  card.dataset.result = 'ticket'
  const clear = remember(actor, 'new-ticket', type, subject, body)
  card.append(field('Request type', type), field('Subject', subject), field('Message', body),
    ticketAssistance(knowledgeControls(sim, actor, staff), type, subject, body),
    button('Open ticket', () => {
      selected = tickets.open(actor, { category: categories[type.selectedIndex], subject: subject.value, message: body.value })
      clear()
      return { announcement: 'Ticket #' + selected + ' opened.' }
    }, 'primary'), node('small', 'Only the requester and sample staff see the conversation.'))
  if (modules?.tickets === false) disableControls(card)
  return card
}

function conversation({ tickets, cases }: Session, actor: string, staff: boolean, ticket: Ticket) {
  const { id, assigned, requester, closed } = ticket
  const card = panel('#' + id + ' · ' + ticket.subject)
  card.dataset.result = 'ticket'
  card.append(node('small', [ticket.category, 'From ' + requester,
    closed ? 'Closed' : assigned ? 'Assigned to ' + assigned : 'Unassigned'].join(' · ')))
  const log = node('div', '', 'ticket-log')
  const labels = { open: 'opened', claim: 'claimed', reply: 'replied', release: 'released', close: 'closed', reopen: 'reopened' }
  for (const event of ticket.history) {
    const row = node('div')
    row.append(node('small', event.actor + ' · ' + labels[event.type]))
    if ('message' in event) row.append(node('div', event.message))
    log.append(row)
  }
  card.append(log)
  requestAnimationFrame(() => { log.scrollTop = log.scrollHeight })
  const actions = node('div', '', 'actions')
  const canWork = staff && actor !== requester && !cases.muted(actor)
  if (canWork && closed) {
    actions.append(button('Reopen', () => {
      tickets.act(actor, id, { type: 'reopen' })
      return { announcement: 'Ticket #' + id + ' reopened.' }
    }))
  } else if (canWork && !assigned) {
    actions.append(button('Claim ticket', () => {
      tickets.act(actor, id, { type: 'claim' })
      return { announcement: 'Ticket #' + id + ' claimed.' }
    }, 'primary'))
  } else if (!closed && !cases.muted(actor) && (actor === requester || actor === assigned)) {
    const text = message('Write a reply')
    card.append(field('Reply', text))
    const clearReply = remember(actor, 'reply-' + id, text)
    actions.append(button('Send reply', () => {
      tickets.act(actor, id, { type: 'reply', message: text.value })
      clearReply()
    }, 'primary'))
    if (actor === assigned) {
      actions.append(button('Release', () => {
        tickets.act(actor, id, { type: 'release' })
        return { announcement: 'Ticket #' + id + ' released.' }
      }))
      const reason = input(500, 'How was this resolved?')
      const close = node('div', '', 'case-reason')
      const clearResolution = remember(actor, 'resolution-' + id, reason)
      close.append(field('Resolution', reason),
        button('Close ticket', () => {
          tickets.act(actor, id, { type: 'close', message: readText(reason, 'a resolution') })
          clearResolution()
          return { announcement: 'Ticket #' + id + ' closed.' }
        }))
      card.append(actions, close)
    }
  }
  if (!actions.parentNode) card.append(actions)
  if (modules?.tickets === false) disableControls(card)
  card.append(button('Export transcript', () => {
    const transcript = tickets.transcript(actor, id)
    download('ticket-' + id + '.json', JSON.stringify({ offline: true, ticket: transcript }, null, 2) + '\n')
  }, 'quiet', false))
  return card
}

function drawTickets(sim: Session, actor: string, staff: boolean) {
  const { cases, tickets } = sim
  const list = tickets.list(actor)
  const inbox = panel(staff ? 'Support queue' : 'My tickets')
  function selectTicket(id?: number) {
    selected = id
    return 'ticket'
  }
  if (!cases.muted(actor) && modules?.tickets !== false) inbox.append(button('New ticket', () => selectTicket(), 'primary'))
  if (!list.length) inbox.append(node('p', 'No tickets yet.'))
  for (const item of list) {
    const row = button('#' + item.id + ' · ' + item.subject, () => selectTicket(item.id), 'ticket-row')
    row.setAttribute('aria-pressed', String(item.id === selected))
    row.append(node('small', item.requester + ' · ' + (item.closed ? 'Closed' : item.assigned ?? 'Open')))
    inbox.append(row)
  }
  support.append(inbox)
  if (selected !== undefined && list.some(item => item.id === selected)) {
    support.append(conversation(sim, actor, staff, tickets.transcript(actor, selected)))
  } else if (cases.muted(actor)) {
    support.append(panel('Tickets are read-only during a timeout.'))
  } else {
    support.append(newTicket(sim, actor, staff))
  }
}

const backups = get('practice-backups') as HTMLDetailsElement
const status = get('practice-status')
const file = get('practice-file') as HTMLInputElement
function storageKey(config = layout) {
  return JSON.stringify(['cc-practice', location.pathname, config.server.name])
}
function withStaff(action: (active: Session) => void) {
  error.textContent = status.textContent = ''
  if (!session || backups.hidden || !session.profiles.some(p => p.id === operator.value && p.staff) ||
      session.cases.muted(operator.value)) return
  try { action(session) }
  catch (problem) {
    feedback.textContent = ''
    fail(problem instanceof SetupError ? problem : new SetupError('Local storage unavailable. Try exporting a file.'))
    error.scrollIntoView({ block: 'nearest' })
  }
}
function restore(source: string) {
  const next = createPractice(layout, PERMISSION_FIXTURE, source, BOT_RUNTIME)
  const count = next.progress.count
  if (!confirm('Replace the current exercise with ' + count + (count === 1 ? ' action' : ' actions') +
    ' at +' + next.cases.minute + ' min?')) return
  queueFilter = ''
  session = next
  selected = next.tickets.list(operator.value)[0]?.id
  resetDrafts()
  draw()
  status.textContent = 'Simulation restored.'
}
function incompatibleSave(reason: string) {
  return new SetupError('Simulation not saved. ' + reason + ' Any previous save is unchanged. ' +
    'Use Export simulation to keep a private copy and import it with a compatible layout.')
}
function checkReplay(config: Config, source: string) {
  try { createPractice(config, PERMISSION_FIXTURE, source, BOT_RUNTIME) }
  catch {
    const target = config === layout ? 'The current layout' : 'The bundled layout used after reload'
    throw incompatibleSave(target + ' cannot replay all actions. Check destinations, channel permissions and sample profiles.')
  }
}
get('save-practice').onclick = () => withStaff(active => {
  const key = storageKey()
  if (key !== storageKey(REPOSITORY_CONFIG)) {
    throw incompatibleSave('After reload, Resume saved will look under a different server name.')
  }
  const previous = localStorage.getItem(key)
  const source = active.progress.serialize()
  // Resume uses the current layout, but reloading the page discards layout edits.
  checkReplay(layout, source)
  if (layout !== REPOSITORY_CONFIG) checkReplay(REPOSITORY_CONFIG, source)
  if (previous !== null && !confirm('Replace the previous browser save for this simulation?')) return
  if (localStorage.getItem(key) !== previous) throw new SetupError('Local save changed. Try again.')
  localStorage.setItem(key, source)
  status.textContent = 'Simulation saved in this browser.'
})
get('resume-practice').onclick = () => withStaff(() => {
  const saved = localStorage.getItem(storageKey())
  if (saved === null) throw new SetupError('No local simulation saved for this server.')
  restore(saved)
})
get('forget-practice').onclick = () => withStaff(() => {
  const key = storageKey()
  const previous = localStorage.getItem(key)
  if (previous === null || !confirm('Remove the browser save? Your current exercise stays open.')) return
  if (localStorage.getItem(key) !== previous) throw new SetupError('Local save changed. Try again.')
  localStorage.removeItem(key)
  status.textContent = 'Local save removed.'
})
get('export-practice').onclick = () => withStaff(active => download('simulation.json', active.progress.serialize()))
get('import-practice').onclick = () => withStaff(() => file.click())
file.onchange = async () => {
  const input = file.files?.[0]
  file.value = ''
  if (!input) return
  const current = session
  const before = current?.progress.count
  const config = layout
  const actor = operator.value
  const stillCurrent = () => config === layout && current === session &&
    current?.progress.count === before && actor === operator.value
  try {
    if (input.size > practiceByteLimit) throw new SetupError('Simulation file exceeds 800 KB.')
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await input.arrayBuffer())
    if (stillCurrent()) withStaff(() => restore(text))
  } catch (problem) {
    if (stillCurrent()) withStaff(() => {
      throw problem instanceof SetupError ? problem : new SetupError('Cannot read simulation. Choose a valid UTF-8 file.')
    })
  }
}

// A session with recorded actions already requires confirmation. Before its first
// action, track custom editors across redraws, profile changes and field resets.
function checkEditors() {
  if (!session || session.progress.count) return
  checkEditorDraft(operator.value, 'protection-rules', moderation.querySelector('.protection details'))
  checkEditorDraft(operator.value, 'update-composer', get('updates-view').querySelector('[data-result="update-detail"]'))
}
for (const view of [moderation, get('updates-view')]) {
  view.addEventListener('input', checkEditors)
  view.addEventListener('click', checkEditors)
}

function draw(requestedCase?: number, requestedArticle?: number, requestedBug?: number, requestedSuggestion?: number, requestedGiveaway?: number) {
  feedback.textContent = ''
  backups.hidden = true
  status.textContent = ''
  error.textContent = ''
  for (const view of practiceViews) view.replaceChildren()
  shortcut.textContent = ''
  get('practice-role').textContent = ''
  get('practice-time').textContent = ''
  try {
    if (!session) {
      queueFilter = ''
      session = createPractice(layout, PERMISSION_FIXTURE, undefined, BOT_RUNTIME)
      for (const member of session.profiles) {
        operator.add(new Option(member.id + (member.staff ? ' · Staff' : ''), member.id))
      }
      if (session.profiles.some(member => member.id === 'player')) operator.value = 'player'
    }
    const counts = session.access(layout)
    const actor = operator.value
    const profile = session.profiles.find(person => person.id === actor)
    if (!profile) throw new SetupError('No sample accounts available.')
    get('practice-role').textContent = session.cases.muted(actor) ? 'Timed out · Limited access' :
      profile.staff ? 'Staff simulation' : 'Member simulation'
    backups.hidden = !profile.staff || session.cases.muted(actor)
    if (backups.hidden) backups.open = false
    get('practice-time').textContent = 'Clock +' + session.cases.minute + ' min'
    drawTickets(session, actor, profile.staff)
    if (!get('self-roles-view').hidden) drawSelfRoles(get('self-roles-view'), {
      actor, muted: session.cases.muted(actor), button, roles: layout.roles,
      selfRoles: session.selfRoles, enabled: session.selfRolesEnabled,
    })
    if (!get('updates-view').hidden) drawUpdates(get('updates-view'), {
      actor, staff: profile.staff, muted: session.cases.muted(actor), button,
      updates: session.updates, enabled: session.updatesEnabled, context: session.updateContext,
      latestEnd: session.progress.latestPublication,
      minute: session.cases.minute, advance: minutes => session!.cases.advance(actor, minutes),
    })
    if (!get('giveaways-view').hidden) drawGiveaways(get('giveaways-view'), {
      actor, staff: profile.staff, muted: session.cases.muted(actor), button,
      giveaways: session.giveaways, enabled: session.giveawaysEnabled, roles: layout.roles.filter(role => PERMISSION_FIXTURE.roles.some(item => item.id === role.id)),
      latestEnd: session.progress.latestGiveawayEnd,
      minute: session.cases.minute, advance: minutes => session!.cases.advance(actor, minutes),
    }, requestedGiveaway)
    if (!get('suggestions-view').hidden) drawSuggestions(get('suggestions-view'), {
      actor, staff: profile.staff, muted: session.cases.muted(actor), button,
      suggestions: session.suggestions, enabled: session.suggestionsEnabled,
    }, requestedSuggestion)
    if (!get('bugs-view').hidden) drawBugs(get('bugs-view'), {
      ...knowledgeControls(session, actor, profile.staff), bugs: session.bugs, enabled: session.bugsEnabled,
      knowledgeEnabled: session.knowledgeEnabled,
      staffIds: session.profiles.filter(p => p.staff && !session!.cases.muted(p.id)).map(p => p.id),
    }, requestedBug)
    if (!get('knowledge-view').hidden) drawKnowledge(get('knowledge-view'), knowledgeControls(session, actor, profile.staff), requestedArticle)
    drawModeration(moderation, session, actor, profile.staff, counts, button, requestedCase)
    checkEditors()
    drawActivities(session, profile, button)
    const summary = operationsSummary(session, actor, modules)
    drawOperations(workload, summary, openRecord, queueFilter, value => { queueFilter = value })
    if (summary) {
      const total = summary.workload.total
      shortcut.textContent = 'Staff workspace · ' + taskCount(total)
      return total
    }
  } catch (problem) {
    fail(problem)
  }
}

operator.onchange = () => {
  queueFilter = ''
  selected = session?.tickets.list(operator.value)[0]?.id
  draw()
}

export function serverChangeWarning(config: Config) {
  if (!session || layout.server.name === config.server.name || (!session.progress.count && !hasDrafts())) return ''
  return 'Switch servers? This will discard the current exercise and unsent drafts for all profiles. ' +
    'Browser saves will stay unchanged.\n\n' +
    'Cancel to copy any unfinished fields. As staff, open Simulation progress and choose Export simulation ' +
    'to keep a private copy of completed actions. The export excludes unfinished fields.'
}

export function updatePractice(config: Config) {
  feedback.textContent = ''
  // Apply an accepted switch even when the editor has hidden the exercise.
  if (session && layout.server.name !== config.server.name) {
    session = undefined
    operator.replaceChildren()
    selected = undefined
    resetDrafts()
  }
  if (get('practice').hidden) return
  error.textContent = ''
  clearFieldError()
  // A partial draw may have populated tickets but left the destination empty.
  if (layout === config && session && practiceViews.every(view => view.hidden || view.childElementCount)) {
    return revealSelectedCase(moderation)
  }
  session?.updateRoleLayout(config)
  layout = config
  draw()
}
