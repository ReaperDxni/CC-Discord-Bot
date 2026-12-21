import {
  bugFrequencies, bugInput, bugKnowledgeQuery, bugLabel, bugPriorities, bugStatuses, bugTransitions, searchKnowledge,
  type BugInput, type BugReports, type KnowledgeBase, type PublishedArticle,
} from '@reaperdxni/discord-community'
import { node } from './dom.ts'
import { type Button, cancelled, clearFieldError, field, input, message, panel, PracticeFieldError, remember } from './practice-controls.ts'

export type BugControls = {
  bugs: BugReports
  actor: string
  staff: boolean
  muted: boolean
  enabled: boolean
  staffIds: string[]
  knowledge: KnowledgeBase
  knowledgeEnabled: boolean
  button: Button
}

type Personal = ReturnType<BugReports['track']>
type Managed = ReturnType<BugReports['manage']>[number]
type Queue = ReturnType<BugReports['queue']>
type History = ReturnType<BugReports['history']>
type Selection = { id?: number, editing?: boolean, filter?: string, personal?: boolean }
const selections = new WeakMap<BugReports, Map<string, Selection>>()
const detail = 'bug-detail'

function select(options: readonly string[], value?: string) {
  const box = node('select')
  for (const option of options) box.add(new Option(option, option))
  if (value !== undefined) box.value = value
  return box
}

function pair(...items: HTMLElement[]) {
  const row = node('div', '', 'bug-pair')
  row.append(...items)
  return row
}

function area(limit: number, hint: string) {
  const box = message(hint)
  box.maxLength = limit
  box.rows = 2
  return box
}

function fields() {
  return {
    title: input(120, 'Orchard map disappears after loading'),
    description: area(2000, 'Where did the problem occur?'),
    version: input(40, '1.2.0'),
    platform: input(60, 'PC, console or device'),
    steps: area(1000, 'List the actions that led to the problem.'),
    expected: area(800, 'What should have happened?'),
    actual: area(800, 'What happened instead? Include any error code.'),
    frequency: select(bugFrequencies, 'Unknown'),
    evidence: area(1204, 'One reference per line, up to 5 lines of 240 characters each.'),
  }
}

function readReport(controls: ReturnType<typeof fields>) {
  const data = Object.fromEntries(Object.entries(controls).map(([name, control]) => [name, control.value]))
  const result = bugInput.safeParse({
    ...data, evidence: data.evidence.split('\n').map(line => line.trim()).filter(Boolean),
  })
  if (result.success) return result.data
  const key = result.error.issues[0].path[0] as keyof BugInput | undefined
  if (!key) throw new PracticeFieldError(controls.title, 'Give a short title or describe the problem in at least one field.')
  throw new PracticeFieldError(controls[key], key === 'evidence'
    ? 'Use up to 5 references of 240 characters each. Remove tabs and hidden control characters.'
    : 'Remove tabs and hidden control characters from this field.')
}

function articleDetails(article: PublishedArticle, reason: string) {
  const box = node('details', '', 'kb-solution')
  const heading = node('summary', article.title)
  heading.append(node('small', reason, 'kb-match'))
  box.append(heading, node('small', article.kind + ' · Revision ' + article.revision), node('div', article.body, 'kb-text'))
  return box
}

