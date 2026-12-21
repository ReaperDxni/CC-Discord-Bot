import { parseReadinessReport, type ReadinessReport } from '@reaperdxni/discord-core/readiness'
import { node } from './dom.ts'

type Check = ReadinessReport['bindingBlockers'][number]
const outcomes: Record<Check['code'], string> = {
  passed: 'Passed', wrongGuild: 'Wrong server', missingBinding: 'Missing binding',
  duplicateBinding: 'Duplicate binding', managedRole: 'Managed role', incompatibleBinding: 'Incompatible binding',
  staleBinding: 'Stale binding', missingPermission: 'Missing permission', hierarchy: 'Role too high',
  unverified: 'Unverified', threadUnverified: 'Unverified thread',
}

export async function importSnapshot(file: Pick<File, 'size' | 'text'>) {
  if (file.size > 6_000_000) return { error: 'Choose a readiness report of 6 MB or less.' }
  try {
    const report = parseReadinessReport(await file.text())
    const verification = report.modules.find(item => item.id === 'verification')
    // Core validates each channel it receives. CC also requires a rules channel for ready verification.
    if (verification?.status === 'ready' && !verification.checks.some(row => row.requirement === 'ViewChannel')) {
      return { error: 'Import failed. Choose a report that includes verification checks for the rules channel.' }
    }
    // Validate the entire capture before projecting active rows for display and totals.
    return { report: { ...report, modules: report.modules.filter(item => item.id !== 'playtesting') } }
  } catch {
    return { error: 'Import failed. Choose a valid Discord readiness JSON report (version 1).' }
  }
}

function checksList(checks: Check[]) {
  const list = node('ul')
  const guidance = new Set<string>()
  for (const check of checks) {
    const row = node('li')
    const color = check.code === 'passed' ? 'success' : check.code === 'unverified' ||
      check.code === 'threadUnverified' ? 'warning' : 'error'
    row.append(node('strong', outcomes[check.code], color), node('span', check.requirement.replace(/([a-z])([A-Z])/g, '$1 $2')), node('code', 'Target · ' + check.target))
    if (check.remediation && !guidance.has(check.remediation)) {
      row.append(node('p', check.remediation))
      guidance.add(check.remediation)
    }
    list.append(row)
  }
  return list
}

function renderSnapshot(report: ReadinessReport) {
  const body = node('div')
  const metadata = node('dl')
  for (const [label, value, id] of [
    ['Server', report.name, report.guildId],
    ['Bot', report.bot.username, report.bot.id],
    ['Captured', report.capturedAt.replace('T', ' ').replace('Z', ' UTC')],
  ]) {
    const field = node('div')
    const description = node('dd')
    description.append(node('bdi', value))
    if (id) description.append(node('code', id))
    field.append(node('dt', label), description)
    metadata.append(field)
  }
  body.append(metadata)
  if (report.bindingBlockers.length) {
    body.append(node('h3', 'Binding blockers'), checksList(report.bindingBlockers))
  }
  body.append(node('h3', 'Module checks at capture'))
  function title(value: string) {
    return value[0].toUpperCase() + value.slice(1)
  }
  function appendResult(result: ReadinessReport['modules'][number] | ReadinessReport['drafts'][number]) {
    const { id, status, checks } = result
    const details = node('details')
    const heading = node('summary')
    const color = status === 'unverified' ? 'warning' : status
    const label = 'enabled' in result ? title(id) : id
    heading.append(node('span', label), ' ', node('span', title(status), 'overview-state ' + color))
    details.append(heading)
    if (checks.length) details.append(checksList(checks))
    else details.append(node('p', 'This module was disabled when the report was captured.'))
    details.open = status === 'blocked'
    body.append(details)
  }
  report.modules.forEach(appendResult)
  if (report.drafts.length) {
    body.append(node('h3', 'Message destinations'), node('p', 'Checks for individual drafts are separate from module status.'))
    report.drafts.forEach(appendResult)
  }
  return body
}

export function readinessPanel() {
  const panel = node('section', '', 'discord-readiness')
  const title = node('h2', 'Discord readiness')
  title.id = 'readiness-title'
  panel.setAttribute('aria-labelledby', title.id)
  const header = node('div', '', 'snapshot-header')
  const intro = node('div')
  intro.append(title, node('p', 'This snapshot shows the last imported check. Local drafts and simulated permissions do not change it.'))
  const buttons = node('div', '', 'overview-actions')
  const picker = node('input')
  picker.type = 'file'
  picker.accept = '.json,application/json'
  picker.hidden = true
  const load = node('button', 'Import report', 'primary')
  const clear = node('button', 'Clear report')
  load.type = clear.type = 'button'
  clear.hidden = true
  const status = node('p', 'Local JSON only · 6 MB max · Removed on reload')
  status.setAttribute('role', 'status')
  status.setAttribute('aria-atomic', 'true')
  const contents = node('div')
  buttons.append(load, clear, picker)
  header.append(intro, buttons)
  panel.append(header, status, contents)

  let revision = 0
  load.onclick = () => picker.click()
  picker.onchange = async () => {
    const file = picker.files?.[0]
    picker.value = ''
    if (!file) return
    const request = ++revision
    status.className = ''
    status.textContent = 'Reading report…'
    const result = await importSnapshot(file)
    if (request !== revision) return
    if (!result.report) {
      status.className = 'error'
      status.textContent = result.error + (clear.hidden ? '' : ' The previous snapshot is still displayed.')
      return
    }
    const report = result.report
    contents.replaceChildren(renderSnapshot(report))
    clear.hidden = false
    const blocked = report.modules.filter(item => item.status === 'blocked').length
    const drafts = report.drafts.filter(item => item.status === 'blocked').length
    const bindings = report.bindingBlockers.length
    status.textContent = 'Snapshot loaded · ' + blocked + ' of ' + report.modules.length + ' modules blocked · ' +
      (report.drafts.length ? drafts + ' of ' + report.drafts.length +
        (report.drafts.length === 1 ? ' draft' : ' drafts') + ' blocked · ' : '') +
      bindings + (bindings === 1 ? ' binding blocker' : ' binding blockers') + ' · Removed on reload'
  }
  clear.onclick = () => {
    revision++
    contents.replaceChildren()
    load.focus()
    clear.hidden = true
    status.className = ''
    status.textContent = 'Snapshot cleared. Import a local JSON report up to 6 MB.'
  }
  return panel
}
