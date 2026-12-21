import { SetupError } from '@reaperdxni/discord-core'
import { defaultProtectionConfig, parseProtectionConfig, type ProtectionConfig } from '@reaperdxni/discord-moderation'
import type { createPractice } from '../practice.ts'
import {
  createProtectionExercise, protectionScenarios, type ProtectionPreview, type ProtectionScenario,
} from '../protection.ts'
import { node } from './dom.ts'
import { field, type ActionResult, type Button } from './practice-controls.ts'

type Session = ReturnType<typeof createPractice>
type Draft = { scenario: ProtectionScenario, rules: ProtectionConfig, hosts: string, expanded: boolean }
const drafts = new WeakMap<Session, Map<string, Draft>>()
const names = {
  flood: 'Message flood', repeat: 'Repeated content', mentions: 'Excessive mentions',
  links: 'Suspicious links', joins: 'Distinct joins',
}
type Rule = keyof typeof names

function defaults(): Draft {
  const rules = parseProtectionConfig(defaultProtectionConfig)
  return { scenario: 'flood', rules, hosts: rules.links.blockedHostnames.join(', '), expanded: false }
}

function checkbox(label: string, checked: boolean, update: (value: boolean) => void) {
  const control = node('input')
  control.type = 'checkbox'
  control.checked = checked
  control.oninput = () => update(control.checked)
  const item = node('label')
  item.append(control, label)
  return item
}

function ruleEditor(session: Session, draft: Draft) {
  const editor = node('details')
  editor.open = draft.expanded
  editor.ontoggle = () => { draft.expanded = editor.open }
  editor.append(node('summary', 'Edit rules and exemptions'), node('p',
    'Triggers at the threshold. Events expire at the end of the rolling window. Only joins count across members.'))
  const rules = node('div', '', 'protection-rules')
  for (const id of Object.keys(names) as Rule[]) {
    const rule = draft.rules[id]
    const row = node('div', '', 'protection-rule')
    row.append(checkbox(names[id], rule.enabled, value => { rule.enabled = value }))
    function number(key: 'threshold' | 'windowSeconds', name: string, max: number) {
      const control = node('input')
      control.type = 'number'
      control.required = true
      control.min = '1'
      control.max = String(max)
      control.value = Number.isFinite(rule[key]) ? String(rule[key]) : ''
      control.setAttribute('aria-label', names[id] + ' ' + name)
      control.oninput = () => {
        control.setCustomValidity('')
        rule[key] = control.valueAsNumber
      }
      row.append(field(name, control))
    }
    number('threshold', 'Threshold', 1000)
    number('windowSeconds', 'Window (s)', 86400)
    rules.append(row)
  }
  const hosts = node('input')
  hosts.value = draft.hosts
  hosts.autocomplete = 'off'
  hosts.oninput = () => {
    draft.hosts = hosts.value
    hosts.setCustomValidity('')
  }
  const members = node('fieldset')
  members.append(node('legend', 'Exempt members'))
  const ids = draft.rules.exemptMemberIds
  for (const { id } of session.profiles) {
    members.append(checkbox(id, ids.includes(id), checked => {
      if (checked) ids.push(id)
      else ids.splice(ids.indexOf(id), 1)
    }))
  }
  editor.append(rules, field('Blocked hostnames (comma separated, includes subdomains)', hosts), members)
  function validate() {
    draft.rules.links.blockedHostnames = hosts.value.trim() ? hosts.value.split(',').map(s => s.trim()) : []
    const invalid = editor.querySelector<HTMLInputElement>('input[type=number]:invalid')
    if (invalid) invalid.setCustomValidity('Enter a whole number from 1 to ' + invalid.max + '.')
    else {
      try { parseProtectionConfig(draft.rules) }
      catch { hosts.setCustomValidity('Enter up to 100 unique hostnames without protocols, paths or wildcards.') }
    }
    const error = invalid ?? (!hosts.validity.valid ? hosts : undefined)
    if (!error) return true
    editor.open = true
    error.focus()
    error.reportValidity()
    return false
  }
  return { editor, validate }
}