function suggestions(controls: BugControls, form: ReturnType<typeof fields>) {
  const { actor, button, knowledge, knowledgeEnabled } = controls
  const root = node('section', '', 'kb-assistance')
  root.setAttribute('aria-label', 'Related articles')
  if (!knowledgeEnabled) {
    root.append(node('small', 'Article suggestions are off. You can still submit a report.'))
    return root
  }
  const status = node('small')
  status.setAttribute('role', 'status')
  const list = node('div', '', 'kb-list')
  root.append(node('h3', 'Related articles'), status, list)
  const { title, version, description, steps, actual } = form
  let articles: PublishedArticle[] | undefined
  function update() {
    list.replaceChildren()
    const query = bugKnowledgeQuery({
      title: title.value, description: description.value, actual: actual.value, steps: steps.value, version: version.value,
    })
    if (!query.subject && !query.description.trim()) {
      status.textContent = 'Describe the issue to see possible solutions.'
      return
    }
    try {
      articles ??= knowledge.published(actor)
      const matches = searchKnowledge(articles, query, 3)
      status.textContent = matches.length ? 'You can still submit your report even if a solution helps.'
        : 'No related articles found. You can still submit your report.'
      for (const { article, explanation } of matches) {
        const box = articleDetails(article, explanation)
        box.open = !list.childElementCount || !!article.rating
        const actions = node('div', '', 'actions kb-vote')
        actions.setAttribute('role', 'group')
        actions.setAttribute('aria-label', 'Rate ' + article.title)
        actions.append(node('small', article.rating ? 'Your rating' : 'Was this helpful?'))
        for (const rating of ['helpful', 'unhelpful'] as const) {
          const focus = 'bug-article-' + article.id + '-' + rating
          const vote = button(rating === 'helpful' ? 'Helpful' : 'Unhelpful', () => {
            if (article.rating !== rating) knowledge.rate(actor, article.id, article.revision, rating)
            return focus
          })
          vote.dataset.result = focus
          vote.setAttribute('aria-pressed', String(article.rating === rating))
          actions.append(vote)
        }
        box.append(actions)
        list.append(box)
      }
    } catch {
      status.textContent = 'Suggestions unavailable. You can still submit your report.'
    }
  }
  let pending = 0
  for (const control of [title, description, steps, actual, version]) {
    control.oninput = () => {
      clearTimeout(pending)
      list.replaceChildren()
      status.textContent = ''
      pending = window.setTimeout(() => { if (root.isConnected) update() }, 160)
    }
  }
  update()
  return root
}

function composer(controls: BugControls, selection: Selection, current?: Personal) {
  const { actor, bugs, button } = controls
  const card = panel(current ? 'Revise ' + current.label : 'New bug report')
  card.dataset.result = detail
  const form = fields()
  if (current) {
    for (const key of Object.keys(form) as (keyof BugInput)[]) {
      const value = current.input[key]
      form[key].value = Array.isArray(value) ? value.join('\n') : value ?? ''
    }
    card.append(node('p', 'Your changes will update this report and return it to Submitted.'))
    if (current.status === 'Needs Information') card.append(node('div', current.notifications.at(-1)!.message, 'bug-notice'))
  } else {
    card.append(node('p', 'Only you and staff can read this report. Use fictional details. You can fill in missing information later.'))
  }
  const clear = remember(actor, 'bug-form-' + (current?.id ?? 'new'), ...Object.values(form))
  const actions = node('div', '', 'actions')
  actions.append(button(current ? 'Resubmit ' + current.label : 'Submit report', () => {
    const data = readReport(form)
    if (current) bugs.revise(actor, current.id, current.revision, data)
    const id = current?.id ?? bugs.submit(actor, data)
    selection.id = id
    selection.editing = false
    clear()
    return { announcement: bugLabel(id) + (current ? ' updated.' : ' submitted.') }
  }, 'primary'))
  if (current) actions.append(button('Back to report', () => { selection.editing = false; return detail }))
  card.append(field('Short title', form.title), field('Description', form.description),
    pair(field('Game version', form.version), field('Platform', form.platform), field('Frequency', form.frequency)),
    field('Reproduction steps', form.steps),
    pair(field('Expected behavior', form.expected), field('Actual behavior', form.actual)),
    field('Evidence references (optional)', form.evidence), node('small', 'References are plain text. No files are fetched.'),
    suggestions(controls, form), actions)
  return card
}

function submitted(data: BugInput) {
  const box = node('details', '', 'bug-details')
  box.append(node('summary', 'Report details'))
  const list = node('dl')
  for (const [label, value] of [
    ['Title', data.title], ['Description', data.description], ['Game version', data.version],
    ['Platform', data.platform], ['Frequency', data.frequency], ['Steps', data.steps],
    ['Expected', data.expected], ['Actual', data.actual], ['Evidence', data.evidence?.join('\n')],
  ]) {
    if (value) list.append(node('dt', label), node('dd', value))
  }
  box.append(list)
  return box
}

