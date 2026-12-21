import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { offlineCommand, offlineProject } from './offline-project.ts'

const panels = [
  { id: 'updates', title: 'Game updates', maxSelections: 2, roles: [
    { roleId: 'patch', description: 'Get an alert for every new patch.', exclusiveGroup: 'frequency' },
    { roleId: 'release', description: 'Hear about new game releases.' },
    { roleId: 'studio', description: 'Follow developer news.' },
  ] },
  { id: 'community', title: 'Community news', maxSelections: 1, roles: [
    { roleId: 'digest', description: 'Get a monthly roundup of patches.', exclusiveGroup: 'frequency' },
    { roleId: 'club-events', description: 'Receive early event notices.' },
    { roleId: 'missing', description: 'Follow upcoming giveaways.' },
  ] },
]

// Extend the temporary Orchard Club fixture only. None of these IDs belong to the saved server.
export async function selfRoleFixture(dir, enabled, empty = false) {
  const project = offlineProject(dir)
  project.switches(true)
  project.write('config/extensions.json', { version: 1, modules: { selfRoles: enabled } })
  project.write('config/self-roles.json', { version: 1, panels: empty ? [] : panels })
  const read = async file => JSON.parse(await readFile(join(dir, file), 'utf8'))
  const layout = await read('config/server.json')
  const permissions = await read('config/permissions.json')
  for (const [id, name] of [
    ['patch', 'Patch notes'], ['release', 'New releases'], ['studio', 'Developer news'],
    ['digest', 'Monthly digest'], ['club-events', 'Private organizer role'],
  ]) {
    layout.roles.push({ id, name })
    permissions.roles.push({ id, permissions: [] })
  }
  layout.categories.find(category => category.id === 'staff').roles.push('club-events')
  permissions.members.find(member => member.id === 'newcomer').roleIds.push('patch')
  project.write('config/server.json', layout)
  project.write('config/permissions.json', permissions)
}

async function visit(page, name) {
  const menu = page.locator('#menu')
  if (await menu.isVisible()) await menu.press('Enter')
  await page.locator('#navigation').getByRole('button', { name, exact: true }).press('Enter')
  await focused(page.locator('#page-title'))
}

async function open(page, width) {
  await page.setViewportSize({ width, height: 812 })
  if (width === 375) await page.reload()
  await visit(page, 'Notification roles')
  const view = page.locator('.self-role-view')
  const button = name => view.getByRole('button', { name, exact: true })
  const actor = id => page.selectOption('#operator', id)
  await actor('player')
  return {
    actor, view, button,
    press: name => button(name).press('Enter'),
    row: text => view.getByRole('listitem').filter({ hasText: text }),
    review: view.locator('.self-role-review'),
    selected: view.locator('.activity-state.active'),
  }
}

async function fits(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  for (const selector of ['main', '.self-role-view', '.self-role-view .practice-card', '.self-role-view li']) {
    assert.ok(await page.locator(selector).evaluateAll(nodes =>
      nodes.length > 0 && nodes.every(el => el.scrollWidth <= el.clientWidth)), selector + ' fits the viewport')
  }
}

async function focused(locator) {
  assert.ok(await locator.evaluate(el => el === document.activeElement))
}

async function restore(page, history) {
  page.once('dialog', dialog => dialog.accept())
  await page.locator('#practice-file').setInputFiles({
    name: 'simulation.json', mimeType: 'application/json', buffer: Buffer.from(history),
  })
  await page.getByText('Simulation restored.', { exact: true }).waitFor({ state: 'attached' })
}

async function changeAccess(page, restrict) {
  await visit(page, 'Access matrix')
  await page.getByRole('button', { name: 'Edit JSON' }).press('Enter')
  const field = page.getByLabel('Server configuration')
  const layout = JSON.parse(await field.inputValue())
  const staff = layout.categories.find(category => category.id === 'staff')
  if (restrict) staff.roles.push('patch')
  else staff.roles = staff.roles.filter(id => id !== 'patch')
  await field.fill(JSON.stringify(layout))
  await page.getByRole('button', { name: 'Update draft' }).press('Enter')
  await visit(page, 'Notification roles')
}