function timeline(preview: ProtectionPreview, button: Button, review: (index: number, target?: string) => ActionResult) {
  const list = node('ol')
  const { activity, baseline, edited, reviewTargets } = preview
  for (const outcome of edited.outcomes) {
    const { eventIndex, at, status } = outcome
    const { type, memberId } = activity[eventIndex]
    const row = node('li', '', status)
    const line = node('div', '', 'protection-line')
    line.append(node('span', '+' + at + 's'), node('strong', status),
      node('span', type === 'join' ? memberId + ' joined' : 'Message from ' + memberId),
      node('span', 'Default · ' + baseline.outcomes[eventIndex].status))
    row.append(line)
    for (const original of baseline.findings) {
      if (original.eventIndex === eventIndex && !edited.findings.some(f =>
        f.eventIndex === eventIndex && f.explanation === original.explanation))
        row.append(node('small', 'Default rule · ' + original.explanation))
    }
    edited.findings.forEach((finding, i) => {
      if (finding.eventIndex !== eventIndex) return
      const targets = reviewTargets[i]
      const join = finding.ruleId === 'joins'
      const card = node('div', '', 'protection-finding')
      card.append(node('strong', names[finding.ruleId]), node('div', finding.explanation))
      row.append(card)
      if (!targets.length) {
        card.append(node('p', 'No eligible participants in this window.'))
        return
      }
      const participant = node('select')
      const create = button('Create review case', () => review(i, join ? participant.value : targets[0]))
      const eventTime = at + (at === 1 ? ' second' : ' seconds')
      create.setAttribute('aria-label', 'Create review case for ' + names[finding.ruleId] + ' at ' + eventTime)
      if (join) {
        participant.setAttribute('aria-label', 'Participant to review at ' + eventTime)
        participant.add(new Option('Choose a participant', ''))
        for (const target of targets) participant.add(new Option(target, target))
        create.disabled = true
        participant.onchange = () => { create.disabled = !participant.value }
        card.append(node('p', 'Server-wide signal. Joining alone does not establish fault.'),
          field('Participant to review', participant))
      }
      card.append(create)
    })
    list.append(row)
  }
  return list
}

export function drawProtection(session: Session, actor: string, button: Button, selectCase: (id: number) => string) {
  const modules = BOT_RUNTIME?.config.modules
  const root = node('section', '', 'practice-card protection')
  const header = node('div', '', 'actions')
  header.append(node('h2', 'Spam and raid protection'), node('span', 'Offline preview', 'offline'))
  root.append(header)
  if (modules?.moderation === false || !session.profiles.some(p => p.id === actor && p.staff)
      || session.cases.muted(actor) || !session.cases.targets(actor).length) {
    root.append(node('p', modules?.moderation === false ? 'Moderation is disabled.' :
      'Choose an active staff profile with eligible members to preview protection.'))
    return root
  }

  const actors = drafts.get(session) ?? new Map<string, Draft>()
  drafts.set(session, actors)
  const draft = actors.get(actor) ?? defaults()
  actors.set(actor, draft)
  const exercise = createProtectionExercise(session, modules)
  const toolbar = node('div', '', 'actions protection-toolbar')
  const scenario = node('select')
  for (const { id, name } of protectionScenarios) scenario.add(new Option(name, id))
  scenario.value = draft.scenario
  const { editor, validate } = ruleEditor(session, draft)
  const status = node('p')
  status.setAttribute('role', 'status')
  const results = node('div', '', 'protection-results')
  let current: ProtectionPreview | undefined
  function clearPreview() {
    current = undefined
    results.replaceChildren()
  }
  function settingsChanged() {
    clearPreview()
    const message = 'Settings changed. Preview again to compare results.'
    if (status.textContent !== message) status.textContent = message
  }
  editor.addEventListener('input', settingsChanged)
  scenario.oninput = () => {
    draft.scenario = scenario.value as ProtectionScenario
    settingsChanged()
  }
  function preview() {
    clearPreview()
    if (!validate()) {
      status.textContent = 'Correct the highlighted rule and preview again.'
      return
    }
    const report = exercise.preview(actor, draft.scenario, draft.rules)
    current = report
    const { baseline, edited } = report
    status.textContent = 'Findings · Default ' + baseline.findings.length + ' → Your rules ' + edited.findings.length
    const heading = node('h3', 'Event timeline')
    heading.tabIndex = -1
    results.append(heading)
    if (draft.scenario === 'exempt') results.append(node('p', 'This scenario automatically exempts the sample sender.'))
    else if (draft.scenario === 'expired') results.append(node('p',
      'The first message leaves the default 30-second window just as the third arrives.'))
    else if (draft.scenario === 'joins' && !draft.rules.joins.enabled)
      results.append(node('p', 'Distinct joins is disabled. Enable it under Edit rules and exemptions to test a detection.'))
    else if (draft.scenario === 'joins' && report.activity.length < draft.rules.joins.threshold)
      results.append(node('p', 'This sample has only ' + report.activity.length +
        ' participants. Lower the distinct join threshold to test a detection.'))
    results.append(timeline(report, button, (index, target) => {
      if (current !== report) throw new SetupError('Run a new preview before creating a case.')
      const id = exercise.openReview(actor, report.edited.findings[index], target)
      current = undefined
      return { focus: selectCase(id), announcement: 'Report #' + id + ' opened.' }
    }))
    heading.focus({ preventScroll: true })
    heading.scrollIntoView({ block: 'nearest' })
  }
  const reset = button('Reset to defaults', () => {
    const fresh = defaults()
    fresh.scenario = draft.scenario
    fresh.expanded = editor.open
    actors.set(actor, fresh)
    const replacement = drawProtection(session, actor, button, selectCase)
    root.replaceWith(replacement)
    replacement.querySelector('[role=status]')!.textContent = 'Default rules restored. Run a new preview.'
    replacement.querySelector('select')!.focus()
  }, '', false)
  toolbar.append(field('Scenario', scenario), button('Run preview', preview, 'primary', false), reset)
  root.append(node('p', 'Test synthetic activity without penalties. Rule edits stay in memory. Only review cases enter the case queue.'),
    editor, toolbar, status, results)
  return root
}
