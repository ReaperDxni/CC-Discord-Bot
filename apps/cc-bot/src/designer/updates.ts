import {
  updateDestinations, updateInput, updateKinds, updateLabel,
  type ManagedUpdate, type UpdateContext, type UpdatePreview, type Updates,
} from '@reaperdxni/discord-community'
import { createSelfRolePolicy, SetupError } from '@reaperdxni/discord-core'
import { get, node } from './dom.ts'
import { type Button, cancelled, clockQuestion, field, input, message, panel, PracticeFieldError, remember } from './practice-controls.ts'

export type UpdateControls = {
  updates: Updates | undefined
  context: UpdateContext | undefined
  actor: string
  staff: boolean
  enabled: boolean
  muted: boolean
  minute: number
  latestEnd: number
  advance: (minutes: number) => void
  button: Button
}

type Controls = UpdateControls & { updates: Updates, context: UpdateContext }
type RecordId = number | 'new'
type Editor = { revision: number, input: ManagedUpdate['input'] }
type Workspace = { selected?: RecordId, mode?: 'edit' | 'recover', editors: Map<RecordId, Editor> }
const sessions = new WeakMap<Updates, Map<string, Workspace>>()
const detail = 'update-detail'

// Never serialize unsent text or carry it into a restored exercise.
function workspace(updates: Updates, actor: string) {
  let profiles = sessions.get(updates)
  if (!profiles) sessions.set(updates, profiles = new Map())
  let state = profiles.get(actor)
  if (!state) profiles.set(actor, state = { editors: new Map() })
  return state
}

export function openUpdate(updates: Updates, actor: string, id: RecordId) {
  const state = workspace(updates, actor)
  state.selected = id
  state.mode = undefined
  return detail
}

function isFinal(item: ManagedUpdate) {
  return item.status === 'Published' || item.status === 'Cancelled'
}

// Use the service's normalized field order and trimming. Invalid text still
// belongs to this editor until the author corrects or discards it.
function unchanged(editor: Editor, item: ManagedUpdate) {
  const parsed = updateInput.safeParse(editor.input)
  return parsed.success && JSON.stringify(parsed.data) === JSON.stringify(item.input)
}

function time(at: number) {
  return '+' + at + ' min'
}

function warning(text: string) {
  return node('p', text, 'update-warning')
}

function roleOptions({ layout, config, administration, verificationRoleId, ...rest }: UpdateContext) {
  if (!config || !administration || !verificationRoleId) return []
  try {
    const policy = createSelfRolePolicy({ layout, config, administration, verificationRoleId, ...rest })
    return layout.roles.filter(role => policy.inspect(role.id).allowed)
  } catch {
    // Invalid panels must not prevent a post without a role reference.
    return []
  }
}

function preview(context: UpdateContext, result: UpdatePreview) {
  const { payload, channelName, roleId, delivery } = result
  const area = node('section', '', 'update-preview')
  area.setAttribute('aria-label', 'Message preview')
  const role = context.layout.roles.find(role => role.id === roleId)
  const target = node('div', '', 'activity-meta')
  target.append(node('strong', '#' + channelName + ' · ' + delivery.channelId))
  if (roleId) target.append(node('span', 'Notify · ' + (role?.name ?? roleId)))
  target.append(node('span', 'Offline preview', 'push'))
  area.append(target)
  for (const embed of payload.embeds) {
    const card = node('div', '', 'update-embed')
    if (embed.author) card.append(node('small', embed.author.name))
    if (embed.title) card.append(node('h3', embed.title))
    if (embed.description) card.append(node('p', embed.description))
    for (const change of embed.fields ?? []) card.append(node('strong', change.name), node('p', change.value))
    if (embed.footer) card.append(node('small', embed.footer.text))
    area.append(card)
  }
  if (delivery.canPost) {
    area.append(node('small', 'Delivery checks passed · ' + result.characters + ' / 6,000 characters', 'update-ready'))
  } else {
    area.append(warning('Delivery blocked. ' + delivery.reason),
      node('small', 'Choose another channel or check the bot permissions and notification roles before review.'))
  }
  return area
}

