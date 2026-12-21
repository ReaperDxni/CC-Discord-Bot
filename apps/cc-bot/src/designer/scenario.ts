import {
  parseSnapshot, planChanges, rehearse, serializeSnapshot, SetupError, snapshotByteLimit,
  type Config, type OfflinePlan, type Snapshot,
} from '@reaperdxni/discord-core'
import {
  bindingLimit, parseBindings, parseObservation, prepareObservation, serializeBindings,
  type Bindings, type Observation,
} from '@reaperdxni/discord-core/observation'
import { renderBindingReview, staleLinks } from './binding-review.ts'
import { download, get, node } from './dom.ts'

const panel = get('binding-panel')
const bindingStatus = get('binding-status')
const exportLinks = get('export-bindings') as HTMLButtonElement
const matches = get('show-matches')
const differences = get('show-differences') as HTMLButtonElement
type Review = { source: Observation, selected: Bindings, dirty: boolean }
let review: Review | undefined
const restore = get('restore-snapshot') as HTMLButtonElement
const test = get('rehearse') as HTMLButtonElement
const status = get('plan-status')
const count = get('plan-count')
const operations = get('operations')
let bundled: Snapshot
let baseline: Snapshot | undefined
let draft: Config
let revision = 0
let fileRequest = 0

function renderPlan(plan: OfflinePlan) {
  const total = plan.changes.length
  const forReview = plan.changes.filter(c => c.risk === 'review').length
  const blocked = plan.changes.filter(c => c.risk === 'blocked').length
  count.textContent = total ? total + (total === 1 ? ' change · ' : ' changes · ') + forReview + ' for review · ' + blocked + ' blocked' : 'No managed changes'
  if (plan.blocked) status.textContent = review
    ? 'Review conflicts in Differences. Link matching IDs or resolve name collisions before testing.'
    : 'Resolve conflicts before testing changes.'
  differences.disabled = false
  test.disabled = plan.blocked || !total
  for (const change of plan.changes) {
    const row = node('details')
    const summary = node('summary')
    summary.append(node('span', change.risk, change.risk), node('strong', change.action),
      ' · ' + change.kind + ' · ' + change.name)
    row.append(summary, node('p', change.reason), node('code', change.resourceId))
    if (change.dependsOn.length) row.append(node('p', 'Requires ' + change.dependsOn.join(', ')))
    for (const [label, value] of [['Before', change.before], ['After', change.after]]) {
      row.append(node('pre', label + '\n' + JSON.stringify(value, null, 2)))
    }
    operations.append(row)
  }
  if (plan.unmanaged.length) {
    const row = node('details')
    row.append(node('summary', 'Unmanaged · ' + plan.unmanaged.length + ' preserved'))
    for (const item of plan.unmanaged) row.append(node('p', item.kind + ' · ' + item.name + ' [' + item.id + ']'))
    operations.append(row)
  }
}

function clear() {
  fileRequest++
  test.disabled = true
  status.textContent = ''
  status.removeAttribute('data-passed')
  bindingStatus.textContent = ''
  exportLinks.disabled = true
  differences.disabled = true
  count.textContent = ''
  operations.replaceChildren()
  return ++revision
}

function message(error: unknown) {
  return error instanceof SetupError ? error.message : 'Unable to process the file. Check its format and encoding.'
}

function showMatches(open: boolean) {
  panel.hidden = !open
  operations.hidden = open
  matches.setAttribute('aria-pressed', String(open))
  differences.setAttribute('aria-pressed', String(!open))
}
matches.onclick = () => showMatches(true)
differences.onclick = () => showMatches(false)

function setLinks(selected: Bindings, dirty: boolean) {
  if (!review) return
  review = { source: review.source, selected, dirty }
  void refresh()
}

function prepareReview({ source, selected, dirty }: Review) {
  const stale = staleLinks(draft, source, selected)
  if (stale.length) {
    showMatches(true)
    const remove = node('button', 'Unlink affected resources')
    remove.onclick = () => {
      setLinks({ ...selected, links: selected.links.filter(link => !stale.includes(link)) }, true)
      matches.focus()
    }
    panel.replaceChildren(node('p', 'Missing or changed type in the draft · ' +
      stale.map(link => link.resourceId + ' → ' + link.discordId).join(', ')), remove)
    throw new SetupError('Restore the original IDs and types or unlink the affected resources before continuing.')
  }
  const state = prepareObservation(draft, source, selected)
  renderBindingReview(panel, draft, source, selected, next => setLinks(next, true))
  exportLinks.disabled = !selected.links.length && !dirty
  return state
}

