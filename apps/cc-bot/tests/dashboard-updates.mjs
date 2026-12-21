import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { offlineCommand, offlineProject } from './offline-project.ts'

export async function updateFixture(dir, enabled) {
  const project = offlineProject(dir)
  project.switches(true)
  project.write('config/extensions.json', { version: 1, modules: { updates: enabled, selfRoles: true } })
  project.write('config/self-roles.json', { version: 1, panels: [
    { id: 'updates', title: 'Release alerts', maxSelections: 1, roles: [
      { roleId: 'patch', description: 'Get an alert for patch notes.' },
      { roleId: 'guide', description: 'Unsafe staff role.' },
    ] },
  ] })
  const read = async file => JSON.parse(await readFile(join(dir, 'config', file), 'utf8'))
  const layout = await read('server.json')
  layout.roles.push({ id: 'patch', name: 'Patch alerts' })
  layout.categories.push({
    id: 'news', name: 'News', access: 'announcements', roles: ['guide'],
    channels: [{ id: 'news-board', type: 'text', name: 'announcements' }],
  })
  layout.categories.find(c => c.id === 'club').channels.push({ id: 'patches', name: 'patch-notes', type: 'text' })
  const permissions = await read('permissions.json')
  permissions.members.push({ id: 'team', roleIds: ['guide'] })
  permissions.roles.push({ id: 'patch', permissions: [] })
  permissions.roles.find(role => role.id === '@bot').permissions.push('EmbedLinks')
  project.write('config/server.json', layout)
  project.write('config/permissions.json', permissions)
}

async function visit(page, id) {
  const menu = page.locator('#menu')
  if (await menu.isVisible()) await menu.press('Enter')
  await page.locator('#navigation #' + id).press('Enter')
}

async function focused(control) {
  assert.ok(await control.evaluate(el => el === document.activeElement), String(control))
}

async function fits(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  for (const selector of ['main', '#practice-backups', '.update-view', '.update-layout .practice-card']) {
    assert.ok(await page.locator(selector).evaluateAll(nodes =>
      nodes.length > 0 && nodes.every(el => el.scrollWidth <= el.clientWidth)), selector + ' fits the viewport')
  }
}

function controls(page) {
  const view = page.locator('.update-view')
  const detail = view.locator('[data-result="update-detail"]')
  const button = name => view.getByRole('button', { name, exact: true })
  const press = name => button(name).press('Enter')
  return {
    actor: id => page.selectOption('#operator', id),
    button, view, detail, press,
    field: name => view.getByRole('textbox', { name, exact: true }),
    choice: name => view.getByRole('combobox', { name, exact: true }),
    row: id => view.locator('.ticket-row').filter({ hasText: id }),
    status: async expected => assert.equal(await detail.locator('.activity-state').innerText(), expected),
    confirm: async (name, accept = true) => {
      const dialog = page.waitForEvent('dialog')
      const action = press(name)
      const prompt = await dialog
      assert.equal(prompt.type(), 'confirm')
      if (accept) await prompt.accept()
      else await prompt.dismiss()
      await action
    },
  }
}

const privateInfo = /UPD-|Harvest market|Orchard tools|Apple season|Patch alerts|Release format|Update history/

async function checkFormLimit(page) {
  const { field, press, detail } = controls(page)
  const alert = page.locator('#practice-error')
  await field('Message').fill('A'.repeat(4096))
  for (const i of [1, 2]) {
    await press('Add section')
    await field('Heading ' + i).fill('Section ' + i)
    await field('Changes ' + i).fill('B'.repeat(1024))
  }
  await press('Preview message')
  await focused(alert)
  assert.equal(await alert.getAttribute('role'), 'alert')
  assert.match(await alert.innerText(), /6,000 combined embed characters/)
  assert.equal(await detail.locator('[aria-invalid=true]').count(), 0)
  await field('Changes 2').fill('Shortened entry')
  assert.equal(await alert.textContent(), '')
  await press('Preview message')
  assert.match(await detail.locator('.update-preview').innerText(), /Shortened entry/)
  await fits(page)
}