function select(items: { id: string, name: string }[], initial: string, empty: string) {
  const box = node('select')
  box.add(new Option(empty, ''))
  for (const item of items) box.add(new Option(item.name, item.id))
  // Retain a stale ID explicitly. A renamed or removed option must never retarget an edit.
  if (initial && !items.some(item => item.id === initial)) {
    const missing = new Option('Unavailable · ' + initial, initial)
    missing.disabled = true
    box.add(missing)
  }
  box.value = initial
  return box
}

function composer(controls: Controls, state: Workspace, item?: ManagedUpdate) {
  const { actor, updates, context, button } = controls
  const id = item?.id ?? 'new'
  // A recovered copy stays under its source ID, separate from a new draft.
  const editing = item && !isFinal(item) ? item : undefined
  const editor: Editor = state.editors.get(id) ?? {
    revision: item?.revision ?? 0,
    input: item ? structuredClone(item.input) : { kind: updateKinds[0], title: '', body: '', channelId: '', sections: [] },
  }
  const data = editor.input
  const card = panel(editing ? 'Edit ' + editing.label : item ? 'New update from ' + item.label : 'New update')
  card.dataset.result = detail
  const stale = editing && editor.revision !== editing.revision
  if (stale) card.append(warning('This record changed. Save your text as a template or discard your edits to see the latest revision.'))
  else if (item && !editing) card.append(node('p', 'Saving creates a separate draft. The original update stays unchanged.'))
  else if (editing && editing.status !== 'Draft') card.append(warning('Saving changes removes the review and any scheduled time.'))
  const templates = updates.templates(actor)
  if (!item && templates.length) {
    const copy = select(templates.map(t => ({ id: String(t.id), name: t.name })), '', 'Select a template')
    copy.oninput = event => event.stopPropagation()
    const row = node('div', '', 'update-pair')
    row.append(field('Start from template', copy), button('Use template', () => {
      const template = templates.find(t => t.id === Number(copy.value))
      if (!template) throw new PracticeFieldError(copy, 'Select a saved template first.')
      if (state.editors.has(id) && !confirmed(card, 'Replace the unsaved fields with this template?')) return cancelled
      state.editors.set(id, { revision: 0, input: structuredClone(template.input) })
      return { announcement: 'Template loaded. Edit the new message before saving.' }
    }))
    card.append(row)
  }

  const kind = node('select')
  for (const name of updateKinds) kind.add(new Option(name, name))
  kind.value = data.kind
  const title = input(256, 'Spring harvest')
  const version = input(64, 'v1.4.0')
  const body = message('What should players know? Use fictional details without mentions.')
  title.value = data.title
  version.value = data.version ?? ''
  body.value = data.body
  body.maxLength = 4096
  const channels = updateDestinations(context)
  const channel = select(channels.map(c => ({ id: c.id, name: '#' + c.name + ' · ' + c.id })), data.channelId, 'Select a public channel')
  const roles = roleOptions(context)
  const role = select(roles, data.roleId ?? '', 'No notification')
  role.disabled = !roles.length && !data.roleId
  title.required = body.required = channel.required = true
  const format = node('div', '', 'update-pair')
  const target = node('div', '', 'update-pair')
  format.append(field('Update type', kind), field('Version (optional)', version))
  target.append(field('Destination', channel), field('Notification role (optional)', role))
  card.append(format, field('Title', title), field('Message', body), target)
  if (!channels.length) card.append(warning('Check public text channels and new members’ ViewChannel and ReadMessageHistory access.'))
  if (!roles.length) card.append(node('small', 'No safe notification roles available. Check the notification panel configuration.'))

  const sections = node('div', '', 'update-sections')
  const name = input(80, 'Seasonal release')
  const clearName = remember(actor, 'update-template-' + id, name)
  name.oninput = event => event.stopPropagation()
  const rendered = node('div')
  rendered.tabIndex = -1
  rendered.hidden = true
  let formError: string | undefined
  function contentChanged() {
    rendered.hidden = true
    rendered.replaceChildren()
    state.selected = id
    if (item && unchanged(editor, item)) state.editors.delete(id)
    else state.editors.set(id, editor)
    if (editing) save.disabled = !state.editors.has(id)
    if (formError) {
      const alert = get('practice-error')
      if (alert.textContent === formError) alert.textContent = ''
      formError = undefined
    }
  }
  card.oninput = () => {
    Object.assign(data, {
      kind: kind.value, title: title.value, body: body.value, version: version.value || undefined,
      roleId: role.value || undefined, channelId: channel.value,
    })
    contentChanged()
  }
  const add = button('Add section', () => {
    data.sections.push({ heading: '', body: '' })
    contentChanged()
    drawSections()
    fields.at(-1)!.heading.focus()
  }, '', false)
  const fields: { heading: HTMLInputElement, body: HTMLTextAreaElement }[] = []
  function drawSections() {
    sections.replaceChildren()
    fields.length = 0
    data.sections.forEach((section, index) => {
      const number = index + 1
      const group = node('fieldset')
      const heading = input(256, 'Fixed')
      const text = message('List the changes in this section.')
      heading.value = section.heading
      text.value = section.body
      text.maxLength = 1024
      heading.required = text.required = true
      group.oninput = () => {
        section.heading = heading.value
        section.body = text.value
      }
      fields.push({ heading, body: text })
      group.append(node('legend', 'Section ' + number), field('Heading ' + number, heading), field('Changes ' + number, text),
        button('Remove section ' + number, () => {
          if ((heading.value || text.value) && !confirmed(card, 'Remove section ' + number + ' and its changes?')) return cancelled
          data.sections.splice(index, 1)
          contentChanged()
          drawSections()
          const next = fields[index]?.heading ?? add
          next.focus()
        }, '', false))
      sections.append(group)
    })
    add.disabled = fields.length >= 25
  }
  drawSections()

  function read() {
    if (channel.selectedOptions[0]?.disabled) throw new PracticeFieldError(channel, 'Choose an available public channel.')
    if (role.selectedOptions[0]?.disabled) throw new PracticeFieldError(role, 'Remove this role or choose an available notification role.')
    const parsed = updateInput.safeParse(data)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      if (!issue.path.length && issue.code === 'custom') {
        // The shared simulator focuses this alert for the entire form.
        formError = issue.message
        throw new SetupError(formError)
      }
      const [key, index, part] = issue.path
      const section = fields[Number(index)]
      const control = key === 'title' ? title : key === 'version' ? version : key === 'channelId' ? channel
        : key === 'roleId' ? role : section ? part === 'heading' ? section.heading : section.body : body
      throw new PracticeFieldError(control, key === 'channelId' ? 'Select a public channel.' :
        issue.code === 'custom' ? issue.message : 'Check the text and length of this field.')
    }
    const result = updates.preview(actor, parsed.data)
    return { value: parsed.data, result }
  }
  const actions = node('div', '', 'actions')
  actions.append(button('Preview message', () => {
    rendered.replaceChildren(preview(context, read().result))
    rendered.hidden = false
    rendered.focus()
  }, '', false))
  const save = button(editing ? 'Save changes' : 'Save draft', () => {
    const { value } = read()
    let saved
    if (editing) {
      if (editing.status !== 'Draft' && !confirmed(card, 'Save changes to ' + editing.label + '? This removes approval and any schedule.')) return cancelled
      updates.edit(actor, editing.id, editor.revision, value)
      saved = editing.id
    } else saved = updates.create(actor, value)
    clearName()
    state.editors.delete(id)
    return { focus: openUpdate(updates, actor, saved), announcement: updateLabel(saved) + ' saved as a draft.' }
  }, 'primary')
  save.disabled = !!editing && !state.editors.has(id)
  if (!stale) actions.append(save)
  actions.append(button(item ? 'Discard edits' : 'Clear fields', () => {
    const target = item?.label ?? 'this new update'
    if ((state.editors.has(id) || name.value) && !confirmed(card, 'Discard your unsaved changes to ' + target + '?')) return cancelled
    clearName()
    state.editors.delete(id)
    return openUpdate(updates, actor, id)
  }))
  const template = node('div', '', 'update-pair update-border')
  template.append(field('Template name', name), button('Save template', () => {
    const parsed = updateInput.shape.title.max(80).safeParse(name.value)
    if (!parsed.success) throw new PracticeFieldError(name, 'Enter a template name without mentions (1–80 characters).')
    updates.saveTemplate(actor, parsed.data, read().value)
    clearName()
    if (item && !state.editors.has(id)) openUpdate(updates, actor, id)
    return { announcement: 'Template saved. Start a new update to reuse it.' }
  }))
  card.append(node('h3', 'Changelog'), sections, add, actions, rendered, template)
  return card
}