async function restrictedSelection(page, { actor, view, button, press, selected }) {
  await actor('moderator')
  await press('Add Patch notes')
  await press('Confirm addition')
  await press('Remove Patch notes')
  const stale = await button('Confirm removal').elementHandle()
  await changeAccess(page, true)
  const denial = view.getByRole('alert')
  const error = page.locator('#practice-error')
  for (const [tab, heading, role, name] of [
    ['Staff workspace', 'Priority queues', 'combobox', 'Filter by queue'],
    ['Events', 'Schedule an event', 'button', 'Create event'],
    ['Polls', 'Create a poll', 'button', 'Create poll'],
    ['Moderation', 'Case queue', 'button', 'Simulate action'],
  ]) {
    assert.match(await denial.innerText(), /existing notification selection.*private/)
    assert.doesNotMatch(await denial.innerText(), /shed-notes|apple-notes|Private organizer role/)
    assert.equal(await error.innerText(), '')
    assert.equal(await view.locator('button').count(), 0)
    await visit(page, tab)
    assert.ok(await page.getByRole('heading', { name: heading, exact: true }).isVisible(), tab)
    const control = page.getByRole(role, { name, exact: true })
    assert.ok(await control.isVisible() && await control.isEnabled(), name)
    await control.focus()
    await focused(control)
    await visit(page, 'Notification roles')
  }
  await actor('tester')
  assert.equal(await denial.count(), 0)
  assert.equal(await button('Add Patch notes').count(), 0)
  assert.ok(await button('Add New releases').isEnabled())
  await actor('moderator')
  assert.ok(await denial.isVisible())
  await changeAccess(page, false)
  await stale.evaluate(button => button.click())
  await stale.dispose()
  assert.equal(await denial.count(), 0)
  assert.equal(await selected.count(), 1)
  assert.ok(await button('Remove Patch notes').isEnabled())
  await actor('player')
  assert.ok(await button('Remove New releases').isEnabled())
  await actor('moderator')
}

