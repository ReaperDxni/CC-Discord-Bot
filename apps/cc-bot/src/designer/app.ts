import { activeBotModuleIds, schema, matrix, simulate, serialize, parseConfig, SetupError, liveBlocker, type Channel, type Config } from '@reaperdxni/discord-core'
import type { PracticeBot } from '../practice.ts'
import { get, node, download } from './dom.ts'
import { serverChangeWarning, updatePractice } from './practice.ts'
import { onboardingIssues, updateWelcome, welcomeChanged } from './welcome.ts'
import { verificationChanged } from './verification.ts'
import { updateScenario } from './scenario.ts'
import { setupMenu, closeMenu } from './navigation.ts'
import { changes } from './diff.ts'
import { renderOverview, type OverviewData } from './overview.ts'

declare const REPOSITORY_CONFIG: Config
declare const BOT_REPORT: Pick<OverviewData, 'moduleStatuses' | 'diagnostics' | 'extensions'>
declare global {
  const BOT_RUNTIME: PracticeBot | undefined
}
const base = REPOSITORY_CONFIG
let draft = base
const role = get('role') as HTMLSelectElement
const editor = get('editor') as HTMLDialogElement
const fields = get('fields')
const form = get('form') as HTMLFormElement
let layoutReview: Pick<OverviewData, 'changes' | 'blocker'> | undefined

function refreshOverview() {
  const root = get('overview-view')
  if (!layoutReview || root.hidden) return
  const onboarding: ('welcome' | 'verification')[] = []
  if (welcomeChanged()) onboarding.push('welcome')
  if (verificationChanged()) onboarding.push('verification')
  renderOverview(root, { ...BOT_REPORT, ...layoutReview, onboarding, issues: onboardingIssues() }, showTab)
}

async function render(config: Config) {
  const { state, created, remaining } = await simulate(config)
  const rows = matrix(state)
  const diff = changes(base, config)
  const tree = get('tree')
  const table = get('matrix') as HTMLTableElement

  // Keep the selected member view through role renames, even when names are reused.
  const selected = draft.roles.find(item => item.name === role.value)
  const previous = selected ? config.roles.find(item => item.id === selected.id)?.name ?? '@everyone' : role.value
  draft = config
  get('server').textContent = config.server.name
  const names = ['@everyone', ...config.roles.map(role => role.name)]
  role.replaceChildren(new Option('All channels', ''), ...names.map(name => new Option(name, name)))
  if (names.includes(previous)) role.value = previous

  function renderTree() {
    tree.replaceChildren()
    const column = names.indexOf(role.value)
    config.categories.forEach((category, i) => {
      const access = rows[i].access[column]
      if (access === 'Hidden') return
      const group = node('button')
      group.dataset.category = String(i)
      group.onclick = () => editCategory(i, 'tree')
      group.append(node('strong', category.name), node('small', access ?? (category.access === 'private' ? 'Private' : '')))
      for (const channel of category.channels) {
        const audio = channel.type === 'voice' || channel.type === 'stage'
        const suffix = ['text', 'voice'].includes(channel.type) ? '' : ' · ' + channel.type
        const entry = node('span', channel.name + suffix, audio ? 'voice' : 'text')
        entry.title = JSON.stringify(channel)
        group.append(entry)
      }
      tree.append(group)
    })
    if (!tree.childElementCount) tree.append(node('p', 'No visible channels.'))
  }
  role.onchange = renderTree
  renderTree()

  const channels = config.categories.flatMap(c => c.channels)
  const audio = channels.filter(ch => ch.type === 'voice' || ch.type === 'stage').length
  const counts = [config.roles.length, rows.length, channels.length - audio, audio]
  const icons = [
    'M12 3 4 6v6q0 5 8 9 8-4 8-9V6Z',
    'M3 5h7l2 3h9v12H3ZM3 10h18',
    'M10 3 6 21M18 3l-4 18M4 9h17M3 15h17',
    'M3 9h4l5-5v16l-5-5H3ZM16 9q3 3 0 6M19 6q6 6 0 12',
  ]
  get('stats').replaceChildren(...['Roles', 'Categories', 'Text & forums', 'Voice & stage'].map((label, i) => {
    const stat = node('div')
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    icon.setAttribute('viewBox', '0 0 24 24')
    const path = document.createElementNS(icon.namespaceURI, 'path')
    path.setAttribute('d', icons[i])
    icon.append(path)
    stat.append(icon, node('strong', String(counts[i])), node('span', label))
    return stat
  }))

  table.replaceChildren()
  const header = table.createTHead().insertRow()
  header.append(node('th', 'Category'), ...names.map(name => node('th', name)))
  const body = table.createTBody()
  rows.forEach(({ name, access }, i) => {
    const row = body.insertRow()
    const edit = node('button', name)
    edit.dataset.category = String(i)
    edit.onclick = () => editCategory(i, 'matrix')
    const th = node('th')
    th.append(edit, node('small', config.categories[i].access))
    row.append(th)
    for (const value of access) row.insertCell().append(node('span', value, value))
  })
  get('result').textContent = '✓  Simulation passed  ·  ' + created + ' objects created in memory  ·  ' + remaining + ' pending on second pass'
  const blocker = liveBlocker(config) ?? ''
  get('blocker').textContent = blocker
  layoutReview = { changes: diff, blocker }
  get('count').textContent = String(diff.length)
  get('reset').toggleAttribute('disabled', !diff.length)
  get('lines').replaceChildren(...(diff.length ? diff : ['No draft changes.']).map(line =>
    node('div', line, line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : '')))
  updatePractice(config)
  updateWelcome(config)
  refreshOverview()
  await updateScenario(config, state)
}