function triage(report: Personal | Managed, articles: PublishedArticle[]) {
  const section = node('section', '', 'bug-triage')
  const result = report.assessment
  const heading = node('h3', 'Triage of submitted details · ' + result.outcome)
  const metrics = node('div', '', 'bug-metrics')
  for (const [name, value] of [
    ['Quality', result.quality + '/100'], ['Severity', result.severity], ['Confidence', result.confidence],
  ]) {
    const item = node('div')
    item.append(node('small', name), node('strong', value))
    metrics.append(item)
  }
  section.append(heading, metrics)
  if (result.requests.length) {
    const list = node('ul')
    for (const request of result.requests) list.append(node('li', request))
    section.append(node('h4', 'Details to clarify'), list)
  }
  const reasons = node('details')
  const list = node('ul')
  for (const reason of result.reasons) list.append(node('li', reason))
  reasons.append(node('summary', 'How triage works'), list)
  reasons.open = 'urgent' in report && report.urgent
  section.append(reasons)
  if ('duplicates' in result && result.duplicates.length) {
    section.append(node('h4', 'Possible duplicates · Staff only'))
    for (const match of result.duplicates) {
      section.append(node('div', bugLabel(match.id) + ' · ' + match.similarity + '% · ' + match.explanation))
    }
  }
  const linked = [...report.articles, ...result.knownIssues.filter(issue => !report.articles.some(link =>
    link.id === issue.id && link.revision === issue.revision))]
  for (const link of linked) {
    const article = articles.find(item => link.id === item.id && link.revision === item.revision)
    if (article) section.append(articleDetails(article, 'explanation' in link
      ? 'Possible known issue · ' + link.explanation : 'Linked by staff'))
  }
  return section
}

function reportPanel(report: Personal | Managed, articles: PublishedArticle[]) {
  const card = panel(report.label + ' · ' + (report.input.title || 'Untitled report'))
  card.dataset.result = detail
  const meta = node('div', '', 'activity-meta')
  meta.append(node('span', report.status, 'activity-state active'))
  if ('reporter' in report) {
    if (report.urgent) meta.append(node('span', 'Urgent review', 'activity-state bug-urgent'))
    const count = report.confirmations.length
    meta.append(node('small', 'From ' + report.reporter + ' · ' + count + ' additional confirmation' + (count === 1 ? '' : 's')))
    if (report.duplicateOf) meta.append(node('small', 'Original · ' + bugLabel(report.duplicateOf)))
  }
  card.append(meta)
  if ('notifications' in report) {
    const log = node('section', '', 'bug-log')
    log.append(node('h3', 'Status history · Simulated notifications'))
    for (const event of report.notifications.toReversed()) {
      const row = node('div')
      row.append(node('small', event.status + ' · +' + event.at + ' min'), node('div', event.message))
      log.append(row)
    }
    card.append(log)
  }
  const details = submitted(report.input)
  details.open = 'reporter' in report
  card.append(triage(report, articles), details)
  return card
}

function staffHistory(history: History) {
  const log = node('section', '', 'bug-log')
  log.append(node('h3', 'Staff history · Private'))
  for (const event of history.toReversed()) {
    const row = node('div')
    row.append(node('small', 'Revision ' + event.revision + ' · ' + event.actor + ' · +' + event.at + ' min'))
    switch (event.type) {
      case 'submit':
      case 'revise':
        row.append(node('div', event.type === 'submit' ? 'Submitted' : 'Resubmitted'), submitted(event.input))
        break
      case 'note': row.append(node('div', 'Staff note · ' + event.note)); break
      case 'assign': row.append(node('div', event.assignee ? 'Assigned to ' + event.assignee : 'Unassigned')); break
      case 'prioritize': row.append(node('div', 'Priority · ' + event.priority)); break
      case 'confirm': row.append(node('div', 'Confirmed the issue on the original report.')); break
      case 'transition': row.append(node('div', event.status + ' · ' + event.explanation)); break
      case 'duplicate': row.append(node('div', 'Duplicate of ' + bugLabel(event.target) + ' · ' + event.explanation)); break
      case 'linkArticle': row.append(node('div', 'Linked article #' + event.articleId + ' · Revision ' + event.articleRevision))
    }
    log.append(row)
  }
  return log
}

