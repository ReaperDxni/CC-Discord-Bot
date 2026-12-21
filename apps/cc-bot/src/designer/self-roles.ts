import type { SelfRoles, SelfRoleView } from '@reaperdxni/discord-community'
import { SetupError } from '@reaperdxni/discord-core'
import { node } from './dom.ts'
import { type Button, panel } from './practice-controls.ts'

export type SelfRoleControls = {
  selfRoles: SelfRoles | undefined
  actor: string
  enabled: boolean
  muted: boolean
  roles: readonly { id: string, name: string }[]
  button: Button
}

type Panel = SelfRoleView['panels'][number]
type Choice = Panel['roles'][number]

function capacity(group: Panel, selected: string[]) {
  const count = group.roles.filter(role => selected.includes(role.roleId)).length
  const remaining = group.maxSelections - count
  return count + ' of ' + group.maxSelections + ' selected · ' +
    (remaining < 0 ? -remaining + ' over limit' : remaining + ' remaining')
}

// A preview lives only in the current render. A profile change, restore or redraw
// removes it and the confirmed action always uses the revision that was shown.
function changeButton(view: HTMLElement, controls: SelfRoleControls, group: Panel, choice: Choice, name: string) {
  const { actor, selfRoles, button } = controls
  const { roleId, action } = choice
  const add = action === 'add'
  const focus = 'self-role-' + roleId
  const start = button(add ? 'Add' : 'Remove', () => {
    if (!selfRoles || view.hidden || !view.contains(start)) return
    const proposal = selfRoles.preview(actor, roleId, action)
    if (!proposal.allowed) throw new SetupError(proposal.reason)
    const review = node('div', '', 'self-role-review')
    const title = node('h4', (add ? 'Add ' : 'Remove ') + name + '?')
    title.tabIndex = -1
    const after = node('p', 'After confirmation · ' + capacity(group, proposal.selectedRoleIds))
    after.id = 'self-role-after'
    title.setAttribute('aria-describedby', after.id)
    const actions = node('div', '', 'actions')
    const confirm = button(add ? 'Confirm addition' : 'Confirm removal', () => {
      if (view.hidden || !view.contains(review)) return
      selfRoles[action](actor, roleId, proposal.revision)
      return { focus, announcement: name + (add ? ' added.' : ' removed.') }
    }, 'primary')
    actions.append(confirm, button('Cancel', () => ({ focus, announcement: 'Change cancelled. Your selections are unchanged.' })))
    review.append(title, after, actions)
    for (const other of view.querySelectorAll('button')) other.disabled = true
    start.replaceWith(review)
    title.focus()
  }, '', false)
  start.dataset.result = focus
  start.setAttribute('aria-label', start.textContent + ' ' + name)
  return start
}

function option(view: HTMLElement, controls: SelfRoleControls, group: Panel, choice: Choice) {
  const { roleId, selected, description, exclusiveGroup, allowed, preExisting } = choice
  const row = node('li')
  const info = node('div', '', 'self-role-info')
  const heading = node('div', '', 'self-role-title')
  // Only public descriptions identify unsafe or unknown options. Never resolve
  // unrelated member roles, channel names or private resources for a denial.
  const name = allowed || (selected && !preExisting) ? controls.roles.find(role => role.id === roleId)?.name : undefined
  heading.append(node('h3', name ?? description))
  if (selected) heading.append(node('span', preExisting ? 'Selected elsewhere' : 'Selected', 'activity-state active'))
  info.append(heading)
  const details = node('div')
  if (name && description !== name) details.append(node('p', description))
  if (exclusiveGroup) details.append(node('small', 'One per group · ' + exclusiveGroup, 'self-role-group'))
  if (details.childElementCount) info.append(details)
  row.append(info)
  if (controls.enabled && !controls.muted) {
    if (allowed && name) {
      const start = changeButton(view, controls, group, choice, name)
      if (details.childElementCount) {
        details.id = 'self-role-details-' + roleId
        start.setAttribute('aria-describedby', details.id)
      }
      row.append(start)
    } else {
      const reason = allowed ? 'Ask staff to check this role against the server layout.' : choice.reason
      info.append(node('p', 'Unavailable · ' + reason, 'self-role-warning'))
    }
  }
  return row
}

export function drawSelfRoles(view: HTMLElement, controls: SelfRoleControls) {
  const { selfRoles, actor, enabled, muted } = controls
  view.replaceChildren()
  view.classList.add('self-role-view')
  if (!enabled || muted) view.append(node('p', enabled
    ? 'Notification roles are read-only during a timeout.'
    : 'Notification roles disabled. Existing selections are read-only.', 'self-role-warning'))
  if (!selfRoles) {
    const unavailable = panel('Notification roles unavailable')
    unavailable.append(node('p', 'Ask staff to check the role configuration and permission profiles.'))
    view.append(unavailable)
    return
  }
  // An access edit can invalidate a saved grant for just this profile. Keep the
  // session intact so the other exercises and a corrected draft can still use it.
  let current: SelfRoleView
  try {
    current = selfRoles.current(actor)
  } catch (problem) {
    const blocked = panel('Notification changes blocked')
    blocked.setAttribute('role', 'alert')
    const reason = problem instanceof SetupError ? problem.message : 'Unable to check notification permissions.'
    blocked.append(node('p', reason, 'self-role-warning'),
      node('p', 'Your selections are unchanged. Ask staff to review the draft access rules or restore the previous layout.'))
    view.append(blocked)
    return
  }
  const { panels, selectedRoleIds } = current
  if (!panels.length) {
    const empty = panel('No notification roles configured')
    empty.append(node('p', 'Ask staff to set up a panel before choosing notifications.'))
    view.append(empty)
    return
  }
  const layout = node('div', '', 'self-role-panels')
  for (const group of panels) {
    const card = panel(group.title)
    const list = node('ul')
    for (const role of group.roles) list.append(option(view, controls, group, role))
    card.append(node('p', capacity(group, selectedRoleIds), 'self-role-capacity'), list)
    layout.append(card)
  }
  view.append(layout)
}