function openEditor(title: string, value: () => unknown, afterSave?: () => void) {
  get('error').textContent = ''
  get('title').textContent = title
  form.onsubmit = async event => {
    event.preventDefault()
    let input: unknown
    try {
      input = value()
    } catch (error) {
      get('error').textContent = error instanceof SetupError ? error.message : 'Unable to edit this configuration.'
      return
    }
    const result = schema.safeParse(input)
    if (!result.success) {
      get('error').textContent = result.error.issues.map(issue =>
        [issue.path.join('.'), issue.message].filter(Boolean).join(' — ')).join('\n')
      return
    }
    const warning = serverChangeWarning(result.data)
    if (warning && !confirm(warning)) {
      get('save').focus()
      return
    }
    await render(result.data)
    if (afterSave) editor.addEventListener('close', afterSave, { once: true })
    editor.close()
  }
  editor.showModal()
}

function area(label: string, value: string, rows: number) {
  const field = node('label', label)
  const input = node('textarea')
  input.rows = rows
  input.spellcheck = false
  input.value = value
  field.append(input)
  fields.append(field)
  return input
}

function editCategory(index: number, source: 'tree' | 'matrix' = 'tree') {
  const category = draft.categories[index]
  const name = node('input')
  name.value = category?.name ?? ''
  const label = node('label', 'Category name')
  label.append(name)
  const mode = node('select')
  mode.append(new Option('Standard', 'standard'), new Option('Restricted posting', 'announcements'), new Option('Private', 'private'))
  mode.value = category?.access ?? 'standard'
  const access = node('label', 'Access')
  access.append(mode)
  const roles = node('fieldset')
  const legend = node('legend')
  roles.append(legend)
  const assigned = category?.roles ?? []
  const choices = [...new Set([...assigned, ...draft.roles.map(role => role.id)])]
  const boxes = choices.map(roleId => {
    const box = node('input')
    box.type = 'checkbox'
    box.checked = assigned.includes(roleId)
    const item = node('label', draft.roles.find(role => role.id === roleId)!.name)
    item.prepend(box)
    roles.append(item)
    return box
  })
  function updateRoles() {
    roles.hidden = mode.value === 'standard'
    legend.textContent = mode.value === 'private' ? 'Visible to' : 'Can post'
  }
  mode.onchange = updateRoles
  updateRoles()
  fields.replaceChildren(label, access, roles)
  const rows = node('div')
  const add = node('button', '+ Add channel')
  add.type = 'button'
  fields.append(node('p', 'Channels · use Edit JSON for detailed settings'), rows, add)
  const edits = new Map<HTMLElement, () => Channel>()
  function updateRemoveLabel(row: HTMLElement, index: number) {
    const name = row.querySelector('input')!.value.trim() || 'Unnamed channel'
    row.querySelector('button')!.setAttribute('aria-label', 'Remove channel ' + (index + 1) + ' from draft: ' + name)
  }
  function addRow(channel: Channel) {
    const row = node('div', '', 'channel-row')
    const kind = node('select')
    kind.setAttribute('aria-label', 'Channel type')
    for (const type of ['text', 'voice', 'announcement', 'forum', 'stage']) kind.add(new Option(type, type))
    kind.value = channel.type
    const input = node('input')
    input.setAttribute('aria-label', 'Channel name')
    input.value = channel.name
    input.required = true
    const remove = node('button', '×')
    remove.type = 'button'
    input.oninput = () => updateRemoveLabel(row, Array.from(edits.keys()).indexOf(row))
    remove.onclick = () => {
      const next = row.nextElementSibling?.querySelector('input') ?? add
      edits.delete(row)
      row.remove()
      Array.from(edits.keys()).forEach(updateRemoveLabel)
      next.focus()
    }
    row.append(kind, input, remove)
    rows.append(row)
    updateRemoveLabel(row, edits.size)
    edits.set(row, () => ({ ...channel, type: kind.value as Channel['type'], name: input.value }))
  }
  add.onclick = () => addRow({ id: crypto.randomUUID(), name: '', type: 'text' })
  if (category) category.channels.forEach(addRow)
  else add.click()
  openEditor(category ? 'Edit category' : 'Add category', () => {
    const categories = [...draft.categories]
    categories[index] = {
      id: category?.id ?? crypto.randomUUID(),
      name: name.value, access: mode.value as Config['categories'][number]['access'],
      channels: Array.from(edits.values(), read => read()),
      roles: choices.filter((_, i) => boxes[i].checked),
    }
    return { ...draft, categories }
  }, () => {
    // The rendered tree may omit the category under the selected role.
    const replacement = get(source).querySelector<HTMLButtonElement>('button[data-category="' + index + '"]')
    const target = replacement ?? get('page-title')
    target.focus()
  })
}