// Historical snapshots retain their original IDs even after a layout change.
function savedInput(title: string, value: ManagedUpdate['input']) {
  const entry = node('details', '', 'update-snapshot')
  const meta = [value.kind, value.version, 'Channel ID · ' + value.channelId]
  if (value.roleId) meta.push('Role ID · ' + value.roleId)
  entry.append(node('summary', title), node('small', meta.filter(Boolean).join(' · ')),
    node('strong', value.title), node('p', value.body))
  for (const { heading, body } of value.sections) entry.append(node('strong', heading), node('p', body))
  return entry
}

function history({ actor, updates }: Controls, item: ManagedUpdate) {
  const events = updates.history(actor, item.id)
  const log = node('details', '', 'update-history update-border')
  log.open = isFinal(item)
  log.append(node('summary', 'Update history · ' + events.length + (events.length === 1 ? ' action' : ' actions')))
  const list = node('ol')
  const labels = {
    create: 'Draft saved', edit: 'Edited draft', review: 'Reviewed', schedule: 'Scheduled',
    publish: 'Publication simulated', cancel: 'Cancelled',
  }
  for (const event of events.toReversed()) {
    const row = node('li')
    row.append(node('small', 'Revision ' + event.revision + ' · ' + event.actor + ' · ' + time(event.at)),
      node('strong', labels[event.type]))
    if (event.type === 'schedule') row.append(' for ' + time(event.scheduledAt))
    if ('input' in event) row.append(savedInput('View saved text', event.input))
    list.append(row)
  }
  log.append(list)
  return log
}

