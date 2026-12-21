import { giveawayAvailability, bugAvailability, knowledgeAvailability, operatorAdvice, suggestionAvailability } from '../diagnostics.ts'
import { readinessPanel } from './readiness.ts'
import { activeBotModuleIds, type Extensions, type BotDiagnostic, type BotModuleId, type BotModuleStatus } from '@reaperdxni/discord-core/bot'
import { get, node } from './dom.ts'
import type { onboardingIssues } from './welcome.ts'

export type OverviewData = {
  extensions?: Extensions
  roleReadiness?: string
  updateStatus?: string
  moduleStatuses: readonly BotModuleStatus[] | null
  diagnostics: readonly BotDiagnostic[]
  changes: readonly string[]
  onboarding?: readonly ('welcome' | 'verification')[]
  issues?: ReturnType<typeof onboardingIssues>
  blocker?: string
}

type OverviewDestination = Exclude<BotModuleId, 'playtesting'> | 'access' | 'diff' | 'scenario'

const labels: Record<OverviewDestination, string> = {
  welcome: 'Welcome', verification: 'Verification', tickets: 'Tickets', moderation: 'Moderation',
  events: 'Events', polls: 'Polls',
  access: 'Access matrix', diff: 'Draft changes', scenario: 'Server plan',
}
const readiness = { ready: 'Ready', disabled: 'Disabled', warning: 'Warning', blocked: 'Blocked' }

function count(value: number, label: string) {
  return value + ' ' + label + (value === 1 ? '' : 's')
}

export function overviewSummary(data: OverviewData) {
  const modules = activeBotModuleIds.map(id => {
    const status = data.moduleStatuses?.find(item => item.id === id)
    return {
      id, state: status?.readiness ?? 'unknown',
      readiness: status ? readiness[status.readiness] : 'Unchecked',
      setting: status ? (status.enabled ? 'Enabled' : 'Off') : 'Switch unknown',
    }
  })
  // One project finding can also occur in several module reports.
  const findings = new Map<string, BotDiagnostic>()
  const nested = data.moduleStatuses?.flatMap(item => item.diagnostics) ?? []
  for (const item of [...data.diagnostics, ...nested]) {
    const key = JSON.stringify([item.severity, item.code, item.target, item.message, item.recommendation])
    const previous = findings.get(key)
    const moduleIds = new Set([...(previous?.moduleIds ?? []), ...item.moduleIds])
    findings.set(key, { ...item, moduleIds: [...moduleIds] })
  }
  const diagnostics = [...findings.values()].sort((a, b) =>
    Number(a.severity === 'warning') - Number(b.severity === 'warning') ||
    Number(!a.moduleIds.length) - Number(!b.moduleIds.length))
  const errors = diagnostics.filter(item => item.severity === 'error').length
  // Show repeated instructions once, while counting each affected target.
  const groups = new Map<string, { item: BotDiagnostic, targets: string[] }>()
  for (const item of diagnostics) {
    const key = JSON.stringify([item.severity, item.code, item.message, item.recommendation, item.moduleIds])
    const group = groups.get(key)
    if (group) group.targets.push(item.target)
    else groups.set(key, { item, targets: [item.target] })
  }
  const checked = modules.every(item => item.state !== 'unknown')
  const pending = data.changes.length + (data.onboarding?.length ?? 0)
  return {
    modules, diagnostics, groups: [...groups.values()], checked,
    ready: checked ? modules.filter(item => item.state === 'ready').length + ' / ' + modules.length : 'Unavailable',
    findings: count(errors, 'error') + ' · ' + count(diagnostics.length - errors, 'warning'),
    changes: pending ? count(pending, 'pending change') : 'No pending changes',
  }
}

export function projectCheck(item: BotDiagnostic) {
  if (item.moduleIds.length) return
  if (item.code.startsWith('MESSAGE_')) {
    return {
      target: 'Draft ID', command: 'npm run messages',
      guidance: 'Find each draft ID in the output. Open the generated .local/messages.html and select the draft by its label in config/messages.json to review Delivery check.',
    }
  }
  if (item.code.startsWith('BOT_THREAD_')) {
    return {
      target: 'Thread ID', command: 'npm run permissions -- bot',
      guidance: 'Find each thread ID in the output. Check SendMessagesInThreads and whether a reply would reopen the thread.',
    }
  }
}