async function enabledExercise(page) {
  let history
  for (const width of [1366, 375]) {
    const controls = await open(page, width)
    const { actor, view, press, button, row, review, selected } = controls
    const status = page.locator('#workload-status')
    const patch = row('every new patch')
    const digest = row('monthly roundup')
    assert.match(await view.innerText(), /0 of 2 selected · 2 remaining/)
    assert.doesNotMatch(await view.textContent(), /Private organizer role|shed-notes|apple-notes|club-events/)
    assert.match(await row('early event notices').innerText(), /Unavailable.*(?:access|private|channel)/i)
    assert.match(await row('upcoming giveaways').innerText(), /Unknown notification role/)
    assert.equal(await view.locator('li:has(.self-role-warning) button').count(), 0)
    await actor('newcomer')
    assert.match(await patch.innerText(), /Selected elsewhere/)
    assert.match(await patch.innerText(), /assigned outside/)
    assert.match(await digest.innerText(), /exclusive group.*Ask staff/)
    assert.doesNotMatch(await digest.innerText(), /Remove the other selection/)
    assert.equal(await patch.locator('button').count(), 0)
    await actor('player')
    await press('Add Patch notes')
    await focused(review.locator('h4'))
    assert.match(await review.innerText(), /After confirmation · 1 of 2 selected · 1 remaining/)
    assert.equal(await selected.count(), 0)
    await page.keyboard.press('Tab')
    await focused(button('Confirm addition'))
    await page.keyboard.press('Tab')
    await focused(button('Cancel'))
    await page.keyboard.press('Enter')
    await focused(button('Add Patch notes'))
    assert.match(await status.innerText(), /cancelled/)
    await press('Add Patch notes')
    const detached = await button('Confirm addition').elementHandle()
    await actor('tester')
    assert.equal(await review.count(), 0)
    await detached.evaluate(button => button.click())
    await detached.dispose()
    await actor('player')
    assert.equal(await review.count(), 0)
    assert.equal(await selected.count(), 0)
    await press('Add Patch notes')
    await press('Confirm addition')
    await focused(button('Remove Patch notes'))
    assert.match(await status.innerText(), /Patch notes added/)
    assert.match(await digest.innerText(), /Remove the other selection in this exclusive group first/)
    assert.equal(await digest.locator('button').count(), 0)
    await press('Add New releases')
    await fits(page)
    await press('Confirm addition')
    assert.match(await row('developer news').innerText(), /Selection limit reached/)
    assert.equal(await row('developer news').locator('button').count(), 0)
    assert.match(await view.innerText(), /2 of 2 selected · 0 remaining/)
    await press('Remove Patch notes')
    assert.match(await review.innerText(), /After confirmation · 1 of 2 selected/)
    assert.equal(await selected.count(), 2)
    await press('Cancel')
    await focused(button('Remove Patch notes'))
    await press('Remove Patch notes')
    await press('Confirm removal')
    await focused(button('Add Patch notes'))
    assert.match(await status.innerText(), /Patch notes removed/)
    assert.equal(await selected.count(), 1)
    assert.ok(await button('Add Monthly digest').isEnabled())
    await actor('tester')
    assert.equal(await selected.count(), 0)
    await actor('player')
    assert.ok(await button('Remove New releases').isEnabled())
    await actor('moderator')
    await page.locator('#practice-backups summary').press('Enter')
    await page.locator('#save-practice').press('Enter')
    history = await page.evaluate(() => localStorage.getItem(Object.keys(localStorage).find(key => key.includes('cc-practice'))))
    const saved = JSON.parse(history)
    assert.equal(saved.actions.length, 3)

    await restrictedSelection(page, controls)

    // Exhaust recorder capacity before confirmation. The failed write must leave
    // selections untouched and let the member cancel with the keyboard.
    while (saved.actions.length < 2000) saved.actions.push(['clock.advance', 'moderator', 1])
    await restore(page, JSON.stringify(saved))
    await actor('player')
    await press('Add Patch notes')
    await press('Confirm addition')
    await focused(page.locator('#practice-error'))
    assert.match(await page.locator('#practice-error').innerText(), /Simulation full/)
    await press('Cancel')
    await focused(button('Add Patch notes'))
    assert.equal(await selected.count(), 1)
    await fits(page)
  }
  return history
}

async function readOnlyExercise(page, history) {
  for (const width of [1366, 375]) {
    const { actor, view, row, selected } = await open(page, width)
    assert.match(await view.innerText(), /read-only/)
    await actor('moderator')
    await restore(page, history)
    await actor('player')
    assert.match(await row('new game releases').innerText(), /Selected/)
    assert.equal(await selected.count(), 1)
    assert.equal(await view.locator('button').count(), 0)
    assert.doesNotMatch(await view.textContent(), /Private organizer role|shed-notes|club-events/)
    await fits(page)
    await actor('tester')
    assert.equal(await selected.count(), 0)
  }
}

export async function checkDashboardSelfRoles(browser) {
  let history
  for (const mode of ['enabled', 'disabled', 'empty']) {
    const dir = await mkdtemp(join(tmpdir(), 'cc-self-roles-'))
    const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
    try {
      page.setDefaultTimeout(5000)
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await selfRoleFixture(dir, mode !== 'disabled', mode === 'empty')
      offlineCommand(dir, 'designer/build', 0)
      await page.goto(pathToFileURL(join(dir, '.local/designer.html')).href)
      if (mode === 'enabled') history = await enabledExercise(page)
      else if (mode === 'disabled') await readOnlyExercise(page, history)
      else {
        const { view } = await open(page, 375)
        assert.match(await view.innerText(), /No notification roles configured/)
        assert.equal(await view.locator('button').count(), 0)
      }
      assert.deepEqual(errors, [])
    } finally {
      await page.close()
      await rm(dir, { recursive: true, force: true })
    }
  }
}
