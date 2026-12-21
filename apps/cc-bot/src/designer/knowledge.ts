import {
  knowledgeKinds, type KnowledgeBase, type KnowledgeInput, type KnowledgeRating, type PublishedArticle,
} from '@reaperdxni/discord-community'
import { node } from './dom.ts'
import { type Button, cancelled, field, input, message, panel, PracticeFieldError, remember } from './practice-controls.ts'

type Query = { query: string, version: string } | { subject: string, message: string, category: string }
type Result = { article: PublishedArticle, explanation: string }
export type KnowledgeControls = {
  knowledge: KnowledgeBase
  search: (articles: PublishedArticle[], input: Query, limit: number) => Result[]
  actor: string
  staff: boolean
  muted: boolean
  enabled: boolean
  button: Button
}

type Managed = ReturnType<KnowledgeBase['manage']>[number]
const selections = new WeakMap<KnowledgeBase, Map<string, number>>()

function metadata(article: KnowledgeInput) {
  const versions = article.affectedVersions
  return node('small', [
    article.kind, article.category, versions.length && 'Versions ' + versions.join(', '),
    article.tags.length && article.tags.join(' · '),
  ].filter(Boolean).join(' · '), 'kb-meta')
}

function solution(controls: KnowledgeControls, { article, explanation }: Result, prefix: string, expand: boolean) {
  const { actor, knowledge, enabled, muted, button } = controls
  const details = node('details', '', 'kb-solution')
  details.open = expand || !!article.rating
  const heading = node('summary', article.title)
  if (explanation) heading.append(node('small', explanation, 'kb-match'))
  const body = node('div', article.body, 'kb-text')
  details.append(heading, metadata(article), body)
  if (!enabled || muted) return details
  const choices = node('div', '', 'actions kb-vote')
  choices.setAttribute('role', 'group')
  choices.setAttribute('aria-label', 'Rate ' + article.title)
  choices.append(node('small', article.rating ? 'Your rating' : 'Was this helpful?'))
  function vote(label: string, rating: KnowledgeRating) {
    const focus = prefix + '-' + article.id + '-' + rating
    const action = button(label, () => {
      if (article.rating !== rating) knowledge.rate(actor, article.id, article.revision, rating)
      return focus
    })
    action.dataset.result = focus
    action.setAttribute('aria-pressed', String(article.rating === rating))
    choices.append(action)
  }
  vote('Helpful', 'helpful')
  vote('Unhelpful', 'unhelpful')
  details.append(choices)
  return details
}

function results(controls: KnowledgeControls, ticket: boolean) {
  const root = node('div', '', 'kb-results')
  const status = node('small')
  status.setAttribute('role', 'status')
  const list = node('div', '', 'kb-list')
  root.append(status, list)
  const articles = controls.knowledge.published(controls.actor)
  function show(query: Query) {
    list.replaceChildren()
    const empty = 'query' in query ? !query.query.trim() : !query.subject.trim() && !query.message.trim()
    if (!articles.length || (empty && ticket)) {
      status.textContent = !articles.length ? 'No published articles yet.' : 'Enter a subject or message to see related articles.'
      return
    }
    if ('query' in query && empty && query.version.trim()) {
      status.textContent = 'Enter a keyword to search within this version.'
      return
    }
    let matches: Result[]
    try {
      matches = empty ? articles.map(article => ({ article, explanation: '' })) :
        controls.search(articles, query, ticket ? 3 : 10)
    } catch {
      status.textContent = ticket ? 'Suggestions unavailable. You can still open a ticket.' : 'Search unavailable. Try again.'
      return
    }
    status.textContent = !matches.length ? (ticket ? 'No related articles found. You can still open a ticket.'
      : 'No matches. Try another keyword or clear the version.') :
      'Showing ' + matches.length + (matches.length === 1 ? ' article.' : ' articles.')
    matches.forEach((result, index) => {
      list.append(solution(controls, result, ticket ? 'ticket-solution' : 'kb-solution', !empty && index === 0))
    })
  }
  return { root, show }
}

// Insert before Open ticket. Only read the current composer's controls, never
// a ticket record. An unavailable suggestion must not interrupt submission.
export function ticketAssistance(controls: KnowledgeControls, type: HTMLSelectElement, subject: HTMLInputElement,
  body: HTMLTextAreaElement) {
  const section = node('section', '', 'kb-assistance')
  section.setAttribute('aria-label', 'Related articles')
  if (!controls.enabled) {
    section.append(node('small', 'Article suggestions are off. You can still open a ticket.'))
    return section
  }
  section.append(node('h3', 'Related articles'))
  try {
    const { root, show } = results(controls, true)
    section.append(root)
    function update() {
      show({ subject: subject.value, message: body.value, category: type.value })
    }
    for (const control of [type, subject, body]) control.addEventListener('input', update)
    update()
  } catch {
    section.replaceChildren(node('small', 'Suggestions unavailable. You can still open a ticket.'))
  }
  return section
}

