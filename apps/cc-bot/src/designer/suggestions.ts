import {
  suggestionInput, suggestionLabel, suggestionStatuses, suggestionTransitions,
  type PublishedSuggestion, type SuggestionInput, type SuggestionQuery, type Suggestions,
} from '@reaperdxni/discord-community'
import { node } from './dom.ts'
import { type Button, cancelled, clearFieldError, field, input, message, panel, PracticeFieldError, remember } from './practice-controls.ts'

export type SuggestionControls = {
  suggestions: Suggestions
  actor: string
  staff: boolean
  muted: boolean
  enabled: boolean
  button: Button
}

type Personal = ReturnType<Suggestions['track']>
type Managed = ReturnType<Suggestions['manage']>[number]
type History = ReturnType<Suggestions['history']>
type Mode = 'Published' | 'My suggestions' | 'Staff review'
type Selection = {
  mode: Mode
  id?: number
  editing?: boolean
  search?: SuggestionQuery
  filter?: string
}
const selections = new WeakMap<Suggestions, Map<string, Selection>>()
const detail = 'suggestion-detail'
const inbox = 'suggestion-inbox'

function select(options: readonly string[], prompt?: string) {
  const box = node('select')
  if (prompt) box.add(new Option(prompt, ''))
  for (const option of options) box.add(new Option(option, option))
  return box
}

function area(hint: string, limit = 1000) {
  const box = message(hint)
  box.maxLength = limit
  box.rows = 2
  return box
}

function section(title: string, ...content: HTMLElement[]) {
  const box = node('section', '', 'suggestion-section')
  box.append(node('h3', title), ...content)
  return box
}

function actions(...buttons: HTMLButtonElement[]) {
  const group = node('div', '', 'actions')
  group.append(...buttons)
  return group
}

function open(selection: Selection, mode: Mode, id?: number, editing = false) {
  selection.mode = mode
  selection.id = id
  selection.editing = editing
  return editing || id !== undefined ? detail : inbox
}

function composer({ actor, suggestions, button }: SuggestionControls, selection: Selection, current?: Personal) {
  const card = panel(current ? 'Revise ' + current.label : 'New suggestion')
  card.dataset.result = detail
  card.append(node('p', 'Only you and staff can read this until publication. Use fictional details and omit suggestion IDs.'))
  if (current?.awaitingClarification) card.append(node('p', current.notifications.at(-1)!.message, 'suggestion-notice'))
  const form = {
    title: input(120, 'Save garden layouts'),
    description: area('Describe your idea.', 2000),
    problem: area('What would this help players do?'),
    improvement: area('How would it work?'),
    category: input(60, 'Building'),
  }
  const labels = {
    title: 'Title', description: 'Description', problem: 'Problem or motivation',
    improvement: 'Proposed improvement', category: 'Category (optional)',
  }
  for (const key of Object.keys(form) as (keyof SuggestionInput)[]) {
    const control = form[key]
    control.value = current?.input[key] ?? ''
    control.required = key !== 'category'
    card.append(field(labels[key], control))
  }
  const clear = remember(actor, 'suggestion-form-' + (current?.id ?? 'new'), ...Object.values(form))
  const submit = button(current ? 'Resubmit ' + current.label : 'Submit suggestion', () => {
    const values = Object.entries(form).filter(([, control]) => control.required || control.value.trim())
    const result = suggestionInput.safeParse(Object.fromEntries(values.map(([key, control]) => [key, control.value])))
    if (!result.success) {
      const key = result.error.issues[0].path[0] as keyof SuggestionInput
      const control = form[key]
      throw new PracticeFieldError(control, control.value.trim()
        ? 'Use up to ' + control.maxLength + ' characters. Remove suggestion IDs, tabs and hidden control characters.'
        : 'Enter a value for ' + labels[key].toLowerCase() + '.')
    }
    if (current) suggestions.revise(actor, current.id, current.revision, result.data)
    const id = current?.id ?? suggestions.submit(actor, result.data)
    clear()
    open(selection, 'My suggestions', id)
    return { announcement: suggestionLabel(id) + (current ? ' revised.' : ' submitted for private review.') }
  }, 'primary')
  const row = actions(submit)
  if (current) row.append(button('Back to suggestion', () => open(selection, 'My suggestions', current.id)))
  card.append(row)
  return card
}

function content(input: SuggestionInput) {
  const list = node('dl')
  list.append(node('dt', 'Description'), node('dd', input.description),
    node('dt', 'Problem or motivation'), node('dd', input.problem),
    node('dt', 'Proposed improvement'), node('dd', input.improvement))
  return list
}