function assignment(controls: BugControls, report: Managed, history: History) {
  const { bugs, actor, button, staffIds } = controls
  const { id, revision, label } = report
  const assignee = node('select')
  assignee.add(new Option('Unassigned', ''))
  for (const staffId of staffIds) assignee.add(new Option(staffId, staffId))
  if (report.assignee && !staffIds.includes(report.assignee)) {
    const inactive = new Option(report.assignee + ' (inactive)', report.assignee)
    inactive.disabled = true
    assignee.add(inactive)
  }
  assignee.value = report.assignee ?? ''
  const priority = select(bugPriorities, report.priority)
  // Each selection stays valid until its own saved value changes.
  const assigned = history.findLast(event => event.type === 'assign')?.revision ?? 0
  const prioritized = history.findLast(event => event.type === 'prioritize')?.revision ?? 0
  const clearAssignee = remember(actor, 'bug-assignee-' + id + '-' + assigned, assignee)
  const clearPriority = remember(actor, 'bug-priority-' + id + '-' + prioritized, priority)
  if (assignee.selectedIndex === -1) assignee.value = report.assignee ?? ''
  const assign = button('Set assignee', () => {
    if (report.assignee && !confirm('Change the current assignment for ' + label + '?')) return cancelled
    bugs.assign(actor, id, revision, assignee.value || null)
    clearAssignee()
    return { announcement: label + ' assignment updated.' }
  })
  const prioritize = button('Set priority', () => {
    bugs.prioritize(actor, id, revision, bugPriorities[priority.selectedIndex])
    clearPriority()
    return { announcement: label + ' priority updated.' }
  })
  function update() {
    assign.disabled = assignee.value === (report.assignee ?? '')
    prioritize.disabled = priority.value === report.priority
  }
  assignee.onchange = priority.onchange = update
  update()
  return pair(pair(field('Assignee', assignee), assign), pair(field('Priority', priority), prioritize))
}

type DecisionDraft = {
  status: Pick<HTMLSelectElement, 'value' | 'selectedIndex'>
  target: Pick<HTMLSelectElement, 'value' | 'selectedIndex'>
  explanations: Record<string, Pick<HTMLTextAreaElement, 'value'>>
  reviewed: Pick<HTMLInputElement, 'value'>
  targetRevision: Pick<HTMLInputElement, 'value'>
}

export function restoreBugDecision(draft: DecisionDraft, contentRevision: number,
  targets: ReturnType<BugReports['duplicateTargets']>, mode: 'restore' | 'switch' = 'restore') {
  const { status, target, explanations, reviewed, targetRevision } = draft
  let notice: string
  if (Number(reviewed.value) !== contentRevision) {
    for (const explanation of Object.values(explanations)) explanation.value = ''
    status.selectedIndex = 0
    notice = 'Report updated. Review the latest details and enter a new explanation.'
  } else {
    // If Duplicate is disabled, there will be no switch back to trigger a check.
    if (status.value !== 'Duplicate' && (targets.length || !targetRevision.value)) return
    const original = targets.find(row => row.id === Number(target.value))
    const hadSelection = target.selectedIndex < 0 || target.value || targetRevision.value
    if (!targets.length || (!original && hadSelection)) {
      notice = 'The original is no longer available. Review the remaining options and enter a new explanation.'
    } else if (original && original.revision !== Number(targetRevision.value)) {
      notice = 'The original report changed. Review it again, reselect the report and enter a new explanation.'
    } else return
    explanations.Duplicate.value = ''
    if (status.value === 'Duplicate' && (mode === 'restore' || !targets.length)) status.selectedIndex = 0
  }
  reviewed.value = String(contentRevision)
  targetRevision.value = ''
  target.selectedIndex = 0
  return notice
}

