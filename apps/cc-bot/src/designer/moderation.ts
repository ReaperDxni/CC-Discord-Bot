import type { Casebook, CaseFilters, CaseView, Resolution } from '@reaperdxni/discord-moderation'
import type { createPractice } from '../practice.ts'
import { node } from './dom.ts'
import { drawProtection } from './protection.ts'
import {
  type Button, cancelled, clockButton, decisionButton, disableControls, field, input, panel, PracticeFieldError, readText, remember,
} from './practice-controls.ts'

type Session = ReturnType<typeof createPractice>
type Counts = ReturnType<Session['access']>
const disabled = BOT_RUNTIME?.config.modules.moderation === false

type Control = HTMLInputElement | HTMLSelectElement

function hint(control: Control, id: string, text: string) {
  const help = node('small', text)
  help.id = 'moderation-' + id
  control.setAttribute('aria-describedby', help.id)
  return help
}

function actionDraft(actor: string, key: string, type: HTMLSelectElement, reason: HTMLInputElement) {
  const minutes = input(4, '1–1440')
  minutes.type = 'number'
  minutes.min = '1'
  minutes.max = '1440'
  minutes.value = '10'
  const duration = field(key === 'new-case' ? 'Duration in minutes' : 'Timeout minutes', minutes)
  const clear = remember(actor, key, type, minutes, reason)
  const update = () => { duration.hidden = type.value !== 'timeout' }
  type.onchange = update
  update()
  function timeout(alreadyMuted: boolean) {
    if (alreadyMuted) throw new PracticeFieldError(type, 'This member already has a timeout. Choose another action.')
    if (!minutes.value || !minutes.validity.valid)
      throw new PracticeFieldError(minutes, 'Enter a whole number of minutes from 1 to 1,440.')
    return { type: 'timeout' as const, minutes: minutes.valueAsNumber,
      reason: readText(reason, key === 'new-case' ? 'a reason' : 'a decision reason') }
  }
  return { timeout, duration, clear }
}

function directAction(cases: Casebook, actor: string, counts: Counts, button: Button, select: (id: number) => string) {
  const eligible = cases.targets(actor)
  const composer = panel('New case')
  if (eligible.length) {
    const member = node('select')
    for (const id of eligible) member.add(new Option(id, id))
    remember(actor, 'moderation-member', member)
    const access = node('div', '', 'member-access')
    const updateCounts = () => {
      const target = member.value
      const result = counts.find(row => row.id === target)!
      access.textContent = (cases.muted(target) ? 'Timed out' : 'Active') + ' · Can post in ' + result.posting +
        ' channels and join ' + result.voice + ' voice rooms'
    }
    member.onchange = updateCounts
    updateCounts()
    const kind = choices(['warning', 'timeout'])
    const reason = input(500, 'Why is this action needed?')
    const { timeout, duration, clear } = actionDraft(actor, 'new-case', kind, reason)
    function issue(target: string, decision: Parameters<Casebook['issue']>[2]) {
      const id = cases.issue(actor, target, decision)
      clear()
      return select(id)
    }
    // Both actions share one submit button. Only timeouts need confirmation.
    const directButton: Button = (label, confirmTimeout, style) => button(label, () => {
      if (kind.value === 'warning') return issue(member.value, { type: 'warning', reason: readText(reason, 'a reason') })
      if (kind.value !== 'timeout') throw new PracticeFieldError(kind, 'Choose a warning or timeout.')
      return confirmTimeout()
    }, style)
    composer.append(field('Member', member), access, field('Action', kind), duration, field('Reason', reason),
      hint(reason, 'direct-help', 'The member can read this reason. Keep reporter details private.'),
      decisionButton(directButton, 'Simulate action', () => {
        const target = member.value
        if (!eligible.includes(target)) throw new PracticeFieldError(member, 'Choose an eligible member.')
        const decision = timeout(cases.muted(target))
        return {
          question: 'Simulate a ' + decision.minutes + '-minute timeout for ' + target + '? ' +
            'The member will see your reason and cannot post or join voice channels during the timeout.',
          commit: () => issue(target, decision),
        }
      }, 'primary'))
    if (disabled) disableControls(composer, member)
  } else composer.append(node('div', 'No eligible members in the current exercise.'))
  return composer
}