function confirmed(card: HTMLElement, question: string) {
  return confirm(question) && card.isConnected && !card.closest('[hidden]')
}

function publication(controls: Controls, item: ManagedUpdate, card: HTMLElement) {
  const { actor, updates, minute, latestEnd, button, advance } = controls
  const { label, id, revision, scheduledAt, status } = item
  const box = node('section', '', 'update-actions update-border')
  const target = label + ' · revision ' + revision
  if (status === 'Draft') {
    box.append(button('Mark reviewed', () => {
      if (!confirmed(card, 'Approve the preview and destination of ' + target + ' for simulated publication?')) return cancelled
      updates.review(actor, id, revision)
      return { announcement: label + ' reviewed. Publish now or choose a future minute.' }
    }, 'primary'))
    return box
  }
  if (status === 'Reviewed' && latestEnd > minute) {
    const when = node('input')
    when.type = 'number'
    when.required = true
    when.min = String(minute + 1)
    when.max = String(latestEnd)
    when.value = String(minute + 60)
    const clear = remember(actor, 'update-time-' + id + '-' + revision, when)
    const row = node('div', '', 'update-pair')
    row.append(field('Publication minute', when), button('Schedule update', () => {
      const at = when.valueAsNumber
      if (!when.validity.valid) {
        throw new PracticeFieldError(when, 'Choose a whole minute after ' + minute + ' and no later than ' + latestEnd + '.')
      }
      if (!confirmed(card, 'Schedule ' + target + ' for ' + time(at) + '? Publication still requires confirmation.')) return cancelled
      if (at !== when.valueAsNumber) throw new PracticeFieldError(when, 'Check the changed time before scheduling.')
      updates.schedule(actor, id, revision, at)
      clear()
      return { announcement: label + ' scheduled for ' + time(at) + '.' }
    }))
    box.append(node('small', 'Use minutes from the start of the exercise. The shared clock is at ' + time(minute) + '.'), row)
  }
  if (status === 'Scheduled' && scheduledAt !== null && !item.due) {
    const step = Math.min(1440, scheduledAt - minute)
    box.append(node('small', 'Advance the shared clock, then confirm publication. Other exercises also move forward.'),
      button('Advance clock by ' + step + ' min', () => {
        if (!confirmed(card, clockQuestion(minute, minute + step))) return cancelled
        advance(step)
        return { announcement: 'Shared clock advanced to ' + time(minute + step) + '.' }
      }, 'primary'))
  } else {
    box.append(button(item.due ? 'Simulate due publication' : 'Simulate publication now', () => {
      if (!confirmed(card, 'Simulate publication of ' + target + '? This is final. Nothing is sent to Discord.')) return cancelled
      updates.publish(actor, id, revision)
      return { announcement: label + ' published in this exercise only.' }
    }, 'primary'))
  }
  return box
}

