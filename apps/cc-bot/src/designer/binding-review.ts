import type { Config } from '@reaperdxni/discord-core'
import { bindObservation, inventory, type Bindings, type Observation } from '@reaperdxni/discord-core/observation'
import { node } from './dom.ts'

type Inventory = ReturnType<typeof inventory>
type Resource = Inventory['draft'][number]

function context(item: Resource, list: Resource[]) {
  if (item.parent) return list.find(parent => parent.id === item.parent)?.name + ' · ' + item.parent
  return item.kind === 'role' || item.kind === 'category' ? '' : 'No category'
}

function matches(item: Resource, list: Resource[], search: string) {
  return [item.name, item.id, item.kind, context(item, list)].join(' ').toLowerCase().includes(search.trim().toLowerCase())
}

export function availableTargets(items: Inventory, selected: Bindings, resource: Resource, search: string) {
  const assigned = new Set(selected.links.map(link => link.discordId))
  return items.observed.filter(item => !item.managed && item.kind === resource.kind &&
    !assigned.has(item.id) && matches(item, items.observed, search))
}

export function changeBinding(config: Config, observation: Observation, selected: Bindings,
  resourceId: string, discordId: string | null): Bindings {
  const links = selected.links.filter(link => link.resourceId !== resourceId)
  if (discordId !== null) links.push({ resourceId, discordId })
  const next = { ...selected, links }
  bindObservation(config, observation, next)
  return next
}

function identity(item: Resource, list: Resource[]) {
  const box = node('span', '', 'binding-identity')
  box.append(node('strong', item.name), node('small', item.kind + ' · ' + item.id))
  const parent = context(item, list)
  if (parent) box.append(node('small', parent))
  return box
}

function action(text: string, label: string, click: () => void) {
  const button = node('button', text)
  button.type = 'button'
  button.setAttribute('aria-label', label)
  button.onclick = click
  return button
}

function searchBox(label: string, hint: string) {
  const input = node('input')
  input.type = 'search'
  input.placeholder = hint
  input.setAttribute('aria-label', label)
  return input
}

const pageSize = 10
const views = new WeakMap<Observation, { search: string, status: string, page: number }>()