async function checkTemplateOnly(page) {
  const { field, choice, button, row, detail, press, status } = controls(page)
  await press('Edit update')
  const save = button('Save changes')
  // Every message field affects the comparison, and undoing a change restores a clean editor.
  for (const [control, change] of [
    [choice('Update type'), 'Announcement'], [choice('Destination'), 'events'],
    [choice('Notification role (optional)'), 'patch'], [field('Version (optional)'), 'v2'],
    [field('Title'), 'Summer'], [field('Message'), 'New text'],
    [field('Heading 1'), 'Changed'], [field('Changes 2'), 'Another change'],
  ]) {
    const original = await control.inputValue()
    const select = await control.evaluate(el => el instanceof HTMLSelectElement)
    const set = value => select ? control.selectOption(value) : control.fill(value)
    await set(change)
    assert.ok(await save.isEnabled())
    await set(original)
    assert.ok(await save.isDisabled())
  }
  await field('Template name').fill('Seasonal template')
  assert.ok(await save.isDisabled())
  await press('Save template')
  await focused(detail.locator('h2'))
  await row('UPD-0001').press('Enter')
  await status('Reviewed')
  assert.doesNotMatch(await detail.innerText(), /unsaved edits/i)
  assert.ok(await button('Simulate publication now').isEnabled())
  assert.ok(await button('Schedule update').isEnabled())
}

async function checkFinalEditors(page) {
  const { actor, view, field, choice, button, row, detail, press, status, confirm } = controls(page)
  await page.reload()
  await visit(page, 'updates')
  await actor('moderator')
  for (const [index, final, dirty] of [
    [1, 'Published', false], [2, 'Cancelled', false], [3, 'Published', true], [4, 'Cancelled', true],
  ]) {
    const label = 'UPD-000' + index
    await press('New update')
    await choice('Update type').selectOption('Patch notes')
    await choice('Destination').selectOption('patches')
    await field('Title').fill('Orchard news ' + index)
    await field('Message').fill('The orchard is open.')
    if (index === 1) await checkFormLimit(page)
    await press('Save draft')
    if (index === 1) {
      await confirm('Mark reviewed')
      await checkTemplateOnly(page)
    }
    if (dirty) {
      await press('New update')
      await field('Title').fill('Another unfinished message')
      await row(label).press('Enter')
    }
    await press('Edit update')
    if (dirty) {
      await press('Add section')
      await field('Heading 1').fill('New stalls')
      await field('Changes 1').fill('Personal draft ' + index)
    }
    await actor('team')
    await row(label).press('Enter')
    assert.doesNotMatch(await view.textContent(), /Personal draft|Another unfinished message/)
    if (final === 'Published') {
      if (index !== 1) await confirm('Mark reviewed')
      await confirm('Simulate publication now')
    } else await confirm('Cancel update')
    await actor('moderator')
    await status(final)
    assert.equal(await detail.locator('input, textarea, select').count(), 0)
    assert.equal(await button('Save changes').count(), 0)
    assert.equal(await button('Edit update').count(), 0)
    assert.equal(await button('Recover as new update').count(), Number(dirty))
    if (!dirty) continue
    await fits(page)
    await press('Recover as new update')
    await focused(detail.locator('h2'))
    assert.equal(await field('Changes 1').inputValue(), 'Personal draft ' + index)
    assert.equal(await button('Save changes').count(), 0)
    await press('New update')
    assert.equal(await field('Title').inputValue(), 'Another unfinished message')
    await row(label).press('Enter')
    await press('Recover as new update')
    if (index === 3) await confirm('Discard edits')
    else {
      await press('Save draft')
      await status('Draft')
      assert.match(await detail.innerText(), /UPD-0005/)
      assert.match(await detail.innerText(), /Personal draft 4/)
      await row(label).press('Enter')
    }
    await status(final)
    assert.doesNotMatch(await detail.textContent(), /Personal draft|Recover as new update/)
  }
}

