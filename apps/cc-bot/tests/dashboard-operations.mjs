import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { updateFixture } from './dashboard-updates.mjs'
import { offlineCommand } from './offline-project.ts'

function controls(page) {
  const view = page.locator('#workload-view')
  const visit = async id => {
    const menu = page.locator('#menu')
    if (await menu.isVisible()) await menu.press('Enter')
    await page.locator('#navigation #' + id).press('Enter')
  }
  const actor = id => page.selectOption('#operator', id)
  const fill = (name, value) => page.getByRole('textbox', { name, exact: true }).fill(value)
  const press = name => page.getByRole('button', { name, exact: true }).press('Enter')
  const choose = (name, value) => page.getByRole('combobox', { name, exact: true }).selectOption(value)
  async function open(name, heading) {
    await view.getByRole('button', { name }).press('Enter')
    const focused = page.locator('h2:focus-visible')
    assert.match(await focused.innerText(), heading)
    return focused
  }
  return { view, visit, actor, fill, press, choose, open }
}

export async function populateWorkspace(page) {
  const { visit, actor, fill, press, choose } = controls(page)
  await visit('tickets')
  await actor('player')
  await fill('Subject', 'Private question')
  await fill('Message', 'Fictional details')
  await press('Open ticket')
  await press('New ticket')
  await fill('Subject', 'Second ticket')
  await fill('Message', 'A different request')
  await press('Open ticket')
  await visit('moderation')
  await actor('moderator')
  await choose('Member', 'player')
  await fill('Reason', 'Event posting rules')
  await press('Simulate action')
  await actor('player')
  await fill('Appeal reason #1', 'Change of venue')
  await press('Submit appeal for case #1')
  await actor('tester')
  await choose('Reported member', 'player')
  await fill('Report details', 'Private report')
  await press('Submit report')
  await actor('moderator')
  // An unrelated filter must not prevent opening a specific record.
  await choose('Status', 'dismissed')
  await visit('events')
  await fill('Event title', 'Weekend harvest')
  await press('Create event')
  await press('Join event')
  await visit('polls')
  await fill('Question', 'Which map should we test?')
  await fill('Options · one per line', 'Forest\nCoast')
  await press('Create poll')
  await page.locator('button.vote:visible').first().press('Enter')
  await visit('workload')
}