function suggestionCard({ button }: SuggestionControls, selection: Selection, item: Personal | Managed | PublishedSuggestion) {
  const card = panel(item.label + ' · ' + item.input.title)
  card.dataset.result = detail
  const meta = node('div', '', 'activity-meta')
  meta.append(node('span', item.status, 'activity-state active'))
  if ('awaitingClarification' in item && item.awaitingClarification) meta.append(node('span', 'Clarification requested', 'activity-state'))
  if (item.input.category) meta.append(node('small', item.input.category))
  if ('author' in item) meta.append(node('small', 'From ' + item.author + (item.published ? ' · Public' : ' · Private')))
  card.append(meta, content(item.input))

  // Author and public projections contain only links to published suggestions.
  const links = actions()
  const follow = (id: number) => {
    if ('author' in item) {
      selection.filter = ''
      return open(selection, 'Staff review', id)
    }
    selection.search = undefined
    return open(selection, 'Published', id)
  }
  if (item.duplicateOf) {
    const id = item.duplicateOf
    links.append(button('Original · ' + suggestionLabel(id), () => follow(id)))
  }
  for (const id of item.related) links.append(button('Related · ' + suggestionLabel(id), () => follow(id)))
  if (links.childElementCount) card.append(links)
  return card
}

function logEntry(title: string, at: number, body?: string) {
  const row = node('div', '', 'suggestion-entry')
  row.append(node('small', title + ' · +' + at + ' min'))
  if (body) row.append(node('div', body))
  return row
}

function memberCard(controls: SuggestionControls, selection: Selection, item: Personal | PublishedSuggestion) {
  const { actor, suggestions, button, enabled, muted } = controls
  const card = suggestionCard(controls, selection, item)
  const writable = enabled && !muted
  if ('notifications' in item) {
    const latest = item.notifications.at(-1)!
    if (item.awaitingClarification) card.append(node('p', latest.message, 'suggestion-notice'))
    if (writable && item.canRevise) card.append(button('Revise suggestion', () =>
      open(selection, 'My suggestions', item.id, true), 'primary'))
    card.append(section('Private updates for you',
      ...item.notifications.toReversed().map(event => logEntry(event.status, event.at, event.message))))
  } else {
    const totals = item.upvotes + ' up · ' + item.downvotes + ' down'
    const voting = section('Community votes', node('p', totals + ' · Your vote: ' + (item.vote ?? 'none')))
    if (writable && item.canVote) {
      const group = actions()
      group.setAttribute('role', 'group')
      group.setAttribute('aria-label', 'Vote on ' + item.label)
      for (const choice of ['up', 'down'] as const) {
        const focus = 'suggestion-vote-' + choice
        const vote = button(choice === 'up' ? 'Upvote' : 'Downvote', () => {
          if (choice === item.vote) return focus
          suggestions.vote(actor, item.id, item.revision, item.voteRevision, choice)
          return { focus, announcement: item.label + ' · Your vote is now ' + choice + '.' }
        })
        vote.dataset.result = focus
        vote.setAttribute('aria-pressed', String(choice === item.vote))
        group.append(vote)
      }
      voting.append(group, node('small', 'Choose the other option to change your vote. Votes do not guarantee implementation.'))
    } else if (!item.canVote) voting.append(node('small', 'Voting is closed.'))
    card.append(voting, section('Public status history', ...item.history.toReversed().map(event => logEntry(event.status, event.at))))
  }
  if (item.responses.length) card.append(section('Public staff responses',
    ...item.responses.toReversed().map(event => logEntry('Staff', event.at, event.message))))
  return card
}

function staffHistory(history: History) {
  const log = section('Staff history · Private')
  for (const event of history.toReversed()) {
    const row = logEntry('Revision ' + event.revision + ' · ' + event.actor, event.at)
    switch (event.type) {
      case 'submit':
      case 'revise': {
        const version = node('details')
        version.append(node('summary', (event.type === 'submit' ? 'Submitted' : 'Revised') + ' · ' + event.input.title),
          node('small', event.input.category ?? 'No category'), content(event.input))
        row.append(version)
        break
      }
      case 'clarify': row.append('Clarification requested · ' + event.explanation); break
      case 'transition': row.append(event.status + ' · ' + event.explanation); break
      case 'duplicate': row.append('Duplicate of ' + suggestionLabel(event.target) + ' · ' + event.explanation); break
      case 'link': row.append('Linked ' + suggestionLabel(event.target)); break
      case 'note': row.append('Private note · ' + event.note); break
      case 'respond': row.append('Public response · ' + event.response)
    }
    log.append(row)
  }
  return log
}