function decision(controls: BugControls, report: Managed, history: History) {
  const { bugs, button, actor } = controls
  const { id, revision, label } = report
  const root = node('section', '', 'bug-section')
  const options = bugTransitions[report.status]
  const status = select(options)
  const target = node('select')
  target.add(new Option('Choose an active report', ''))
  const duplicate = status.options[options.indexOf('Duplicate')]
  const targets = duplicate ? bugs.duplicateTargets(actor, id) : []
  if (duplicate) {
    for (const other of targets) {
      target.add(new Option(other.label + ' · ' + other.title, String(other.id)))
    }
    duplicate.disabled = target.options.length === 1
  }
  const original = field('Original report (staff only)', target)
  // Keep the text for each decision separate. A duplicate explanation belongs
  // to the reviewed original and must never carry over to another status.
  const explanations = Object.fromEntries(options.map(option =>
    [option, area(1000, 'Explain the decision or request missing information.')] as const))
  const reason = node('label')
  // Staff notes and assignments do not change what was reviewed. Resubmission
  // can return to the same status, even within the same simulation minute.
  const content = history.findLast(event => event.type === 'submit' || event.type === 'revise')!
  const reviewed = node('input')
  reviewed.type = 'hidden'
  reviewed.value = String(content.revision)
  // Capture the selected revision before remember snapshots all fields on input.
  const targetRevision = node('input')
  targetRevision.type = 'hidden'
  target.addEventListener('input', () => {
    if (targetRevision.value) explanations.Duplicate.value = ''
    targetRevision.value = String(targets.find(row => row.id === Number(target.value))?.revision ?? '')
  })
  const help = node('small', 'The reporter sees this explanation. Omit private details and report IDs.')
  help.id = 'bug-explanation-help'
  const alert = node('p', '', 'bug-notice')
  alert.id = 'bug-decision-notice'
  alert.setAttribute('role', 'alert')
  const draft = { status, target, explanations, reviewed, targetRevision }
  function update(mode: 'restore' | 'switch') {
    if (reason.querySelector('[aria-invalid]') || target.hasAttribute('aria-invalid')) clearFieldError()
    const notice = restoreBugDecision(draft, content.revision, targets, mode)
    if (notice) {
      alert.textContent = notice
      root.prepend(alert)
      status.setAttribute('aria-describedby', alert.id)
      // Workspace navigation draws twice. Persist the reset only for the
      // visible decision, keeping valid explanations for the other statuses.
      if (mode === 'restore') queueMicrotask(() => {
        if (root.isConnected) reviewed.dispatchEvent(new Event('input'))
      })
    } else {
      alert.remove()
      status.removeAttribute('aria-describedby')
    }
    const explanation = explanations[status.value]
    explanation.setAttribute('aria-describedby', help.id)
    reason.replaceChildren('Explanation for reporter', explanation)
    original.hidden = status.value !== 'Duplicate'
  }
  // Recheck before remember captures the newly selected status.
  status.addEventListener('input', () => update('switch'))
  const clear = remember(actor, 'bug-decision-' + id + '-' + report.status,
    status, target, reviewed, targetRevision, ...Object.values(explanations))
  update('restore')
  root.append(node('h3', 'Update status'), field('New status', status), original,
    reason, help,
    button('Update status', () => {
      const next = options[status.selectedIndex]
      const explanation = explanations[next]
      if (next === 'Duplicate' && !target.value) throw new PracticeFieldError(target, 'Select an active original report.')
      if (!explanation.value.trim()) throw new PracticeFieldError(explanation, 'Explain this change to the reporter.')
      const originalId = Number(target.value)
      const originalRevision = Number(targetRevision.value)
      const change = next === 'Duplicate' ? 'Duplicate of ' + bugLabel(originalId) : next
      if (!confirm('Mark ' + label + ' as ' + change + '? The reporter will receive your explanation.')) return cancelled
      if (next === 'Duplicate') bugs.duplicate(actor, id, revision, originalId, explanation.value, originalRevision)
      else bugs.transition(actor, id, revision, next, explanation.value)
      clear()
      return { announcement: label + ' updated to ' + next + '.' }
    }, 'primary'))
  return root
}