export async function checkOperations(page) {
  const { view, actor, fill, press, open: openRecord } = controls(page)
  const shortcut = page.locator('#open-workload')
  const counts = async values => {
    assert.deepEqual(await view.locator('.ops-counts dd').allTextContents(), values.map(String))
    assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth))
  }
  async function open(name, heading) {
    const focused = await openRecord(name, heading)
    assert.ok(await focused.evaluate(el => {
      const rect = el.getBoundingClientRect()
      return rect.top >= 0 && rect.bottom <= innerHeight
    }))
  }
  for (const width of [1366, 375]) {
    await page.setViewportSize({ width, height: 812 })
    if (width === 375) await page.reload()
    await populateWorkspace(page)
    await counts([4, 1, 1, 2, 0])
    const filter = view.getByRole('combobox', { name: 'Filter by queue' })
    await filter.selectOption('assignedTickets')
    assert.match(await view.innerText(), /No open tasks in this queue/)
    await filter.selectOption('unassignedTickets')
    assert.equal(await view.getByRole('button', { name: /^View Case/ }).count(), 0)
    assert.equal(await view.getByRole('button', { name: /^View Ticket/ }).count(), 2)
    assert.match(await view.innerText(), /Showing 2 of 4 open tasks\./)
    assert.doesNotMatch(await view.innerText(), /application|playtest/i)
    assert.doesNotMatch(await view.innerText(), /Private|player|Change of venue|Friday|Forest/)
    await open(/^View Ticket #1,/, /^#1 · Private question/)
    await press('Claim ticket')
    await counts([4, 1, 1, 1, 1])
    await fill('Resolution', 'Answered')
    await press('Close ticket')
    await counts([3, 1, 1, 1, 0])
    assert.match(await shortcut.innerText(), /3 open tasks/)
    await shortcut.press('Enter')
    assert.equal(await filter.inputValue(), 'unassignedTickets')
    await filter.selectOption('')
    await open(/^View Case #1, Appeal/, /^#1 · player · warning/)
    await fill('Review reason', 'Reviewed')
    await confirmAction(page, 'Review appeal', true, 'Uphold the warning for player in case #1')
    assert.equal(await page.locator('#workload-status').textContent(), 'Appeal for case #1 upheld. 2 open tasks remaining.')
    await counts([2, 0, 1, 1, 0])
    await shortcut.press('Enter')
    await open(/^View Case #2, Open/, /^#2 · player · report/)
    await press('Claim report')
    await fill('Decision reason', 'Reviewed')
    await confirmAction(page, 'Resolve report', true, 'Resolve case #2 for player with a dismissal')
    assert.equal(await page.locator('#workload-status').textContent(), 'Report #2 resolved. 1 open task remaining.')
    await counts([1, 0, 0, 1, 0])
    await shortcut.press('Enter')
    await filter.selectOption('unassignedTickets')
    assert.match(await view.innerText(), /Showing 1 of 1 open task\./)
    await open(/^View Poll #1,/, /^Poll #1\s+Which map/)
    await confirmAction(page, 'Close poll', true, 'Close poll #1 “Which map')
    await shortcut.press('Enter')
    await open(/^View Event #1,/, /^Event #1\s+Weekend harvest/)
    await confirmAction(page, 'Cancel event', true, 'Cancel event #1 “Weekend harvest”')
    await shortcut.press('Enter')
    assert.match(await view.innerText(), /No upcoming events or open polls/)
    assert.deepEqual(await view.locator('.ops-side dd').allTextContents(), ['1','1','1','1','0','0','0','1'])
    await filter.selectOption('appeals')
    await actor('tester')
    assert.equal(await view.locator('button, dl, section').count(), 0)
    assert.equal(await shortcut.textContent(), '')
    assert.doesNotMatch(await page.locator('main').textContent(), /Second ticket|Private report|Try the orchard|Activity report/)
    await actor('moderator')
    assert.equal(await filter.inputValue(), '')
    await counts([1, 0, 0, 1, 0])
  }
}

export async function checkWorkspaceDecisions(page, checkStatus) {
  const { visit, actor, fill, press, view } = controls(page)
  const status = page.locator('#workload-status')
  const shortcut = page.locator('#open-workload')
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Accessibility.enable')
  async function correct(card, label, action, error) {
    const field = card.getByRole('textbox', { name: label, exact: true })
    const button = card.getByRole('button', { name: action, exact: true })
    const before = await shortcut.innerText()
    await button.press('Enter')
    assert.equal(await shortcut.innerText(), before)
    assert.equal(await status.textContent(), '')
    assert.equal(await field.getAttribute('aria-invalid'), 'true')
    assert.equal(await field.getAttribute('aria-describedby'), 'practice-field-error')
    assert.ok(await field.evaluate(el => {
      const feedback = document.getElementById(el.getAttribute('aria-describedby'))
      function visible(element) {
        const rect = element.getBoundingClientRect()
        return rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight
      }
      return el.matches(':focus-visible') && visible(el) && visible(feedback)
    }))
    assert.match(await card.locator('#practice-field-error').innerText(), error)
    const { nodes } = await cdp.send('Accessibility.getFullAXTree')
    const focused = nodes.find(n => n.properties?.some(p => p.name === 'focused' && p.value.value) && n.role.value === 'textbox')
    assert.match(focused.description.value, error)
    await field.fill('Reviewed in the simulation')
    assert.equal(await field.getAttribute('aria-invalid'), null)
    assert.equal(await field.getAttribute('aria-describedby'), null)
    assert.equal(await page.locator('#practice-field-error').count(), 0)
    return () => button.press('Enter')
  }
  for (const width of [320, 375]) {
    await page.setViewportSize({ width, height: 568 })
    await page.reload()
    await visit('tickets')
    await actor('player')
    await fill('Subject', 'Help with an event')
    await fill('Message', 'Where can I register?')
    await press('Open ticket')
    await actor('moderator')
    await visit('workload')
    await view.getByRole('button', { name: /^View Ticket #1,/ }).press('Enter')
    await press('Claim ticket')
    const close = await correct(page.locator('#tickets-view'), 'Resolution', 'Close ticket', /Enter a resolution/)
    await checkStatus(cdp, '#workload-status', close, /^Ticket #1 closed\. 0 open tasks remaining\.$/)
    await actor('tester')
    assert.equal(await status.textContent(), '')
    assert.equal(await shortcut.textContent(), '')
    await actor('moderator')
    await shortcut.press('Enter')
    await page.setViewportSize({ width: 1151, height: 812 })
    const tops = await view.locator('.ops-counts dd').evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().top))
    assert.equal(tops.length, 5)
    assert.equal(new Set(tops).size, 1)
  }
  await cdp.detach()
}

export async function checkRepeatedActivities(page) {
  const { visit, actor, fill, press, view } = controls(page)
  await visit('events')
  await actor('moderator')
  for (let n = 0; n < 3; n++) {
    await fill('Event title', 'Weekend harvest')
    await press('Create event')
  }
  await visit('polls')
  for (let n = 0; n < 3; n++) {
    await fill('Question', 'Which map?')
    await fill('Options · one per line', 'Forest\nCoast')
    await press('Create poll')
  }
  for (const [kind, title, action] of [['Event', 'Weekend harvest', 'Cancel event'], ['Poll', 'Which map?', 'Close poll']]) {
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 812 })
      await page.locator('#menu').waitFor({ state: width === 375 ? 'visible' : 'hidden' })
      await visit('workload')
      const target = view.getByRole('button', { name: 'View ' + kind + ' #2,' })
      if (width === 375) await target.tap()
      else await target.click()
      const current = page.locator('.activity-list .practice-card[aria-current=true]:visible')
      await current.waitFor()
      assert.equal(await current.count(), 1)
      const heading = current.getByRole('heading', { name: kind + ' #2 ' + title, exact: true })
      assert.ok(await heading.evaluate(el => document.activeElement === el && el.getBoundingClientRect().top >= 0 &&
        el.getBoundingClientRect().bottom <= innerHeight))
      assert.ok(await current.evaluate(el => getComputedStyle(el).boxShadow !== 'none'))
      for (const id of [1, 2, 3]) {
        const name = action + ' #' + id
        assert.equal(await page.getByRole('button', { name, exact: true }).count(), 1)
      }
    }
    await confirmAction(page, action + ' #2', true, action + ' #2 “' + title + '”', true)
    await visit('workload')
    for (const id of [1, 2, 3]) {
      const name = 'View ' + kind + ' #' + id + ','
      assert.equal(await view.getByRole('button', { name }).count(), id === 2 ? 0 : 1)
    }
  }
}

// Record numbers overlap across modules. Each workspace link must focus its own detail heading.
const workspaceRecords = [
  ['urgentBugs', /^View BUG-0001,/, /^BUG-0001 · Save file damaged/],
  ['appeals', /^View Case #1, Appeal/, /^#1 · player · warning/],
  ['reports', /^View Case #2, Open/, /^#2 · player · report/],
  ['unassignedTickets', /^View Ticket #2,/, /^#2 · Second ticket/],
  ['assignedTickets', /^View Ticket #1,/, /^#1 · Private question/],
  ['bugReview', /^View BUG-0002,/, /^BUG-0002 · Missing compass/],
  ['giveaways', /^View GIVE-0001, Scheduled/, /^GIVE-0001 · Orchard fair/],
  ['giveaways', /^View GIVE-0002, Active · Harvest festival · Entries 1/, /^GIVE-0002 · Harvest festival/],
  ['updates', /^View UPD-0001, Scheduled/, /^UPD-0001 · Market day/],
  ['pendingSuggestions', /^View SUG-0001,/, /^SUG-0001 · Garden markers/],
  ['articles', /^View Article #1,/, /^Article #1/],
  ['', /^View Event #1,/, /^Event #1\s+Weekend harvest/],
  ['', /^View Poll #1,/, /^Poll #1\s+Which map/],
]

export async function confirmAction(page, name, accept = true, prefix = '', tap = false) {
  const dialog = page.waitForEvent('dialog')
  const trigger = page.getByRole('button', { name, exact: true })
  const action = tap ? trigger.tap() : trigger.press('Enter')
  const prompt = await dialog
  const matches = prompt.type() === 'confirm' && prompt.message().startsWith(prefix)
  if (accept && matches) await prompt.accept()
  else await prompt.dismiss()
  await action
  assert.ok(matches, prompt.message())
  if (!accept) assert.ok(await trigger.evaluate(el => {
    const rect = el.getBoundingClientRect()
    return el.matches(':focus-visible') && rect.top >= -1 && rect.bottom <= innerHeight + 1
  }), name + ' retains visible keyboard focus')
}

async function startCommunitySession(page) {
  const { visit, actor, fill, press, choose, open } = controls(page)
  const number = (name, value) => page.getByRole('spinbutton', { name, exact: true }).fill(value)
  await populateWorkspace(page)
  await open(/^View Ticket #1,/, /^#1 · Private question/)
  await press('Claim ticket')

  await visit('bugs')
  await actor('player')
  await fill('Short title', 'Save file damaged after harvest')
  await press('Submit report')
  await press('New report')
  await fill('Short title', 'Missing compass icon')
  await press('Submit report')
  await press('New report')
  await fill('Short title', 'Unsent map issue')

  await visit('suggestions')
  await press('New suggestion')
  await fill('Title', 'Garden markers')
  await fill('Description', 'Show fruit icons on the map.')
  await fill('Problem or motivation', 'Young trees look alike.')
  await fill('Proposed improvement', 'Label each tree by fruit.')
  await press('Submit suggestion')
  await actor('tester')
  await visit('bugs')
  const draft = page.getByRole('textbox', { name: 'Short title' })
  assert.equal(await draft.inputValue(), '')
  await actor('player')
  assert.equal(await draft.inputValue(), 'Unsent map issue')

  await actor('moderator')
  await visit('knowledge')
  await press('New article')
  await fill('Article title', 'Orchard controls')
  await fill('Category', 'Exploration')
  await fill('Article body', 'Choose the map in the journal.')
  await press('Save draft')
  await visit('giveaways')
  for (const [title, start] of [['Orchard fair', '5'], ['Harvest festival', '0']]) {
    await press('New giveaway')
    await fill('Title', title)
    await fill('Prize description', 'Fictional seed packet')
    await number('Start minute', start)
    await number('End minute', '20')
    await press('Save draft')
    await confirmAction(page, start === '0' ? 'Activate giveaway' : 'Schedule giveaway')
  }
  await actor('player')
  await page.locator('#giveaways-view .ticket-row').filter({ hasText: 'GIVE-0002' }).press('Enter')
  await press('Enter giveaway')
  await actor('moderator')
  await visit('updates')
  await press('New update')
  await choose('Destination', 'garden-chat')
  await fill('Title', 'Market day')
  await fill('Message', 'The market opens on Saturday.')
  await press('Save draft')
  await confirmAction(page, 'Mark reviewed')
  await number('Publication minute', '10')
  await confirmAction(page, 'Schedule update')

  // Set incompatible filters before following links to pending records.
  await visit('moderation')
  await choose('Status', 'dismissed')
  await visit('suggestions')
  await choose('Filter queue', 'Implemented')
  await visit('bugs')
  await choose('Filter reports', 'Fixed')
  await visit('workload')
}

async function checkMixedQueues(page, readOnly) {
  const { view, open, press, actor } = controls(page)
  const filter = view.getByRole('combobox', { name: 'Filter by queue' })
  const shortcut = page.locator('#open-workload')
  const note = page.getByRole('textbox', { name: 'Private staff note' })
  const expected = ['11', '1', '1', '1', '1', '1', '1', '2', '1', '1', '1']
  assert.deepEqual(await view.locator('.ops-counts dd').allTextContents(), expected)
  assert.equal(await view.getByRole('button', { name: /^View / }).count(), workspaceRecords.length)
  assert.doesNotMatch(await view.innerText(), /Private question|Save file damaged|Garden markers|Orchard controls/)
  for (const [queue, name, heading] of workspaceRecords) {
    await filter.selectOption(queue)
    if (queue) {
      assert.deepEqual(await view.locator('[data-queue]:visible').evaluateAll(groups => groups.map(el => el.dataset.queue)), [queue])
      const count = queue === 'giveaways' ? 2 : 1
      assert.equal(await view.getByRole('status').innerText(), 'Showing ' + count + ' of 11 open tasks.')
    }
    const record = view.getByRole('button', { name })
    if (queue === 'urgentBugs') {
      await filter.press('Tab')
      assert.ok(await view.getByRole('button', { name: 'Clear filter' }).evaluate(el => el.matches(':focus-visible')))
      await page.keyboard.press('Tab')
      assert.ok(await record.evaluate(el => el.matches(':focus-visible')))
    }
    const label = await record.getAttribute('aria-label')
    assert.equal(label.endsWith('Read only'), readOnly, label)
    const focused = await open(name, heading)
    assert.ok(await focused.evaluate(el => {
      const rect = el.getBoundingClientRect()
      // Chromium scroll offsets are whole pixels, while line boxes can end on fractional pixels.
      return Math.round(rect.top) >= 0 && Math.round(rect.bottom) <= innerHeight
    }), label)
    assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth))
    if (readOnly) {
      const write = /^(Claim ticket|Close ticket|Claim report|Review appeal|Update status|Save decision|Publish article|Cancel giveaway|Cancel update|Cancel event|Close poll)\b/
      assert.equal(await page.getByRole('button', { name: write }).and(page.locator(':enabled')).count(), 0)
    } else if (queue === 'urgentBugs') {
      await note.fill('Unsent investigation notes')
    } else if (queue === 'bugReview') {
      assert.equal(await note.inputValue(), '')
    }
    await shortcut.press('Enter')
    assert.equal(await filter.inputValue(), queue)
  }
  await filter.selectOption('urgentBugs')
  await actor('tester')
  assert.equal(await view.locator('button, dl, section').count(), 0)
  assert.equal(await shortcut.textContent(), '')
  assert.doesNotMatch(await page.locator('main').textContent(), /BUG-0001|SUG-0001|Orchard controls|Market day|Activity report/)
  await actor('moderator')
  assert.equal(await filter.inputValue(), '')
  assert.deepEqual(await view.locator('.ops-counts dd').allTextContents(), expected)
  if (readOnly) return

  await filter.selectOption('urgentBugs')
  await open(/^View BUG-0001,/, /^BUG-0001 · Save file damaged/)
  assert.equal(await note.inputValue(), 'Unsent investigation notes')
  await actor('team')
  assert.equal(await note.inputValue(), '')
  await actor('moderator')
  assert.equal(await note.inputValue(), 'Unsent investigation notes')
  await shortcut.press('Enter')
  await filter.selectOption('urgentBugs')
  await press('Clear filter')
  assert.ok(await filter.evaluate(el => el.matches(':focus-visible')))
  assert.equal(await filter.inputValue(), '')
}

async function checkMixedDecisions(page) {
  const { view, choose, press, open, fill } = controls(page)
  const shortcut = page.locator('#open-workload')
  const counts = async total => {
    assert.equal(await shortcut.innerText(), 'Staff workspace · ' + total + ' open tasks')
    assert.equal(await view.locator('.ops-counts dd').first().textContent(), String(total))
  }
  const before = await view.innerText()
  await open(/^View Event #1,/, /^Event #1\s+Weekend harvest/)
  await confirmAction(page, 'Advance clock by 60 min', false, 'Advance the shared clock from minute 0 to minute 60')
  await shortcut.press('Enter')
  assert.equal(await view.innerText(), before)
  await open(/^View BUG-0002,/, /^BUG-0002 · Missing compass/)
  await choose('New status', 'Needs Information')
  const explanation = page.getByRole('textbox', { name: 'Explanation for reporter' })
  await press('Update status')
  assert.ok(await explanation.evaluate(el => el.matches(':focus-visible') && el.getAttribute('aria-invalid') === 'true'))
  await explanation.fill('Which platform are you using?')
  assert.equal(await explanation.getAttribute('aria-invalid'), null)
  await confirmAction(page, 'Update status', false)
  assert.equal(await explanation.inputValue(), 'Which platform are you using?')
  await counts(11)
  await confirmAction(page, 'Update status')
  await counts(10)
  await shortcut.press('Enter')
  assert.equal(await view.getByRole('button', { name: /^View BUG-0002,/ }).count(), 0)
  await open(/^View SUG-0001,/, /^SUG-0001 · Garden markers/)
  await choose('Decision', 'Request clarification')
  await fill('Explanation for author', 'Which tree varieties?')
  await confirmAction(page, 'Save decision', false)
  await confirmAction(page, 'Save decision')
  await counts(9)
  await shortcut.press('Enter')
  await open(/^View Article #1,/, /^Article #1/)
  await confirmAction(page, 'Publish article', false)
  await counts(9)
  await confirmAction(page, 'Publish article')
  await counts(8)
  await shortcut.press('Enter')
  await open(/^View UPD-0001, Scheduled/, /^UPD-0001 · Market day/)
  await confirmAction(page, 'Advance clock by 10 min', false)
  await confirmAction(page, 'Advance clock by 10 min')
  await shortcut.press('Enter')
  await open(/^View UPD-0001, Due now/, /^UPD-0001 · Market day/)
  await confirmAction(page, 'Simulate due publication', false)
  await confirmAction(page, 'Simulate due publication')
  await counts(7)
  await shortcut.press('Enter')
  await open(/^View GIVE-0001, Scheduled/, /^GIVE-0001 · Orchard fair/)
  await confirmAction(page, 'Cancel giveaway', false)
  await confirmAction(page, 'Cancel giveaway')
  await counts(6)
  await shortcut.press('Enter')
  assert.deepEqual(await view.locator('.ops-counts dd').allTextContents(), ['6', '1', '1', '1', '1', '1', '0', '1', '0', '0', '0'])
}

async function saveCommunitySession(page) {
  const progress = page.locator('#practice-backups summary')
  await progress.press('Enter')
  await controls(page).press('Save locally')
  const saved = await page.evaluate(() => {
    const key = Object.keys(localStorage).find(key => key.includes('cc-practice'))
    return localStorage.getItem(key)
  })
  await progress.press('Enter')
  assert.ok(saved && !saved.includes('Unsent map issue'))
  return saved
}

async function restoreCommunitySession(page, history) {
  const { visit, actor, view } = controls(page)
  await visit('workload')
  await actor('moderator')
  page.once('dialog', dialog => dialog.accept())
  await page.locator('#practice-file').setInputFiles({
    name: 'orchard.json', mimeType: 'application/json', buffer: Buffer.from(history),
  })
  await view.locator('[data-queue="urgentBugs"] button').waitFor()
}

export async function checkIntegratedOperations(browser) {
  const history = new Map()
  for (const enabled of [true, false]) {
    const dir = await mkdtemp(join(tmpdir(), 'cc-workspace-'))
    try {
      await updateFixture(dir, enabled)
      const modules = { knowledgeBase: enabled, bugs: enabled, suggestions: enabled, giveaways: enabled, updates: enabled }
      await writeFile(join(dir, 'config/extensions.json'), JSON.stringify({ version: 1, modules }))
      if (!enabled) {
        const path = join(dir, 'config/bot.json')
        const bot = JSON.parse(await readFile(path, 'utf8'))
        for (const id of ['tickets', 'moderation', 'events', 'polls']) bot.modules[id] = false
        await writeFile(path, JSON.stringify(bot))
      }
      offlineCommand(dir, 'designer/build', 0)
      const url = pathToFileURL(join(dir, '.local/designer.html')).href
      for (const width of [1366, 375]) {
        const page = await browser.newPage({ offline: true, serviceWorkers: 'block', viewport: { width, height: 812 } })
        const errors = []
        page.setDefaultTimeout(5000)
        page.on('pageerror', () => errors.push('Preview error'))
        page.on('request', request => { if (request.url() !== url) errors.push('Unexpected request') })
        try {
          await page.goto(url)
          if (enabled) {
            await startCommunitySession(page)
            history.set(width, await saveCommunitySession(page))
          } else await restoreCommunitySession(page, history.get(width))
          await checkMixedQueues(page, !enabled)
          if (enabled) await checkMixedDecisions(page)
          else assert.ok(await saveCommunitySession(page) === history.get(width), 'Read-only visits preserve history')
          assert.deepEqual(errors, [])
        } finally {
          await page.close()
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
}