function targets(available: ReturnType<Suggestions['relatedTargets']>) {
  const box = select([], 'Choose a suggestion')
  for (const other of available) box.add(new Option(other.label + ' · ' + other.title, other.id + ':' + other.revision))
  return box
}

function decision({ actor, suggestions, button }: SuggestionControls, item: Managed, history: History) {
  const { id, revision, label } = item
  const root = section('Review decision')
  const options = suggestionTransitions[item.status]
  const status = select(options, 'Choose a decision')
  const original = targets(suggestions.duplicateTargets(actor, id))
  const duplicate = status.options[options.indexOf('Duplicate') + 1]
  duplicate.disabled = original.options.length === 1
  const clarify = 'Request clarification'
  if (item.review) status.add(new Option(clarify, clarify))
  if (item.awaitingClarification) {
    status.options[options.indexOf('Published') + 1].disabled = true
    root.append(node('p', 'Waiting for the author to revise before publication.', 'suggestion-notice'))
  }
  const target = field('Original suggestion', original)
  const reason = area('Explain the decision or ask a question.')
  // Private notes and links preserve a decision draft. A new review or revision invalidates it.
  const reviewed = history.findLast(e => ['submit', 'revise', 'clarify', 'duplicate', 'transition'].includes(e.type))!
  const version = node('input')
  version.type = 'hidden'
  version.value = String(reviewed.revision)
  const clear = remember(actor, 'suggestion-decision-' + id, status, original, reason, version)
  if (Number(version.value) !== reviewed.revision || (status.value === 'Duplicate' && (duplicate.disabled || original.selectedIndex < 0))) {
    clear()
    version.value = String(reviewed.revision)
    status.selectedIndex = original.selectedIndex = 0
    reason.value = ''
    root.append(node('p', 'Suggestion or original changed. Review the latest details and enter a new decision.', 'suggestion-notice'))
  }
  const help = node('small', 'Only the author and staff see the explanation. Omit private details and suggestion IDs.')
  help.id = 'suggestion-decision-help'
  reason.setAttribute('aria-describedby', help.id)
  const save = button('Save decision', () => {
    if (!status.value) throw new PracticeFieldError(status, 'Choose a decision.')
    if (status.value === 'Duplicate' && !original.value) throw new PracticeFieldError(original, 'Select an original suggestion.')
    if (!reason.value.trim()) throw new PracticeFieldError(reason, 'Enter an explanation for the author.')
    const next = options[status.selectedIndex - 1]
    const [originalId, originalRevision] = original.value.split(':').map(Number)
    const action = status.value === clarify ? 'Request clarification on ' + label
      : next === 'Published' ? 'Publish all submitted fields of ' + label + ' for everyone'
      : 'Mark ' + label + ' as ' + (next === 'Duplicate' ? 'Duplicate of ' + suggestionLabel(originalId) : next)
    if (!confirm(action + '? The author will receive your explanation.')) return cancelled
    if (status.value === clarify) suggestions.clarify(actor, id, revision, reason.value)
    else if (next === 'Duplicate') suggestions.duplicate(actor, id, revision, originalId, reason.value, originalRevision)
    else suggestions.transition(actor, id, revision, next, reason.value)
    clear()
    return { announcement: label + (status.value === clarify ? ' clarification requested.' : ' updated to ' + next + '.') }
  }, 'primary')
  function update() {
    target.hidden = status.value !== 'Duplicate'
    if (target.hidden && original.hasAttribute('aria-invalid')) clearFieldError()
    save.textContent = status.value === 'Published' ? 'Publish suggestion' : 'Save decision'
  }
  status.onchange = update
  update()
  root.append(field('Decision', status), target, field('Explanation for author', reason), help, save)
  return root
}