function choices(values: string[], all?: string, preserveCase = false) {
  const select = node('select')
  if (all) select.add(new Option(all, ''))
  for (const value of values) select.add(new Option(preserveCase ? value : value[0].toUpperCase() + value.slice(1), value))
  return select
}

function reportForm(cases: Casebook, actor: string, button: Button) {
  const card = panel('Report a member')
  const targets = cases.reportTargets(actor)
  if (!targets.length) {
    card.append(node('p', cases.muted(actor) ? 'Reporting is unavailable during a timeout.' : 'No eligible members to report.'))
    return card
  }
  const member = choices(targets, 'Choose a member', true)
  const reason = input(500, 'Describe what happened')
  const clear = remember(actor, 'member-report', member, reason)
  const receipt = node('strong')
  receipt.setAttribute('role', 'status')
  receipt.hidden = true
  card.oninput = () => { receipt.hidden = true }
  card.append(hint(reason, 'report-help', 'Only eligible staff can review the report and see who sent it.'),
    field('Reported member', member), field('Report details', reason),
    button('Submit report', () => {
      receipt.hidden = true
      if (!member.value) throw new PracticeFieldError(member, 'Choose an eligible member to report.')
      cases.report(actor, member.value, readText(reason, 'report details'))
      clear()
      member.value = reason.value = ''
      receipt.textContent = 'Report sent to staff for review.'
      receipt.hidden = false
      receipt.tabIndex = -1
      receipt.focus()
    }, 'primary', false), receipt)
  if (disabled) disableControls(card)
  return card
}

function decisions(cases: Casebook, actor: string, button: Button) {
  const card = panel('My decisions')
  const entries = cases.ownDecisions(actor)
  if (!entries.length) card.append(node('p', 'No warnings or timeouts for this profile.'))
  for (const { id, type, at, reason, status, expires, appeal, reversal } of entries) {
    const row = node('div', '', 'case-row')
    row.dataset.result = 'decision-' + id
    row.append(node('strong', '#' + id + ' · ' + type + ' · ' + status),
      node('small', 'Issued at +' + at + ' min' + (expires === null ? '' : ' · ' + (expires - at) + ' min timeout')), node('div', reason))
    if (appeal) {
      row.append(node('small', 'Your appeal · +' + appeal.at + ' min'), node('div', appeal.reason))
      const review = appeal.outcome
      if (review) row.append(node('strong', 'Decision ' + review.type + ' · +' + review.at + ' min'), node('div', review.reason))
      else row.append(node('small', 'Awaiting staff review'))
    } else if (status === 'active') {
      const explanation = input(500, 'Why should staff reconsider?')
      const clear = remember(actor, 'appeal-' + id, explanation)
      row.append(field('Appeal reason #' + id, explanation), button('Submit appeal for case #' + id, () => {
        cases.appeal(actor, id, readText(explanation, 'an appeal reason'))
        clear()
      }, 'primary'))
    }
    if (reversal && appeal?.outcome?.type !== 'overturned')
      row.append(node('small', 'Revoked at +' + reversal.at + ' min'), node('div', reversal.reason))
    card.append(row)
  }
  if (disabled) disableControls(card)
  return card
}