function staffPanel(controls: BugControls, report: Managed, articles: PublishedArticle[]) {
  const { actor, bugs, button, enabled, knowledgeEnabled } = controls
  const { id, revision, label } = report
  const card = reportPanel(report, articles)
  const history = bugs.history(actor, id)
  if (enabled && report.status !== 'Closed') {
    card.append(assignment(controls, report, history), decision(controls, report, history))
    const privateNote = area(1000, 'What should staff know?')
    const clear = remember(actor, 'bug-note-' + id, privateNote)
    const notes = node('section', '', 'bug-section')
    notes.append(field('Private staff note', privateNote), button('Add private note', () => {
      if (!privateNote.value.trim()) throw new PracticeFieldError(privateNote, 'Enter a private note.')
      bugs.note(actor, id, revision, privateNote.value)
      clear()
      return { announcement: label + ' private note added.' }
    }))
    card.append(notes)
    if (knowledgeEnabled && ['Confirmed', 'Investigating', 'Fixed'].includes(report.status)) {
      const available = articles.filter(article => !report.articles.some(link =>
        link.id === article.id && link.revision >= article.revision))
      if (available.length) {
        const article = select(available.map(item => '#' + item.id + ' · ' + item.title))
        card.append(pair(field('Published article', article), button('Link article', () => {
          const chosen = available[article.selectedIndex]
          if (!confirm('Show this published article on ' + label + '? The report stays private.')) return cancelled
          bugs.linkArticle(actor, id, revision, chosen.id, chosen.revision)
          return { announcement: label + ' linked to article #' + chosen.id + '.' }
        })))
      } else card.append(node('small', 'No other published articles to link.'))
    }
  }
  card.append(staffHistory(history))
  return card
}

function staffQueue(controls: BugControls, selection: Selection, queue: Queue) {
  const { actor, button } = controls
  const panel = node('div', '', 'bug-queue')
  const filter = select(['All reports', 'Urgent review', 'Needs review', 'Assigned to me', 'Unassigned', ...bugStatuses], selection.filter)
  const list = node('div', '', 'bug-list')
  const count = node('small')
  count.setAttribute('role', 'status')
  function update() {
    selection.filter = filter.value
    list.replaceChildren()
    const rows = queue.filter(report => {
      switch (filter.value) {
        case 'All reports': return true
        case 'Urgent review': return report.urgent
        case 'Needs review': return report.review
        case 'Assigned to me': return report.assignee === actor
        case 'Unassigned': return !report.assignee
        default: return report.status === filter.value
      }
    })
    const selected = rows.some(row => row.id === selection.id)
    count.textContent = (rows.length ? 'Showing ' + rows.length + ' of ' + queue.length + '.' : 'No reports match this filter.') +
      (selected ? '' : ' The open report is outside this filter.')
    for (const row of rows) {
      const item = button(row.label + ' · ' + (row.title || 'Untitled report'), () => {
        selection.id = row.id
        return detail
      }, 'ticket-row')
      if (row.urgent) item.append(node('small', 'Urgent review', 'bug-urgent'))
      item.append(node('small', [row.status, row.priority, row.assignee ?? 'Unassigned'].join(' · ')))
      item.setAttribute('aria-pressed', String(row.id === selection.id))
      list.append(item)
    }
  }
  filter.onchange = update
  update()
  panel.append(field('Filter reports', filter), count, list)
  return panel
}