export function renderOverview(root: HTMLElement, data: OverviewData, navigate: (id: OverviewDestination) => void) {
  const report = overviewSummary(data)
  const dashboard = node('div', '', 'bot-overview')
  const summary = node('div', '', 'overview-summary')
  const modules = node('section')
  const draft = node('section')
  const checks = node('section')
  const details = node('div', '', 'overview-details')

  function action(id: OverviewDestination) {
    const button = node('button', labels[id])
    button.type = 'button'
    button.onclick = () => navigate(id)
    return button
  }

  function metric(label: string, value: string, title: string, target: HTMLElement, path: string) {
    const heading = node('h2', title)
    heading.tabIndex = -1
    target.append(heading)
    const button = node('button')
    button.type = 'button'
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    icon.setAttribute('viewBox', '0 0 24 24')
    icon.setAttribute('aria-hidden', 'true')
    const shape = document.createElementNS(icon.namespaceURI, 'path')
    shape.setAttribute('d', path)
    icon.append(shape)
    button.append(icon, node('span', label), node('strong', value))
    button.onclick = () => {
      heading.focus({ preventScroll: true })
      target.scrollIntoView({ block: 'start' })
    }
    summary.append(button)
  }

  metric('Offline readiness', report.checked ? report.ready + ' ready' : report.ready,
    'Bot modules · Offline simulation', modules, 'M2 12h5l3-9 4 18 3-9h5')
  metric('Offline checks', report.diagnostics.length ? report.findings : report.checked ? 'No findings' : 'No report',
    'Diagnostics', checks, 'M12 3 4 6v6q0 5 8 9 8-4 8-9V6ZM12 8v5m0 3v.1')
  metric('Configuration', report.changes, 'Server design', draft, 'M3 5h18v6H3zM3 15h18v5H3zM7 8h.1M7 17.5h.1')

  modules.append(node('p', report.checked
    ? 'Checked at build time. Rebuild the preview after saving changes.'
    : 'No complete bot report is bundled. Open a module to explore its offline preview.'))
  for (const item of report.modules) {
    const button = action(item.id)
    button.className = 'overview-module'
    const arrow = node('span', '›')
    arrow.setAttribute('aria-hidden', 'true')
    const icon = get(item.id).querySelector('svg')!.cloneNode(true)
    button.replaceChildren(icon, node('strong', labels[item.id]), node('span', item.setting),
      node('span', item.readiness, 'overview-state ' + item.state), arrow)
    modules.append(button)
  }

  if (data.extensions?.knowledgeBase) {
    const tickets = data.moduleStatuses?.find(item => item.id === 'tickets')
    modules.append(node('p', 'Knowledge base · ' + knowledgeAvailability(tickets?.enabled)))
  }
  if (data.extensions?.bugs) modules.append(node('p', 'Bug reports · ' + bugAvailability(data.extensions.knowledgeBase)))
  if (data.extensions?.giveaways) modules.append(node('p', 'Giveaways · ' + giveawayAvailability(data.diagnostics)))
  if (data.extensions?.suggestions) modules.append(node('p', 'Suggestions · ' + suggestionAvailability(data.diagnostics)))
  if (data.extensions?.selfRoles) modules.append(node('p', 'Notification roles · ' + data.roleReadiness))
  if (data.extensions?.updates) modules.append(node('p', 'Updates · ' + data.updateStatus))

  draft.append(node('p', data.changes.length
    ? 'Export JSON to keep these layout changes.'
    : 'The draft matches the bundled server layout.'))
  for (const line of data.changes.slice(0, 3)) {
    draft.append(node('div', line, 'overview-change'))
  }
  if (data.changes.length > 3) draft.append(node('p', '+' + (data.changes.length - 3) + ' more in Draft changes'))
  if (data.blocker) draft.append(node('p', data.blocker, 'overview-blocker'))
  const actions = node('div', '', 'overview-actions')
  actions.append(action('diff'), action('access'), action('scenario'))
  draft.append(actions)
  const blocked = data.issues?.welcome || data.issues?.verification
  if (data.onboarding?.length || blocked) {
    draft.append(node('h3', blocked ? 'Onboarding needs attention' : 'Onboarding changes'))
    const links = node('div', '', 'overview-links')
    for (const id of ['welcome', 'verification'] as const) {
      const issue = data.issues?.[id]
      if (!issue && !data.onboarding?.includes(id)) continue
      const button = action(id)
      if (issue) {
        draft.append(node('p', issue.message, 'overview-blocker'))
        button.onclick = () => {
          navigate(id)
          issue.field.focus()
        }
      }
      links.append(button)
    }
    if (!blocked) draft.append(node('p', 'Open an edited view to export community.json separately.'))
    draft.append(links)
  }

  if (!report.diagnostics.length) {
    checks.append(node('p', report.checked
      ? 'No errors or warnings in the bundled report. Discord is disconnected.'
      : 'Readiness is unavailable. Check Bot Management settings and rebuild the preview.'))
  }
  for (const { item, targets } of report.groups) {
    const finding = node('div', '', 'overview-finding')
    const severity = item.severity === 'error' ? 'Error' : 'Warning'
    const check = projectCheck(item)
    const label = check ? check.target + (targets.length > 1 ? 's' : '') + ' · ' : ''
    finding.append(node('strong', severity + ' · ' + label + targets.join(', '), item.severity),
      node('div', item.message), node('p', operatorAdvice(item)))
    if (item.moduleIds.length) {
      const links = node('div', '', 'overview-links')
      for (const id of item.moduleIds) if (id !== 'playtesting') links.append(action(id))
      finding.append(links)
    } else if (check) {
      const instructions = node('div', '', 'overview-check')
      instructions.append('Run from the project root', node('code', check.command), check.guidance)
      finding.append(instructions)
    }
    checks.append(finding)
  }

  details.append(draft, checks)
  const snapshot = root.querySelector('.discord-readiness') ?? readinessPanel()
  dashboard.append(summary, snapshot, modules, details)
  root.replaceChildren(dashboard)
}