function reportActions(cases: Casebook, actor: string, { id, assignee, target }: CaseView, button: Button) {
  const group = node('div', '', 'case-form')
  if (!assignee) group.append(button('Claim report', () => {
    cases.claim(actor, id)
    return { announcement: 'Report #' + id + ' claimed.' }
  }, 'primary'))
  else if (assignee !== actor) group.append(node('p', 'Only ' + assignee + ' can investigate and resolve this report.'))
  else {
    const note = input(500, 'What did you find?')
    const clearNote = remember(actor, 'investigate-' + id, note)
    const type = choices(['dismissal', 'warning', 'timeout'])
    const reason = input(500, 'Explain the decision')
    const { timeout, duration, clear } = actionDraft(actor, 'resolve-' + id, type, reason)
    group.append(field('Investigation note', note),
      hint(note, 'note-help', 'Only staff can read this note. Resolving the report also saves any pending note.'),
      button('Add note', () => {
        cases.investigate(actor, id, readText(note, 'an investigation note'))
        clearNote()
      }), field('Resolution', type), duration, field('Decision reason', reason),
      hint(reason, 'decision-help', 'Members see reasons for warnings and timeouts. Keep reporter details private.'),
      decisionButton(button, 'Resolve report', () => {
        const pending = note.value.trim() ? { note: readText(note, 'an investigation note') } : {}
        const decision: Resolution = type.value === 'timeout'
          ? { ...timeout(cases.muted(target)), ...pending }
          : { type: type.value === 'warning' ? 'warning' : 'dismissal', reason: readText(reason, 'a decision reason'), ...pending }
        const action = decision.type === 'timeout' ? decision.minutes + '-minute timeout' : decision.type
        return {
          question: 'Resolve case #' + id + ' for ' + target + ' with a ' + action + '?' +
            (decision.type === 'dismissal' ? '' : ' The member will see your reason.') +
            (decision.note ? ' The pending staff note will also be saved.' : ''),
          commit: () => {
            cases.resolve(actor, id, decision)
            clear()
            clearNote()
            return { announcement: 'Report #' + id + ' resolved.' }
          },
        }
      }, 'primary'))
  }
  return group
}

function detail(cases: Casebook, actor: string, entry: CaseView, button: Button) {
  const { id, target, type, status, expires, at } = entry
  const card = panel('#' + id + ' · ' + target + ' · ' + type + (expires === null ? '' : ' · ' + (expires - at) + ' min'))
  card.dataset.result = 'case-' + id
  card.classList.add('case-row')
  card.append(node('strong', status, 'case-status'))
  const history = node('ol')
  history.setAttribute('aria-label', 'Case history')
  for (const event of entry.events) {
    const item = node('li')
    item.append(node('strong', event.type), node('small', event.actor + ' · +' + event.at + ' min'))
    if (event.reason) item.append(node('div', event.reason))
    history.append(item)
  }
  card.append(history)
  if (type === 'report') card.append(reportActions(cases, actor, entry, button))
  else if (status === 'appealed') {
    const outcome = choices(['upheld', 'overturned'])
    const reason = input(500, 'Explain the outcome to the member')
    const clear = remember(actor, 'review-appeal-' + id, outcome, reason)
    card.append(field('Decision on appeal', outcome), field('Review reason', reason),
      hint(reason, 'review-help', 'The member can read the outcome and this reason. Keep reporter details private.'),
      decisionButton(button, 'Review appeal', () => {
        const decision = outcome.value === 'upheld' ? 'upheld' : 'overturned'
        const explanation = readText(reason, 'a review reason')
        const action = decision === 'upheld' ? 'Uphold' : 'Overturn'
        return {
          question: action + ' the ' + type + ' for ' + target + ' in case #' + id + '? ' +
            'This appeal decision is final. The member will see your reason.',
          commit: () => {
            cases.reviewAppeal(actor, id, { type: decision, reason: explanation })
            clear()
            return { announcement: 'Appeal for case #' + id + ' ' + decision + '.' }
          },
        }
      }, 'primary'))
  } else if (status === 'active') {
    const note = input(500, 'Reason for revocation')
    const actions = node('div', '', 'case-reason')
    const clear = remember(actor, 'revoke-' + id, note)
    actions.append(field('Revoke #' + id, note), decisionButton(button, 'Revoke', () => {
      const reason = readText(note, 'a reason for revocation')
      const effect = type === 'timeout' ? 'The timeout will end immediately.' : 'The warning will be marked as revoked.'
      return {
        question: 'Revoke the ' + type + ' for ' + target + ' in case #' + id + '? ' + effect +
          ' The original decision stays in the case history. The member will see your reason.',
        commit: () => {
          cases.revoke(actor, id, reason)
          clear()
        },
      }
    }))
    card.append(hint(note, 'revoke-help', 'The member can read the reason for revocation. Keep reporter details private.'), actions)
  }
  if (disabled) disableControls(card)
  if (expires !== null && expires > cases.minute && !entry.reversal) {
    card.append(clockButton(button, cases, actor, expires))
  }
  return card
}