function searchPanel(controls: KnowledgeControls) {
  const card = panel('Published articles')
  const query = input(200, 'Search by topic, tag or keyword')
  const version = input(40, 'Any version')
  remember(controls.actor, 'knowledge-search', query, version)
  const filters = node('div', '', 'kb-pair')
  filters.append(field('Search articles', query), field('Game version (optional)', version))
  const { root, show } = results(controls, false)
  const update = () => show({ query: query.value, version: version.value })
  query.oninput = version.oninput = update
  update()
  card.append(filters, root)
  return card
}

// Mirror the knowledge schema after trimming each field or comma-separated label.
function checkCharacters(control: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const text = control instanceof HTMLTextAreaElement ? value.replaceAll('\n', '') : value
  const invalid = /[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.exec(text)?.[0]
  if (!invalid) return
  if (invalid === '\t') throw new PracticeFieldError(control, 'Tabs are not supported. Replace them with spaces.')
  const code = invalid.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')
  const type = /\p{Cs}/u.test(invalid) ? 'invalid Unicode character' : 'hidden control character'
  throw new PracticeFieldError(control, 'Remove the ' + type + ' (U+' + code + ').')
}

function labels(control: HTMLInputElement) {
  const values = control.value.trim() ? control.value.split(',').map(value => value.trim()) : []
  for (const value of values) checkCharacters(control, value)
  if (values.length > 20 || values.some(value => !value || value.length > 40) ||
      new Set(values.map(value => value.normalize('NFKC').toLowerCase())).size !== values.length) {
    throw new PracticeFieldError(control, 'Use up to 20 distinct comma-separated entries of 1–40 characters each.')
  }
  return values
}

function editor(controls: KnowledgeControls, select: (id: number) => void, current?: Managed) {
  const { knowledge, actor, button, enabled } = controls
  const card = panel(current ? 'Article #' + current.id : 'New article')
  card.dataset.result = 'knowledge-editor'
  if (current) {
    const state = current.publication ? 'Published' : 'Private draft'
    const status = node('div', '', 'activity-meta')
    status.append(node('span', state + ' · Revision ' + current.revision,
      'activity-state ' + (current.publication ? 'active' : 'kb-draft')))
    if (!current.publication) status.append(node('small', current.publishedRevision
      ? 'Members still see revision ' + current.publishedRevision + '.' : 'Only active staff can see this draft.'))
    card.append(status)
  }
  const kind = node('select')
  for (const name of knowledgeKinds) kind.add(new Option(name, name))
  const title = input(120, 'Name the issue or question')
  const category = input(60, 'Exploration')
  const versions = input(840, '1.0, 1.1')
  const tags = input(840, 'Map, journal')
  const body = message('Describe the solution or workaround using fictional details.')
  body.rows = 5
  body.maxLength = 4000
  if (current) {
    kind.value = current.kind
    title.value = current.title
    category.value = current.category
    versions.value = current.affectedVersions.join(', ')
    tags.value = current.tags.join(', ')
    body.value = current.body
  }
  const fields = [kind, title, category, versions, tags, body]
  const initial = fields.map(control => control.value)
  // Remember the base revision alongside the text. Another staff profile
  // may have revised this article since the unsent edits were started.
  const base = node('input')
  base.type = 'hidden'
  base.value = String(current?.revision ?? 0)
  const clear = remember(actor, 'knowledge-' + (current?.id ?? 'new'), ...fields, base)
  const stale = Number(base.value) !== (current?.revision ?? 0)
  const actions = node('div', '', 'actions')
  const note = node('small')
  const dirty = () => fields.some((control, index) => control.value !== initial[index])
  const cleanOnly: HTMLButtonElement[] = []
  if (enabled) {
    const typeRow = node('div', '', 'kb-pair')
    typeRow.append(field('Article type', kind), field('Category', category))
    const labelsRow = node('div', '', 'kb-pair')
    labelsRow.append(field('Affected versions', versions), field('Tags', tags))
    card.append(field('Article title', title), typeRow, field('Article body', body), labelsRow,
      node('small', 'Separate versions and tags with commas. Both are optional.'))
    const save = button('Save draft', () => {
      for (const [control, name] of [[title, 'a title'], [category, 'a category'], [body, 'the article body']] as const) {
        const value = control.value.trim()
        if (!value) throw new PracticeFieldError(control, 'Enter ' + name + '.')
        checkCharacters(control, value)
      }
      const input: KnowledgeInput = {
        kind: knowledgeKinds[kind.selectedIndex], title: title.value, category: category.value,
        body: body.value, affectedVersions: labels(versions), tags: labels(tags),
      }
      if (current) knowledge.revise(actor, current.id, current.revision, input)
      else select(knowledge.create(actor, input))
      clear()
      return { announcement: 'Private draft saved.' }
    }, 'primary')
    actions.append(save)
    let publish: HTMLButtonElement | undefined
    if (current && !current.publication) {
      publish = button('Publish article', () => {
        if (!confirm('Publish revision ' + current.revision + ' of “' + current.title + '” to all sample members?')) return cancelled
        knowledge.publish(actor, current.id, current.revision)
        clear()
        return { announcement: 'Article published.' }
      })
      actions.append(publish)
      cleanOnly.push(publish)
    }
    const discard = button('Discard edits', () => {
      if (!confirm('Discard unsaved edits and return to the latest saved version?')) return cancelled
      clear()
    }, 'quiet')
    actions.append(discard)
    function update() {
      const changed = dirty()
      save.disabled = stale || (!!current && !changed)
      save.classList.toggle('primary', !save.disabled)
      publish?.classList.toggle('primary', !changed && !stale)
      discard.hidden = !changed && !stale
      for (const action of cleanOnly) action.disabled = changed || stale
      note.textContent = stale ? 'A newer revision exists. Copy your edits before discarding them to load the latest version.'
        : changed ? 'Unsaved edits. Save a draft before publishing or recovering a revision.' : ''
    }
    for (const control of fields) control.addEventListener('input', update)
    card.append(actions, note)
    if (current) card.append(history(controls, current, clear, cleanOnly))
    update()
  } else if (current) {
    card.append(history(controls, current, clear, cleanOnly))
  }
  return card
}

function history(controls: KnowledgeControls, current: Managed, clear: () => void, cleanOnly: HTMLButtonElement[]) {
  const { actor, knowledge, enabled, button } = controls
  const list = node('section', '', 'kb-history')
  list.append(node('h3', 'Revision history'))
  for (const row of knowledge.history(actor, current.id).reverse()) {
    const item = node('details')
    const label = row.publication ? 'Published' : 'Draft'
    item.append(node('summary', 'Revision ' + row.revision + ' · ' + label + ' · ' + row.title))
    const audit = [
      'Saved by ' + row.author + ' at +' + row.createdAt + ' min',
      row.recoveredFrom && 'Recovered from revision ' + row.recoveredFrom,
      row.publication && 'Published by ' + row.publication.by + ' at +' + row.publication.at + ' min',
      row.publication && row.helpful + ' helpful · ' + row.unhelpful + ' unhelpful',
    ]
    item.append(node('small', audit.filter(Boolean).join(' · ')), metadata(row), node('div', row.body, 'kb-text'))
    if (enabled && row.revision < current.revision) {
      const recover = button('Recover revision ' + row.revision, () => {
        if (!confirm('Copy revision ' + row.revision + ' into a new private draft? The published article stays unchanged.')) return cancelled
        knowledge.recover(actor, current.id, current.revision, row.revision)
        clear()
        return { announcement: 'Revision recovered into a private draft.' }
      })
      cleanOnly.push(recover)
      item.append(recover)
    }
    list.append(item)
  }
  return list
}

// The staff workspace can pass a requested article ID and then focus the
// existing practice target "knowledge-editor" after revealing the view.
export function drawKnowledge(view: HTMLElement, controls: KnowledgeControls, requestedId?: number) {
  const { actor, knowledge, staff, muted, enabled, button } = controls
  view.replaceChildren()
  view.classList.add('kb-view')
  if (!enabled || muted) view.append(node('p', enabled
    ? 'Articles are read-only during a timeout.' : 'Knowledge base disabled. Existing articles are read-only.', 'kb-notice'))
  if (staff && !muted) {
    let selected = selections.get(knowledge)
    if (!selected) {
      selected = new Map()
      selections.set(knowledge, selected)
    }
    const select = (id: number) => { selected.set(actor, id) }
    if (requestedId !== undefined) select(requestedId)
    const articles = knowledge.manage(actor)
    const currentId = selected.get(actor) ?? articles[0]?.id
    const current = articles.find(item => item.id === currentId)
    const layout = node('div', '', 'kb-maintenance')
    const queue = panel('Manage articles')
    if (enabled) queue.append(button('New article', () => { select(0); return 'knowledge-editor' }, 'primary'))
    if (!articles.length) queue.append(node('p', 'No articles yet. Saved drafts are visible only to staff.'))
    const list = node('div', '', 'kb-list')
    for (const article of articles) {
      const row = button('#' + article.id + ' · ' + article.title, () => {
        select(article.id)
        return 'knowledge-editor'
      }, 'ticket-row')
      row.append(node('small', (article.publication ? 'Published' : 'Private draft') + ' · Revision ' + article.revision))
      row.setAttribute('aria-pressed', String(currentId === article.id))
      list.append(row)
    }
    queue.append(list)
    layout.append(queue)
    if (enabled || current) layout.append(editor(controls, select, current))
    view.append(layout)
  }
  view.append(searchPanel(controls))
}