function staffCard(controls: SuggestionControls, selection: Selection, item: Managed) {
  const { actor, suggestions, button, enabled } = controls
  const { id, revision, label } = item
  const history = suggestions.history(actor, id)
  const card = suggestionCard(controls, selection, item)
  if (item.published) card.append(node('small', item.upvotes + ' up · ' + item.downvotes + ' down'))
  if (enabled) {
    if (suggestionTransitions[item.status].length) card.append(decision(controls, item, history))
    if (item.published) {
      const response = area('Everyone can read this. Omit private details and suggestion IDs.')
      const clear = remember(actor, 'suggestion-response-' + id, response)
      card.append(section('Community', field('Public response', response), button('Post public response', () => {
        if (!response.value.trim()) throw new PracticeFieldError(response, 'Enter a public response.')
        if (!confirm('Post this response on ' + label + ' for everyone to read?')) return cancelled
        suggestions.respond(actor, id, revision, response.value)
        clear()
        return { announcement: label + ' public response posted.' }
      })))
    }
    const note = area('What should other staff know?')
    const clearNote = remember(actor, 'suggestion-note-' + id, note)
    card.append(section('Staff only', field('Private staff note', note), button('Add private note', () => {
      if (!note.value.trim()) throw new PracticeFieldError(note, 'Enter a private note.')
      suggestions.note(actor, id, revision, note.value)
      clearNote()
      return { announcement: label + ' private note added.' }
    })))
    const related = targets(suggestions.relatedTargets(actor, id))
    if (related.options.length > 1) {
      const clear = remember(actor, 'suggestion-link-' + id + '-' + revision, related)
      if (related.selectedIndex < 0) related.selectedIndex = 0
      card.append(section('Related suggestions', field('Related suggestion', related),
        node('small', 'The author sees links to published suggestions. Everyone sees the link once both are published.'),
        button('Link suggestion', () => {
          if (!related.value) throw new PracticeFieldError(related, 'Choose a suggestion to link.')
          const [target, targetRevision] = related.value.split(':').map(Number)
          if (!confirm('Link ' + suggestionLabel(target) + ' from ' + label + '? Published links will be public.')) return cancelled
          suggestions.link(actor, id, revision, target, targetRevision)
          clear()
          return { announcement: label + ' linked to ' + suggestionLabel(target) + '.' }
        })))
    } else card.append(node('small', 'No other suggestions available to link.'))
  }
  card.append(staffHistory(history))
  return card
}

type Row = Pick<Managed, 'id' | 'label' | 'status'> & { awaitingClarification?: boolean }
function list(controls: SuggestionControls, selection: Selection, rows: (Row & { title: string })[]) {
  const box = node('div', '', 'suggestion-list')
  for (const row of rows) {
    const button = controls.button(row.label + ' · ' + row.title, () => open(selection, selection.mode, row.id), 'ticket-row')
    button.setAttribute('aria-pressed', String(row.id === selection.id && !selection.editing))
    button.append(node('small', row.awaitingClarification ? 'Clarification requested' : row.status))
    box.append(button)
  }
  return box
}

function staffQueue(controls: SuggestionControls, selection: Selection, sidebar: HTMLElement, layout: HTMLElement) {
  const { actor, suggestions } = controls
  const queue = suggestions.queue(actor).sort((a, b) => Number(b.review) - Number(a.review) || b.id - a.id)
  if (!queue.length) {
    sidebar.append(node('p', 'No submissions yet. New suggestions will appear here for private review.'))
    return
  }
  selection.id ??= queue[0].id
  const filter = select(['Needs review', 'Clarification requested', ...suggestionStatuses], 'All suggestions')
  filter.value = selection.filter ?? ''
  const count = node('small')
  count.setAttribute('role', 'status')
  const results = node('div')
  function update() {
    selection.filter = filter.value
    const rows = queue.filter(row => !filter.value || row.status === filter.value ||
      (filter.value === 'Needs review' && row.review) || (filter.value === 'Clarification requested' && row.awaitingClarification))
    count.textContent = (rows.length ? 'Showing ' + rows.length + ' of ' + queue.length + '.' : 'No suggestions match.') +
      (rows.some(row => row.id === selection.id) ? '' : ' The open suggestion is outside this filter.')
    results.replaceChildren(list(controls, selection, rows))
  }
  filter.onchange = update
  update()
  sidebar.append(field('Filter queue', filter), count, results)
  if (queue.some(row => row.id === selection.id)) {
    layout.append(staffCard(controls, selection, suggestions.manage(actor, selection.id)[0]))
  } else sidebar.append(node('p', 'This suggestion is unavailable. Select another suggestion.', 'suggestion-notice'))
}