function memberView(controls: BugControls, selection: Selection, inbox: HTMLElement, layout: HTMLElement) {
  const { actor, bugs, button, enabled, muted, knowledge } = controls
  const writable = enabled && !muted
  const reports = bugs.mine(actor).reverse()
  if (writable) inbox.append(button('New report', () => {
    selection.id = 0
    selection.editing = false
    return detail
  }, 'primary'))
  const list = node('div', '', 'bug-list')
  selection.id ??= reports[0]?.id
  for (const item of reports) {
    const row = button(item.label + ' · ' + (item.input.title || 'Untitled report'), () => {
      selection.id = item.id
      selection.editing = false
      return detail
    }, 'ticket-row')
    row.setAttribute('aria-pressed', String(item.id === selection.id))
    row.append(node('small', item.status))
    list.append(row)
  }
  if (reports.length) inbox.append(list)
  else inbox.append(node('p', 'No reports yet. Your reports and status updates will appear here.'))
  const current = reports.find(item => item.id === selection.id)
  if (!current || (writable && current.canRevise && selection.editing)) {
    if (writable) layout.append(composer(controls, selection, current))
    return
  }
  const card = reportPanel(current, current.articles.length || current.assessment.knownIssues.length ? knowledge.published(actor) : [])
  const notifications = card.querySelector('.bug-log')!
  if (writable && current.canRevise) notifications.after(button('Revise report', () => {
    selection.editing = true
    return detail
  }, 'primary'))
  if (writable && current.canConfirm) notifications.after(button('Confirm I am affected', () => {
    if (!confirm('Add your confirmation to the original report? Its details will stay private.')) return cancelled
    bugs.confirm(actor, current.id, current.revision)
    return { announcement: 'Confirmation recorded.' }
  }, 'primary'))
  layout.append(card)
}

// The workspace requests a numeric ID and focuses "bug-detail" after navigation.
// Selection and filters belong to this session and operator only.
export function drawBugs(view: HTMLElement, controls: BugControls, requestedId?: number) {
  const { actor, bugs, button, enabled, muted, staff, knowledge } = controls
  view.replaceChildren()
  view.classList.add('bug-view')
  let profiles = selections.get(bugs)
  if (!profiles) {
    profiles = new Map()
    selections.set(bugs, profiles)
  }
  const selection = profiles.get(actor) ?? {}
  profiles.set(actor, selection)
  const activeStaff = staff && !muted
  if (activeStaff && requestedId !== undefined) {
    selection.id = requestedId
    selection.personal = selection.editing = false
    selection.filter = 'All reports'
  }
  const manage = activeStaff && !selection.personal
  if (!enabled || muted) view.append(node('p', enabled ? 'Bug reports are read-only during a timeout.'
    : 'Bug reporting disabled. Existing reports are read-only.', 'bug-notice'))
  const layout = node('div', '', 'bug-layout')
  const inbox = panel(manage ? 'Review queue' : 'My reports')
  inbox.dataset.result = 'bug-inbox'
  if (activeStaff) inbox.append(button(manage ? 'My reports' : 'Staff queue', () => {
    selection.id = undefined
    selection.editing = false
    selection.personal = manage
    return 'bug-inbox'
  }))
  layout.append(inbox)
  if (manage) {
    const queue = bugs.queue(actor).sort((a, b) => Number(b.urgent) - Number(a.urgent) || b.id - a.id)
    selection.id ??= queue[0]?.id
    if (!queue.length) inbox.append(node('p', 'No reports yet. Urgent reports will appear first.'))
    else inbox.append(staffQueue(controls, selection, queue))
    if (queue.some(row => row.id === selection.id)) {
      const [report] = bugs.manage(actor, selection.id)
      const needsArticles = report.articles.length || report.assessment.knownIssues.length ||
        (enabled && controls.knowledgeEnabled && ['Confirmed', 'Investigating', 'Fixed'].includes(report.status))
      layout.append(staffPanel(controls, report, needsArticles ? knowledge.published(actor) : []))
    }
  } else memberView(controls, selection, inbox, layout)
  view.append(layout)
}