// Selection belongs to this exercise and profile. Replacing the session resets it.
const selections = new WeakMap<Casebook, Map<string, number>>()

// Scroll only the queue. The surrounding page follows keyboard focus independently.
export function revealSelectedCase(view: HTMLElement) {
  const list = view.querySelector('.case-list')
  const row = list?.querySelector('[aria-pressed="true"]')
  if (!list || !row || view.hidden) return
  const bounds = list.getBoundingClientRect()
  const item = row.getBoundingClientRect()
  if (item.top < bounds.top) list.scrollTop += item.top - bounds.top
  else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom
}

export function drawModeration(view: HTMLElement, session: Session, actor: string, staff: boolean, counts: Counts, button: Button,
  requestedCase?: number) {
  const { cases } = session
  if (!staff || cases.muted(actor)) {
    view.append(reportForm(cases, actor, button), decisions(cases, actor, button))
    return
  }
  const selected = selections.get(cases) ?? new Map<string, number>()
  selections.set(cases, selected)
  const queue = panel('Case queue')
  const workspace = node('div', '', 'case-workspace')
  const list = node('div', '', 'case-list')
  const summary = node('small')
  summary.setAttribute('role', 'status')
  const member = choices(cases.targets(actor), 'All members', true)
  const status = choices(['open', 'claimed', 'investigating', 'dismissed', 'active', 'expired', 'revoked', 'appealed'], 'All statuses')
  const action = choices(['report', 'warning', 'timeout', 'dismissal'], 'All actions')
  const clear = remember(actor, 'case-filters', member, status, action)
  function matches() {
    return cases.search(actor, {
      member: member.value || undefined,
      type: action.value as CaseFilters['type'] || undefined,
      status: status.value as CaseFilters['status'] || undefined,
    })
  }
  function select(id: number) {
    selected.set(actor, id)
    // Keep the updated record visible when a transition takes it out of the filtered queue.
    if (!matches().some(entry => entry.id === id)) clear()
    return 'case-' + id
  }
  if (requestedCase !== undefined) {
    selected.set(actor, requestedCase)
    if (!matches().some(entry => entry.id === requestedCase)) {
      clear()
      member.value = status.value = action.value = ''
    }
  }
  const reset = button('Clear filters', () => {
    clear()
    return 'case-queue'
  })
  queue.dataset.result = 'case-queue'
  queue.append(field('Filter by member', member), field('Status', status), field('Action type', action), reset, summary, list)
  function update() {
    const entries = matches()
    const current = entries.find(entry => entry.id === selected.get(actor)) ?? entries[0]
    reset.hidden = !member.value && !status.value && !action.value
    summary.textContent = entries.length ? entries.length + (entries.length === 1 ? ' case' : ' cases') :
      reset.hidden ? 'No cases yet. Reports and staff actions appear here.' : 'No cases match these filters.'
    list.replaceChildren()
    workspace.replaceChildren()
    for (const entry of entries) {
      const row = button('#' + entry.id + ' · ' + entry.target + ' · ' + entry.type, () => select(entry.id), 'ticket-row')
      row.setAttribute('aria-pressed', String(entry === current))
      row.append(node('small', entry.status + ' · ' + (entry.assignee ? 'Assigned to ' + entry.assignee : entry.type === 'report' ? 'Unassigned' : entry.actor)))
      list.append(row)
    }
    if (current) {
      const mutate: Button = (label, run, style) => button(label, () => {
        const result = run()
        if (result === cancelled) return cancelled
        const focus = select(current.id)
        return typeof result === 'object' ? { ...result, focus } : focus
      }, style)
      workspace.append(detail(cases, actor, current, mutate))
    }
    workspace.append(directAction(cases, actor, counts, button, select))
    revealSelectedCase(view)
  }
  member.onchange = status.onchange = action.onchange = update
  view.append(drawProtection(session, actor, button, select), queue, workspace)
  update()
}