function recordCard(controls: Controls, state: Workspace, item: ManagedUpdate, result: UpdatePreview | string) {
  const { actor, updates, enabled, button } = controls
  const { id, status, label, revision, reviewedBy, publishedAt, scheduledAt } = item
  const card = panel(label + ' · ' + item.input.title)
  card.dataset.result = detail
  const meta = node('div', '', 'activity-meta')
  meta.append(node('span', status, 'activity-state' + (reviewedBy && status !== 'Cancelled' ? ' active' : '')),
    node('span', 'Revision ' + revision))
  if (reviewedBy) meta.append(node('span', 'Reviewed by ' + reviewedBy))
  if (publishedAt !== null) meta.append(node('strong', 'Simulated at ' + time(publishedAt)))
  if (status === 'Scheduled' && scheduledAt !== null) meta.append(node('strong', item.due ? 'Due now' : 'Due at ' + time(scheduledAt)))
  card.append(meta, typeof result === 'string' ? warning(result) : preview(controls.context, result))
  const final = isFinal(item)
  const unsaved = state.editors.has(id)
  if (enabled && final && unsaved) {
    const recovery = node('section', '', 'update-recovery')
    recovery.append(node('h3', 'Your unsaved changes'),
      node('p', 'This update is final. You can use your changes in a separate draft.'),
      button('Recover as new update', () => {
        state.selected = id
        state.mode = 'recover'
        return detail
      }))
    card.append(recovery)
  }
  if (enabled && !final) {
    if (unsaved) card.append(warning('You have unsaved edits. Open the editor to review them before continuing.'))
    else if (typeof result !== 'string' && result.delivery.canPost) card.append(publication(controls, item, card))
    const actions = node('div', '', 'actions')
    actions.append(button(unsaved ? 'Resume edits' : 'Edit update', () => {
      state.selected = id
      state.mode = 'edit'
      return detail
    }))
    if (!unsaved) actions.append(button('Cancel update', () => {
      if (!confirmed(card, 'Cancel ' + label + ' · revision ' + revision + '? This cannot be undone. History will remain available.')) return cancelled
      updates.cancel(actor, id, revision)
      return { announcement: label + ' cancelled.' }
    }))
    card.append(actions)
  }
  card.append(history(controls, item))
  return card
}

function checkPreview({ actor, updates }: Controls, item: ManagedUpdate) {
  try {
    return updates.preview(actor, item.id)
  } catch (problem) {
    return problem instanceof SetupError ? problem.message : 'Check the saved destination and bot permissions.'
  }
}