async function refresh() {
  const current = clear()
  try {
    if (review) {
      baseline = undefined
      baseline = prepareReview(review)
    }
    if (!baseline) return
    const plan = await planChanges(draft, baseline)
    if (current === revision) renderPlan(plan)
  } catch (error) {
    if (current === revision) status.textContent = message(error)
  }
}

function replaceSource(name: string, input?: Snapshot | Observation) {
  const source = input && 'state' in input ? input : undefined
  baseline = input && 'guild' in input ? input : undefined
  review = source && { source, dirty: false,
    selected: { version: 1, kind: 'discord-bindings', guildId: source.guildId, links: [] } }
  restore.disabled = baseline === bundled
  get('source-name').textContent = source ? 'Discord observation · Guild ' + source.guildId + ' · ' + source.name : name
  get('observation-tools').hidden = !review
  panel.replaceChildren()
  showMatches(!!review)
  return refresh()
}

function canReplace() {
  return !review?.dirty || confirm('Discard your changes to the bindings? Export them first to keep a copy.')
}

function fileControl(kind: 'snapshot' | 'observation' | 'bindings') {
  const picker = get(kind + '-file') as HTMLInputElement
  get('load-' + kind).onclick = () => picker.click()
  picker.onchange = async () => {
    const file = picker.files?.[0]
    if (!file) return
    picker.value = ''
    const current = ++fileRequest
    try {
      if (kind === 'bindings') {
        if (file.size > bindingLimit) throw new SetupError('Bindings exceed 150 KB.')
      } else if (file.size > snapshotByteLimit) {
        throw new SetupError(kind === 'snapshot' ? 'Snapshot exceeds 32 MB.' : 'Observation exceeds 32 MB.')
      }
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if (current !== fileRequest) return
      if (kind === 'bindings') {
        if (!review) return
        const selected = parseBindings(text)
        // Reject the whole file before replacing any reviewed links.
        prepareObservation(draft, review.source, selected)
        if (!canReplace()) return
        showMatches(true)
        setLinks(selected, false)
        bindingStatus.textContent = 'Imported ' + selected.links.length + ' links. Check the IDs before testing.'
      } else if (kind === 'observation') {
        const source = parseObservation(text)
        if (canReplace()) await replaceSource(file.name, source)
      } else {
        const snapshot = parseSnapshot(text)
        if (canReplace()) await replaceSource(file.name, snapshot)
      }
    } catch (error) {
      if (current !== fileRequest) return
      if (review) {
        bindingStatus.textContent = 'Import rejected. ' + message(error) + ' Current links unchanged.'
      } else {
        void replaceSource('Import failed')
        status.textContent = message(error)
      }
    }
  }
}
fileControl('snapshot')
fileControl('observation')
fileControl('bindings')

exportLinks.onclick = () => {
  if (!review || exportLinks.disabled) return
  download('server.bindings.json', serializeBindings(review.selected))
  review.dirty = false
  if (!review.selected.links.length) get('load-bindings').focus()
  exportLinks.disabled = !review.selected.links.length
  bindingStatus.textContent = 'Keep server.bindings.json private. Save it in observations/ for npm run compare. ' +
    'CLI checks use the saved server.json. Export and review any draft changes separately.'
}
restore.onclick = () => {
  if (!canReplace()) return
  void replaceSource('Bundled server', bundled)
  get('load-snapshot').focus()
}
test.onclick = async () => {
  if (!baseline || test.disabled) return
  const current = revision
  test.disabled = true
  try {
    const { remaining } = await rehearse(draft, baseline)
    if (current === revision) {
      status.dataset.passed = ''
      status.textContent = 'Test passed · ' + remaining + ' changes remaining on a second pass.'
    }
  } catch (error) {
    if (current === revision) status.textContent = message(error)
  } finally {
    if (current === revision) test.disabled = false
  }
}

export function updateScenario(config: Config, state: Snapshot) {
  draft = config
  get('save-snapshot').onclick = () => {
    try {
      download('server.snapshot.json', serializeSnapshot(state))
    } catch (error) {
      status.textContent = message(error)
    }
  }
  if (!bundled) {
    bundled = state
    return replaceSource('Bundled server', bundled)
  }
  return refresh()
}