function published(controls: SuggestionControls, selection: Selection, sidebar: HTMLElement, layout: HTMLElement) {
  const { actor, suggestions, button } = controls
  const all = suggestions.published(actor)
  if (!all.length) {
    sidebar.append(node('p', 'No published suggestions yet. Approved suggestions will appear here for voting.'))
    return
  }
  const query = input(200, 'Search by keyword or ID')
  const statuses = suggestionStatuses.filter(status => status !== 'Pending Review')
  const status = select(statuses, 'All statuses')
  const category = select([...new Set(all.flatMap(row => row.input.category ?? []))].sort(), 'All categories')
  query.value = selection.search?.query ?? ''
  status.value = selection.search?.status ?? ''
  category.value = selection.search?.category ?? ''
  const clear = remember(actor, 'suggestion-search', query, status, category)
  const search = button('Search', () => {
    selection.search = { query: query.value, status: statuses[status.selectedIndex - 1], category: category.value || undefined }
    clear()
    return open(selection, 'Published')
  })
  query.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) search.click()
  }
  const reset = button('Clear filters', () => {
    selection.search = undefined
    clear()
    return open(selection, 'Published')
  })
  const rows = selection.search ? suggestions.published(actor, selection.search) : all
  const count = node('small', rows.length ? 'Showing ' + rows.length + ' of ' + all.length + '.' : 'No suggestions match. Try clearing filters.')
  count.setAttribute('role', 'status')
  sidebar.append(field('Search suggestions', query), field('Status', status), field('Category', category), actions(search, reset), count)
  const current = rows.find(row => row.id === selection.id) ?? rows[0]
  selection.id = current?.id
  sidebar.append(list(controls, selection, rows.map(row => ({ ...row, title: row.input.title }))))
  if (current) layout.append(memberCard(controls, selection, current))
}

function mine(controls: SuggestionControls, selection: Selection, sidebar: HTMLElement, layout: HTMLElement) {
  const rows = controls.suggestions.mine(controls.actor).reverse()
  const current = rows.find(row => row.id === selection.id) ?? (selection.editing ? undefined : rows[0])
  selection.id = current?.id
  const stale = selection.editing && current && !current.canRevise
  if (stale) selection.editing = false
  if (rows.length) sidebar.append(list(controls, selection, rows.map(row => ({ ...row, title: row.input.title }))))
  else sidebar.append(node('p', 'No suggestions yet. Your submissions and private updates will appear here.'))
  if (controls.enabled && !controls.muted && (!current || (selection.editing && current.canRevise))) {
    layout.append(composer(controls, selection, current))
  } else if (current) {
    const card = memberCard(controls, selection, current)
    if (stale) card.querySelector('h2')!.after(node('p',
      'Staff reviewed this suggestion while you were editing. Your changes were not submitted.', 'suggestion-notice'))
    layout.append(card)
  }
}

// Staff workspace navigation bypasses old filters and focuses "suggestion-detail".
export function drawSuggestions(view: HTMLElement, controls: SuggestionControls, requestedId?: number) {
  const { actor, staff, muted, enabled, suggestions, button } = controls
  view.replaceChildren()
  view.classList.add('suggestion-view')
  let profiles = selections.get(suggestions)
  if (!profiles) {
    profiles = new Map()
    selections.set(suggestions, profiles)
  }
  const manage = staff && !muted
  const selection = profiles.get(actor) ?? {
    mode: manage ? 'Staff review' : suggestions.published(actor).length ? 'Published' : 'My suggestions',
  }
  profiles.set(actor, selection)
  if (manage && requestedId !== undefined) {
    selection.filter = ''
    open(selection, 'Staff review', requestedId)
  } else if (!manage && selection.mode === 'Staff review') open(selection, 'My suggestions')
  if (!enabled || muted) view.append(node('p', enabled ? 'Suggestions are read-only during a timeout.'
    : 'Suggestions disabled. Existing suggestions are read-only.', 'suggestion-notice'))
  const nav = actions()
  nav.setAttribute('role', 'group')
  nav.setAttribute('aria-label', 'Suggestion views')
  const modes: Mode[] = ['Published', 'My suggestions']
  if (manage) modes.push('Staff review')
  for (const mode of modes) {
    const tab = button(mode, () => open(selection, mode))
    tab.setAttribute('aria-pressed', String(selection.mode === mode))
    nav.append(tab)
  }
  if (enabled && !muted) nav.append(button('New suggestion', () => open(selection, 'My suggestions', undefined, true), 'primary'))
  const layout = node('div', '', 'suggestion-layout')
  const sidebar = panel(selection.mode === 'Published' ? 'Published suggestions' : selection.mode)
  sidebar.dataset.result = inbox
  layout.append(sidebar)
  switch (selection.mode) {
    case 'Staff review': staffQueue(controls, selection, sidebar, layout); break
    case 'Published': published(controls, selection, sidebar, layout); break
    case 'My suggestions': mine(controls, selection, sidebar, layout)
  }
  view.append(nav, layout)
}