function workspacePanel(view: HTMLElement, controls: Controls, requestedId?: number) {
  const { updates, actor, button, enabled } = controls
  const state = workspace(updates, actor)
  if (requestedId !== undefined) openUpdate(updates, actor, requestedId)
  const rows = updates.manage(actor).reverse()
  const creating = enabled && (!rows.length || state.selected === 'new')
  const current = creating ? undefined : rows.find(item => item.id === state.selected) ?? rows[0]
  const result = current && checkPreview(controls, current)
  const layout = node('div', '', 'update-layout')
  const sidebar = panel('All updates')
  if (enabled) sidebar.append(button('New update', () => openUpdate(updates, actor, 'new'), 'primary'))
  const list = node('div', '', 'update-list')
  // Delivery depends on channel and optional role. Reuse that check across open
  // drafts in the list, but always render the selected record's own payload.
  const blocked = new Map<string, boolean>()
  for (const item of rows) {
    const pending = state.editors.get(item.id)
    if (pending && pending.revision !== item.revision && unchanged(pending, item)) state.editors.delete(item.id)
    const row = button(item.input.title, () => openUpdate(updates, actor, item.id), 'ticket-row')
    row.setAttribute('aria-pressed', String(current?.id === item.id))
    const info = node('small', item.label + ' · ' + item.status)
    if (!isFinal(item)) {
      const key = JSON.stringify([item.input.channelId, item.input.roleId])
      if (!blocked.has(key)) {
        const check = current === item && result ? result : checkPreview(controls, item)
        blocked.set(key, typeof check === 'string' || !check.delivery.canPost)
      }
      if (blocked.get(key)) {
        info.append(' · Blocked')
        info.className = 'update-blocked'
      } else if (item.due) info.append(' · Due now')
      else if (item.scheduledAt !== null) info.append(' · ' + time(item.scheduledAt))
    }
    if (state.editors.has(item.id)) info.append(isFinal(item) ? ' · Copy available' : ' · Unsaved edits')
    row.append(info)
    list.append(row)
  }
  if (rows.length) sidebar.append(list)
  else sidebar.append(node('p', enabled ? 'Save your first draft to start the review.' : 'No updates saved in this exercise.'))
  if (!enabled) {
    const templates = updates.templates(actor)
    if (templates.length) {
      const saved = node('details', '', 'update-history')
      saved.append(node('summary', 'Saved templates · ' + templates.length))
      for (const template of templates) {
        const entry = savedInput(template.name, template.input)
        entry.append(node('small', template.actor + ' · ' + time(template.at)))
        saved.append(entry)
      }
      sidebar.append(saved)
    }
  }
  layout.append(sidebar)
  if (creating) layout.append(composer(controls, state))
  else if (current && result) {
    // A different profile may have finalized this record since the last draw.
    const editable = isFinal(current)
      ? state.mode === 'recover' && state.editors.has(current.id)
      : state.mode === 'edit'
    if (enabled && editable && state.selected === current.id) layout.append(composer(controls, state, current))
    else {
      state.mode = undefined
      layout.append(recordCard(controls, state, current, result))
    }
  }
  view.append(layout)
}

export function drawUpdates(view: HTMLElement, controls: UpdateControls, requestedId?: number) {
  const { updates, context, staff, muted, enabled } = controls
  view.replaceChildren()
  view.classList.add('update-view')
  if (!enabled) view.append(warning('Updates disabled. Saved records are read-only for staff.'))
  if (!staff || muted) {
    const restricted = panel('Staff access required')
    restricted.append(node('p', 'Choose an active staff profile under Act as to review updates.'))
    view.append(restricted)
    return
  }
  if (!updates || !context) {
    view.append(warning('Updates unavailable. Check the project settings and sample permission profiles.'))
    return
  }
  // Old controls must not act on a different profile, record or restored session.
  const button: Button = (label, run, style, refresh) => {
    const action = controls.button(label, () => {
      if (!view.hidden && view.contains(action)) return run()
    }, style, refresh)
    return action
  }
  workspacePanel(view, { ...controls, updates, context, button }, requestedId)
}