async function checkSaveCompatibility(page) {
  const { actor, view, detail, choice, field, press, confirm, row, status } = controls(page)
  const progress = page.locator('#practice-backups')
  const save = page.locator('#save-practice')
  const notice = page.locator('#practice-status')
  const error = page.locator('#practice-error')
  const stored = (server = 'Orchard Club') => page.evaluate(name =>
    localStorage.getItem(JSON.stringify(['cc-practice', location.pathname, name])), server)

  async function reopen() {
    await page.reload()
    await visit(page, 'updates')
    await actor('moderator')
    await progress.locator('summary').press('Enter')
    await page.keyboard.press('Tab')
    await focused(save)
  }
  async function rejectedSave(reason, previous) {
    const before = await view.innerText()
    const prompts = []
    const dismiss = dialog => {
      prompts.push(dialog.type())
      return dialog.dismiss()
    }
    page.on('dialog', dismiss)
    await save.press('Enter')
    page.off('dialog', dismiss)
    assert.deepEqual(prompts, [], 'Reject incompatible history before offering to overwrite')
    await focused(save)
    assert.equal(await notice.textContent(), '')
    assert.equal(await page.locator('#workload-status').textContent(), '')
    assert.equal(await error.getAttribute('role'), 'alert')
    for (const control of [save, error]) {
      assert.ok(await control.evaluate(el => {
        const bounds = el.getBoundingClientRect()
        return bounds.height > 0 && bounds.top >= 0 && bounds.bottom <= innerHeight + 1
      }), 'The save trigger and error must both be visible')
    }
    const message = await error.innerText()
    assert.match(message, reason)
    assert.match(message, /previous save is unchanged.*Export simulation.*compatible layout/i)
    assert.equal(await stored(), previous)
    assert.equal(await view.innerText(), before)
    await fits(page)
  }
  async function overwrite(accept) {
    const prompt = page.waitForEvent('dialog')
    const action = save.press('Enter')
    const dialog = await prompt
    if (accept) await dialog.accept()
    else await dialog.dismiss()
    await action
    assert.equal(dialog.type(), 'confirm')
    assert.match(dialog.message(), /Replace the previous browser save/)
    await focused(save)
  }

  await reopen()
  if (await stored()) {
    page.once('dialog', dialog => dialog.accept())
    await page.locator('#forget-practice').press('Enter')
  }
  for (const minute of [100, 15]) {
    await press('New update')
    await choice('Destination').selectOption(minute === 100 ? 'garden-chat' : 'welcome')
    await field('Title').fill('Market opening ' + minute)
    await field('Message').fill('Fresh produce available.')
    await press('Save draft')
    if (minute === 100) await save.press('Enter')
    await confirm('Mark reviewed')
    await view.getByRole('spinbutton', { name: 'Publication minute' }).fill(String(minute))
    await confirm('Schedule update')
  }
  const previous = await stored()
  assert.equal(JSON.parse(previous).actions.length, 1)
  await visit(page, 'workload')
  const queue = page.locator('#workload-view')
  assert.match(await queue.innerText(), /earliest due time first/)
  const entries = queue.getByRole('button', { name: /UPD-000/ })
  assert.match(await entries.first().innerText(), /UPD-0002/)
  assert.match(await entries.last().innerText(), /UPD-0001/)

  async function changeLayout(edit, switchServer) {
    await visit(page, 'access')
    await page.locator('#edit').press('Enter')
    const json = page.getByLabel('Server configuration')
    const layout = JSON.parse(await json.inputValue())
    edit(layout)
    await json.fill(JSON.stringify(layout))
    const saveDraft = () => page.locator('#save').press('Enter')
    if (switchServer === undefined) await saveDraft()
    else {
      const pending = page.waitForEvent('dialog')
      const action = saveDraft()
      const prompt = await pending
      if (switchServer) await prompt.accept()
      else await prompt.dismiss()
      await action
      assert.equal(prompt.type(), 'confirm')
      assert.match(prompt.message(), /discard the current exercise.*Export simulation/s)
      if (!switchServer) await page.locator('#cancel').press('Enter')
    }
    await visit(page, 'updates')
  }
  const changeClub = edit => changeLayout(layout => edit(layout.categories.find(category => category.id === 'club')))
  await changeClub(club => {
    club.access = 'announcements'
    club.roles = ['guide']
  })
  await row('UPD-0001').press('Enter')
  await press('Edit update')
  await choice('Destination').selectOption('welcome')
  await confirm('Save changes')
  await status('Draft')
  await rejectedSave(/not saved.*current layout.*channel permissions/i, previous)

  // An extra destination is safe until the exercise actually depends on it.
  const addBoard = club => club.channels.push({ id: 'market', name: 'market-news', type: 'text' })
  await changeClub(club => {
    club.access = 'standard'
    club.roles = []
    addBoard(club)
  })
  await overwrite(false)
  assert.equal(await stored(), previous)
  assert.equal(await notice.textContent(), '')
  await status('Draft')
  await overwrite(true)
  assert.match(await notice.innerText(), /Simulation saved/)
  const baseline = await stored()
  assert.equal(JSON.parse(baseline).actions.length, 7)

  await press('New update')
  await choice('Destination').selectOption('market')
  await field('Title').fill('Market hours')
  await field('Message').fill('The cider stall opens at noon.')
  await press('Save draft')
  await confirm('Mark reviewed')
  await status('Reviewed')
  const minute = view.getByRole('spinbutton', { name: 'Publication minute' })
  await minute.fill('45')
  await rejectedSave(/not saved.*bundled layout.*after reload.*destinations/i, baseline)
  assert.equal(await minute.inputValue(), '45')
  assert.match(await detail.innerText(), /#market-news/)

  const download = page.waitForEvent('download')
  await page.locator('#export-practice').press('Enter')
  const file = await download
  assert.equal(file.suggestedFilename(), 'simulation.json')
  const backup = await readFile(await file.path())
  const actions = JSON.parse(backup.toString()).actions
  assert.equal(actions.length, 9)
  assert.deepEqual(actions.slice(0, 7), JSON.parse(baseline).actions)
  assert.equal(await stored(), baseline)

  await reopen()
  assert.equal(await view.locator('.ticket-row').count(), 0)
  page.once('dialog', dialog => dialog.accept())
  await page.locator('#resume-practice').press('Enter')
  await focused(page.locator('#resume-practice'))
  assert.match(await notice.innerText(), /Simulation restored/)
  assert.equal(await row('UPD-0003').count(), 0)
  await row('UPD-0001').press('Enter')
  await status('Draft')
  await row('UPD-0002').press('Enter')
  await status('Scheduled')
  await fits(page)

  // Restore the edited layout and prove the downloaded history still replays there.
  await changeClub(addBoard)
  page.once('dialog', dialog => dialog.accept())
  await page.locator('#practice-file').setInputFiles({
    name: file.suggestedFilename(), mimeType: 'application/json', buffer: backup,
  })
  await row('UPD-0003').press('Enter')
  await focused(detail.locator('h2'))
  await status('Reviewed')
  assert.match(await detail.innerText(), /The cider stall opens at noon/)
  assert.equal(await stored(), baseline)
  await fits(page)

  // A renamed server uses a different storage key that reload cannot find.
  if (page.viewportSize().width === 375) await page.setViewportSize({ width: 375, height: 640 })
  await changeLayout(layout => { layout.server.name = 'Orchard Market' }, true)
  await actor('moderator')
  await progress.locator('summary').press('Enter')
  await rejectedSave(/not saved.*after reload.*different server name/i, baseline)
  assert.equal(await stored('Orchard Market'), null)

  // The update editor keeps drafts independently of the shared form controls.
  await field('Title').fill('Unsent market notice')
  await actor('player')
  await changeLayout(layout => { layout.server.name = 'Orchard Club' }, false)
  assert.equal(await page.locator('#operator').inputValue(), 'player')
  await actor('moderator')
  assert.equal(await field('Title').inputValue(), 'Unsent market notice')
  assert.equal(await stored(), baseline)
}

async function enabledExercise(page) {
  const { actor, view, detail, button, press, choice, field, row, status, confirm } = controls(page)
  const title = field('Title')
  const kind = choice('Update type')
  const channel = choice('Destination')
  const role = choice('Notification role (optional)')
  const at = view.getByRole('spinbutton', { name: 'Publication minute' })
  const preview = detail.getByRole('region', { name: 'Message preview' })
  async function compose(type, subject, body, destination) {
    await kind.selectOption(type)
    await title.fill(subject)
    await field('Message').fill(body)
    await channel.selectOption(destination)
  }

  for (const width of [1366, 375]) {
    await page.setViewportSize({ width, height: 812 })
    if (width === 375) await page.reload()
    await visit(page, 'updates')
    await actor('player')
    assert.match(await view.innerText(), /Staff access required/)
    await actor('moderator')
    await press('New update')
    await focused(detail.locator('h2'))
    await page.keyboard.press('Tab')
    await focused(kind)
    assert.deepEqual(await role.locator('option').allTextContents(), ['No notification', 'Patch alerts'])
    assert.doesNotMatch((await channel.locator('option').allTextContents()).join(' '), /shed-notes|apple-notes/)
    await press('Save draft')
    await focused(title)
    await compose('Development update', 'Orchard tools', 'A first look at the new fruit picker.', 'garden-chat')
    await field('Template name').fill('Release format')
    await press('Save template')
    assert.equal(await title.inputValue(), 'Orchard tools')
    await press('Save draft')
    await status('Draft')
    await confirm('Mark reviewed')
    await status('Reviewed')
    await confirm('Simulate publication now')
    await status('Published')
    assert.match(await detail.innerText(), /Publication simulated/)
    assert.equal(await button('Simulate publication now').count(), 0)
    await fits(page)

    await press('New update')
    await choice('Start from template').selectOption({ label: 'Release format' })
    await press('Use template')
    assert.equal(await title.inputValue(), 'Orchard tools')
    await press('Save draft')
    await focused(page.locator('#practice-error'))
    assert.match(await page.locator('#practice-error').innerText(), /already exists/)
    assert.equal(await view.locator('.ticket-row').count(), 1)
    await compose('Announcement', 'Harvest market', 'Meet at the cider stall on Saturday.', 'news-board')
    await press('Preview message')
    assert.match(await preview.innerText(), /Delivery blocked.*SendMessages/)
    await press('Save draft')
    await status('Draft')
    assert.match(await row('UPD-0002').innerText(), /Blocked/)
    assert.equal(await button('Mark reviewed').count(), 0)
    await fits(page)

    await press('New update')
    await compose('Patch notes', 'Apple season', 'Harvest apples and trade them at the market.', 'patches')
    await field('Version (optional)').fill('v1.4.0')
    await role.selectOption('patch')
    await press('Add section')
    await focused(field('Heading 1'))
    await field('Heading 1').fill('Fixed')
    await field('Changes 1').fill('@everyone')
    await press('Preview message')
    await focused(field('Changes 1'))
    await field('Changes 1').fill('Baskets now keep their color after a reload.')
    await press('Add section')
    await press('Remove section 2')
    await focused(button('Add section'))
    await actor('team')
    await press('New update')
    assert.equal(await title.inputValue(), '')
    await actor('tester')
    assert.doesNotMatch(await view.textContent(), privateInfo)
    await actor('moderator')
    assert.equal(await title.inputValue(), 'Apple season')
    assert.equal(await role.inputValue(), 'patch')
    await press('Preview message')
    assert.match(await preview.innerText(), /Baskets now keep their color/)
    assert.match(await preview.innerText(), /Patch alerts/)
    assert.match(await preview.innerText(), /#patch-notes · patches/)
    assert.match(await channel.locator('option:checked').innerText(), /#patch-notes · patches/)
    await field('Version (optional)').fill('v1.4.0-rc')
    assert.equal(await preview.count(), 0)
    await fits(page)
    await press('Save draft')
    await confirm('Mark reviewed')
    const staleSchedule = await button('Schedule update').elementHandle()
    await press('Edit update')
    await field('Version (optional)').fill('v1.4.1')
    await row('UPD-0002').press('Enter')
    await press('Edit update')
    assert.equal(await field('Version (optional)').inputValue(), '')
    await press('Discard edits')
    await row('UPD-0003').press('Enter')
    await press('Resume edits')
    assert.equal(await field('Version (optional)').inputValue(), 'v1.4.1')
    await confirm('Save changes')
    await status('Draft')
    await staleSchedule.evaluate(el => el.click())
    await status('Draft')
    assert.equal(await button('Schedule update').count(), 0)
    await confirm('Mark reviewed')
    await at.fill('0')
    await press('Schedule update')
    await focused(at)
    await at.fill('15')
    // Simulate a profile switch while a confirmation is outstanding.
    await button('Schedule update').evaluate(el => {
      const original = window.confirm
      window.confirm = () => {
        const operator = document.querySelector('#operator')
        operator.value = 'player'
        operator.dispatchEvent(new Event('change'))
        return true
      }
      try { el.click() } finally { window.confirm = original }
    })
    assert.doesNotMatch(await view.textContent(), privateInfo)
    await actor('moderator')
    await status('Reviewed')
    assert.equal(await at.inputValue(), '15')
    await confirm('Schedule update', false)
    await status('Reviewed')
    assert.equal(await at.inputValue(), '15')
    await confirm('Schedule update')
    await status('Scheduled')
    assert.equal(await button('Simulate due publication').count(), 0)
    await row('UPD-0001').press('Enter')
    await visit(page, 'workload')
    await page.locator('#workload-view').getByRole('button', { name: /UPD-0003/ }).first().press('Enter')
    await focused(detail.locator('h2'))
    await status('Scheduled')
    assert.match(await preview.innerText(), /v1.4.1/)
    assert.match(await detail.innerText(), /Reviewed by moderator/)
    await fits(page)

    await confirm('Advance clock by 15 min')
    await status('Scheduled')
    const publish = await button('Simulate due publication').elementHandle()
    await confirm('Simulate due publication')
    await publish.evaluate(el => el.click())
    await status('Published')
    assert.equal(await detail.locator('li').filter({ hasText: 'Publication simulated' }).count(), 1)
    assert.equal(await button('Simulate due publication').count(), 0)
    await press('New update')
    await compose('Maintenance notice', 'Barn repairs', 'The barn will reopen soon.', 'events')
    await press('Save draft')
    // Another staff editor changed this draft while the original profile was away.
    await press('Edit update')
    await title.fill('Unsaved timetable')
    await actor('team')
    await row('UPD-0004').press('Enter')
    await press('Edit update')
    assert.equal(await title.inputValue(), 'Barn repairs')
    await title.fill('Barn roof repairs')
    await press('Save changes')
    await actor('moderator')
    assert.equal(await title.inputValue(), 'Unsaved timetable')
    assert.match(await detail.innerText(), /This record changed/)
    assert.equal(await button('Save changes').count(), 0)
    await confirm('Discard edits')
    assert.match(await detail.innerText(), /Barn roof repairs/)
    await confirm('Cancel update', false)
    await status('Draft')
    await confirm('Cancel update')
    await status('Cancelled')
    await actor('player')
    assert.doesNotMatch(await view.textContent(), privateInfo)
    assert.equal(await view.locator('button, input, select').count(), 0)
  }
  await actor('moderator')
  await page.locator('#practice-backups summary').press('Enter')
  await page.getByRole('button', { name: 'Save locally', exact: true }).press('Enter')
  return page.evaluate(() => localStorage.getItem(Object.keys(localStorage).find(key => key.includes('cc-practice'))))
}

async function disabledExercise(page, history) {
  const { actor, view, detail, row, status } = controls(page)
  for (const width of [1366, 375]) {
    await page.setViewportSize({ width, height: 812 })
    if (width === 375) await page.reload()
    await visit(page, 'updates')
    await actor('moderator')
    assert.match(await view.innerText(), /read-only/)
    page.once('dialog', dialog => dialog.accept())
    await page.locator('#practice-file').setInputFiles({
      name: 'simulation.json', mimeType: 'application/json', buffer: Buffer.from(history),
    })
    await row('UPD-0003').press('Enter')
    await status('Published')
    assert.match(await detail.innerText(), /Publication simulated/)
    await view.getByText('Saved templates · 1', { exact: true }).press('Enter')
    await view.getByText('Release format', { exact: true }).press('Enter')
    assert.match(await view.innerText(), /A first look at the new fruit picker/)
    await fits(page)
    await row('UPD-0002').press('Enter')
    await status('Draft')
    assert.match(await detail.innerText(), /Delivery blocked/)
    assert.equal(await view.locator('input, select, textarea, button:not(.ticket-row)').count(), 0)
    await actor('player')
    assert.doesNotMatch(await view.textContent(), privateInfo)
  }
}

export async function checkDashboardUpdates(browser) {
  let history
  for (const enabled of [true, false]) {
    const dir = await mkdtemp(join(tmpdir(), 'cc-updates-'))
    const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
    try {
      page.setDefaultTimeout(5000)
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      page.on('request', request => assert.equal(new URL(request.url()).protocol, 'file:'))
      await updateFixture(dir, enabled)
      offlineCommand(dir, 'designer/build', 0)
      await page.goto(pathToFileURL(join(dir, '.local/designer.html')).href)
      if (enabled) {
        history = await enabledExercise(page)
        for (const width of [1366, 375]) {
          await page.setViewportSize({ width, height: 812 })
          await checkFinalEditors(page)
          await checkSaveCompatibility(page)
        }
      } else await disabledExercise(page, history)
      assert.deepEqual(errors, [])
    } finally {
      await page.close()
      await rm(dir, { recursive: true, force: true })
    }
  }
}