const tabs = { overview: 'overview-view', access: 'permissions', diff: 'review', scenario: 'scenario-view', welcome: 'welcome-view', verification: 'verification-view',
  updates: 'updates-view', selfRoles: 'self-roles-view', giveaways: 'giveaways-view', suggestions: 'suggestions-view', bugs: 'bugs-view', knowledge: 'knowledge-view', workload: 'workload-view', tickets: 'tickets-view', moderation: 'moderation-view', events: 'events-view', polls: 'polls-view',
}
export type Tab = keyof typeof tabs
export function showTab(tab: Tab, focus = true) {
  closeMenu()
  for (const [id, section] of Object.entries(tabs)) {
    if (id === tab) get(id).setAttribute('aria-current', 'page')
    else get(id).removeAttribute('aria-current')
    get(section).hidden = id !== tab
  }
  const community = tab === 'welcome' || tab === 'verification'
  const practice = ['updates', 'selfRoles', 'giveaways', 'suggestions', 'bugs', 'knowledge', 'workload', 'tickets', 'moderation', 'events', 'polls'].includes(tab)
  const disabled = activeBotModuleIds.find(id => id === tab && BOT_RUNTIME?.config.modules[id] === false)
  const notice = get('module-notice')
  notice.hidden = !disabled
  if (disabled) {
    const effect = disabled === 'welcome' ? 'Review the template below. Member joins are skipped.'
      : disabled === 'verification' ? 'You can edit the rule. Sample members cannot accept it.'
      : 'This exercise is read-only. You can still switch profiles and review available records.'
    notice.replaceChildren(node('strong', get(disabled).textContent + ' disabled in bot.json. '), effect)
  }
  const design = tab === 'access' || tab === 'diff' || tab === 'scenario'
  const title = get('page-title')
  title.textContent = tab === 'diff' ? 'Draft changes' : get(tab).textContent
  get('stats').hidden = get('design').hidden = get('preview').hidden = !design
  get('draft-actions').hidden = community || practice
  get('blocker').hidden = !design
  get('practice').hidden = !practice
  get('open-workload').hidden = tab === 'workload'
  get('result').hidden = !design || tab === 'scenario'
  if (practice) updatePractice(draft)
  get('community-issue').hidden = !community
  if (tab === 'overview') refreshOverview()
  if (focus) {
    document.querySelector('main')!.scrollTop = 0
    window.scrollTo(0, 0)
    title.focus({ preventScroll: true })
  }
}
for (const tab of Object.keys(tabs) as (keyof typeof tabs)[]) {
  get(tab).onclick = () => showTab(tab)
}
get('cancel').onclick = () => editor.close()
get('add').onclick = () => editCategory(draft.categories.length)
get('edit').onclick = () => {
  fields.replaceChildren()
  const text = area('Server configuration', serialize(draft), 20)
  openEditor('Edit JSON', () => parseConfig(text.value, draft.server.name))
}
get('reset').onclick = async () => {
  const warning = serverChangeWarning(base)
  if (!confirm('Restore the bundled server layout? Onboarding settings stay unchanged.' +
    (warning ? '\n\n' + warning : ''))) return
  await render(base)
  get('page-title').focus()
}
get('export').onclick = () => download('server.json', serialize(draft))

setupMenu()
get('open-workload').onclick = () => showTab('workload')
const initial = location.hash.slice(1)
showTab(Object.hasOwn(tabs, initial) ? initial as Tab : 'overview', false)
void render(base)