export function renderBindingReview(root: HTMLElement, config: Config, observation: Observation,
  selected: Bindings, onChange: (next: Bindings) => void): void {
  const items = inventory(config, observation)
  const links = new Map(selected.links.map(link => [link.resourceId, link.discordId]))
  const view = views.get(observation) ?? { search: '', status: 'All', page: 0 }
  views.set(observation, view)
  const panel = node('div', '', 'binding-review')
  const header = node('div', '', 'binding-header')
  header.append(node('h2', observation.name), node('strong', links.size + ' linked · ' + (items.draft.length - links.size) + ' unlinked in draft'))
  const captured = new Date(observation.capturedAt).toLocaleString('en-GB', { timeZone: 'UTC', timeZoneName: 'short' })
  panel.append(header, node('p', 'Captured ' + captured + ' · ' + (items.observed.length - links.size) + ' unmanaged in Discord'),
    node('p', 'Check the Discord ID before linking. Unlinked draft items may appear as new resources.'))

  const filters = node('div', '', 'binding-filters')
  const search = searchBox('Search design or linked Discord names, IDs or kinds', 'Search by name, ID or kind')
  search.value = view.search
  const status = node('select')
  status.setAttribute('aria-label', 'Filter by link status')
  for (const name of ['All', 'Linked', 'Unlinked']) status.append(node('option', name))
  status.value = view.status
  filters.append(search, status)
  const pager = node('div', '', 'binding-pager')
  const count = node('small')
  count.setAttribute('role', 'status')
  const rows = node('div')
  const back = action('Previous', 'Previous design resources', () => turn(-1))
  const forward = action('Next', 'Next design resources', () => turn(1))
  pager.append(count, back, forward)
  panel.append(filters, pager, rows)
  const linked = (item: Resource) => items.observed.find(target => target.id === links.get(item.id))

  function turn(step: number) {
    view.page += step
    draw()
    rows.querySelector('button')?.focus()
  }

  function row(item: Resource) {
    const group = node('div', '', 'binding-row')
    const current = linked(item)
    const description = item.name + ' (' + item.kind + ', ' + item.id + ')'
    group.setAttribute('role', 'group')
    group.setAttribute('aria-label', 'Design resource ' + description)
    const picker = node('div', '', 'binding-picker')
    picker.hidden = true
    const button = action(current ? 'Unlink' : 'Choose match', (current ? 'Unlink ' : 'Choose match for ') + description, () => {
      if (current) return update(null)
      picker.hidden = !picker.hidden
      button.setAttribute('aria-expanded', String(!picker.hidden))
      if (picker.hidden) return
      const query = searchBox('Search Discord matches for ' + description, 'Find Discord resources by ID, name or category')
      const results = node('div', '', 'binding-options')
      const summary = node('small')
      summary.setAttribute('role', 'status')
      picker.replaceChildren(query, summary, results)
      function list() {
        const choices = availableTargets(items, selected, item, query.value)
        summary.textContent = choices.length ? 'Available matches · ' + choices.length : 'No available matches.'
        results.replaceChildren()
        for (const target of choices) {
          const option = node('button')
          option.type = 'button'
          option.value = target.id
          option.append(identity(target, items.observed), node('span', 'Link'))
          option.onclick = () => update(target.id)
          results.append(option)
        }
      }
      query.oninput = list
      picker.onkeydown = event => {
        if (event.key === 'Escape') {
          event.preventDefault()
          button.click()
          button.focus()
        }
      }
      list()
      query.focus()
    })
    function update(id: string | null) {
      onChange(changeBinding(config, observation, selected, item.id, id))
      const next = root.querySelector<HTMLElement>('[data-resource="' + item.id + '"]') ??
        root.querySelector<HTMLElement>('.binding-row button') ?? root.querySelector<HTMLInputElement>('.binding-filters input')
      next?.focus()
    }
    button.dataset.resource = item.id
    if (!current) button.setAttribute('aria-expanded', 'false')
    const target = current ? identity(current, items.observed) : node('small', 'Unlinked')
    if (current) target.prepend(node('small', 'Linked Discord resource', 'binding-linked'))
    group.append(identity(item, items.draft), target, button, picker)
    return group
  }

  function draw() {
    const filtered = items.draft.filter(item => {
      const target = linked(item)
      if (view.status !== 'All' && view.status !== (target ? 'Linked' : 'Unlinked')) return false
      return matches(item, items.draft, view.search) || (target && matches(target, items.observed, view.search))
    })
    view.page = Math.min(view.page, Math.max(0, Math.ceil(filtered.length / pageSize) - 1))
    const start = view.page * pageSize
    const page = filtered.slice(start, start + pageSize)
    count.textContent = page.length ? 'Design resources ' + (start + 1) + '–' + (start + page.length) + ' of ' + filtered.length
      : 'No design resources to show.'
    back.disabled = start === 0
    forward.disabled = start + page.length >= filtered.length
    back.hidden = forward.hidden = filtered.length <= pageSize
    rows.replaceChildren(...page.map(row))
  }
  search.oninput = status.onchange = () => {
    view.page = 0
    view.search = search.value
    view.status = status.value
    draw()
  }
  draw()
  root.replaceChildren(panel)
}

// Previously validated pairs may become invalid after a draft edit.
export function staleLinks(config: Config, observation: Observation, selected: Bindings) {
  const { draft, observed } = inventory(config, observation)
  const kinds = new Map(draft.map(item => [item.id, item.kind]))
  const targets = new Map(observed.map(item => [item.id, item.kind]))
  return selected.links.filter(link => kinds.get(link.resourceId) !== targets.get(link.discordId))
}
