import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { offlineCommand, offlineProject } from './offline-project.ts'

function practiceControls(page) {
  const menu = page.locator('#menu')
  const visit = async id => {
    if (await menu.isVisible()) await menu.press('Enter')
    await page.locator('#navigation #' + id).press('Enter')
  }
  const actor = id => page.selectOption('#operator', id)
  const field = name => page.getByRole('textbox', { name, exact: true })
  const select = (name, value) => page.getByRole('combobox', { name, exact: true }).selectOption(value)
  const press = name => page.getByRole('button', { name, exact: true }).press('Enter')
  const confirm = async (name, expected, accept) => {
    const [question] = await Promise.all([
      page.waitForEvent('dialog').then(async dialog => {
        const prompt = dialog.message()
        if (accept && dialog.type() === 'confirm' && expected.test(prompt)) await dialog.accept()
        else await dialog.dismiss()
        assert.equal(dialog.type(), 'confirm')
        assert.match(prompt, expected)
        return prompt
      }),
      press(name),
    ])
    return question
  }
  const checkDecision = async (name, expected, afterCancel) => {
    // Include the hidden workspace, deadlines, case history and all draft fields.
    const state = () => page.locator('#practice').evaluate(root => ({
      text: root.textContent,
      fields: [...root.querySelectorAll('input, select, textarea')].map(control => control.value),
      selectedCase: root.querySelector('.case-list [aria-pressed=true]')?.textContent,
    }))
    const before = await state()
    const question = await confirm(name, expected, false)
    assert.deepEqual(await state(), before)
    const trigger = page.getByRole('button', { name, exact: true })
    assert.ok(await trigger.evaluate(el => el.matches(':enabled:focus-visible')))
    await afterCancel?.(question)
    assert.equal(await confirm(name, expected, true), question)
    assert.equal(await page.locator('#practice-error').textContent(), '')
  }
  const invalid = async (control, pattern) => {
    assert.ok(await control.evaluate(el => el === document.activeElement && el.matches(':focus-visible')))
    assert.equal(await control.getAttribute('aria-invalid'), 'true')
    assert.ok((await control.getAttribute('aria-describedby')).split(' ').includes('practice-field-error'))
    assert.match(await page.locator('#practice-field-error').innerText(), pattern)
    assert.equal(await page.locator('#practice-error').innerText(), '')
  }
  const focused = async expected => {
    const active = page.locator(':focus')
    assert.match(await active.innerText(), expected)
    assert.ok(await active.evaluate(element => {
      const bounds = element.getBoundingClientRect()
      return element.matches(':focus-visible') && getComputedStyle(element).outlineStyle !== 'none' &&
        bounds.bottom > 0 && bounds.top < innerHeight && bounds.width > 0
    }), 'The updated result should have visible keyboard focus')
  }
  const noPrompt = async name => {
    let prompted = false
    const dismiss = dialog => {
      prompted = true
      return dialog.dismiss()
    }
    page.on('dialog', dismiss)
    try { await press(name) }
    finally { page.off('dialog', dismiss) }
    assert.equal(prompted, false, name + ' should not prompt')
  }
  const exportSession = async () => {
    const [download] = await Promise.all([page.waitForEvent('download'), press('Export simulation')])
    try { return JSON.parse(await readFile(await download.path(), 'utf8')) }
    finally { await download.delete() }
  }
  return { visit, actor, field, select, press, confirm, checkDecision, invalid, focused, noPrompt, exportSession }
}

export async function checkDashboardPractice(page) {
  const { visit, actor, field, select, press, confirm, checkDecision, invalid, focused } = practiceControls(page)
  const advance = async (from, to) => {
    const prompt = new RegExp('shared clock from minute ' + from + ' to minute ' + to +
      '[\\s\\S]*cannot rewind[\\s\\S]*events.*polls.*giveaway.*timeouts.*updates', 'i')
    await checkDecision('Advance clock by ' + (to - from) + ' min', prompt)
    assert.equal(await page.locator('#practice-time').textContent(), 'Clock +' + to + ' min')
  }
  const cdp = await page.context().newCDPSession(page)
  const descriptions = async expected => {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree')
    for (const [label, pattern] of Object.entries(expected)) {
      const input = nodes.find(n => n.role?.value === 'textbox' && n.name?.value === label)
      assert.match(input?.description?.value ?? '', pattern, label)
    }
  }
  const subject = field('Subject')
  const message = field('Message')
  for (const width of [1366, 375]) {
    await page.setViewportSize({ width, height: 812 })
    if (width === 375) await page.reload()
    await visit('tickets')
    await actor('moderator')
    await subject.fill('Weekend harvest')
    await press('Open ticket')
    assert.ok(await page.locator('#practice-error').innerText())
    assert.equal(await subject.inputValue(), 'Weekend harvest')
    await message.fill('Fictional practice request')
    await visit('overview')
    await press('Edit JSON')
    await press('Update draft')
    await visit('tickets')
    assert.equal(await subject.inputValue(), 'Weekend harvest')
    await actor('player')
    assert.equal(await subject.inputValue(), '')
    assert.equal(await message.inputValue(), '')
    await subject.fill('Member draft')
    await actor('moderator')
    await visit('events')
    await field('Event title').fill('Orchard meetup')
    await press('Create event')
    await focused(/^Event #1\s+Orchard meetup$/)
    assert.equal(await field('Event title').inputValue(), '')
    await press('Join event')
    await focused(/^Leave event$/)
    await visit('moderation')
    await field('Reason').fill('Practice reminder')
    await press('Simulate action')
    await focused(/^#1 .*warning/i)
    assert.equal(await field('Reason').inputValue(), '')
    const moderation = page.locator('#moderation-view')
    await actor('tester')
    await select('Reported member', 'player')
    await press('Submit report')
    await invalid(field('Report details'), /^Enter report details/)
    await field('Report details').fill('<b>Repeated posts</b>')
    await actor('player')
    assert.equal(await field('Report details').inputValue(), '')
    await actor('tester')
    await press('Submit report')
    await focused(/Report sent/)
    assert.equal(await field('Report details').inputValue(), '')
    await press('Submit report')
    await invalid(page.getByRole('combobox', { name: 'Reported member' }), /eligible member/)
    assert.doesNotMatch(await moderation.innerText(), /Report sent/)
    await actor('moderator')
    await select('Filter by member', 'player')
    await select('Status', 'open')
    await select('Action type', 'report')
    assert.equal(await moderation.locator('.ticket-row').count(), 1)
    assert.equal(await moderation.locator('li b').count(), 0)
    await press('Claim report')
    await focused(/^#2 .*report/)
    await descriptions({
      'Investigation note': /Only staff/,
      'Decision reason': /Members see reasons.*Keep reporter details private/,
      Reason: /member can read.*Keep reporter details private/,
    })
    await field('Investigation note').fill('Private note ' + 'x'.repeat(480))
    await press('Add note')
    assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth))
    await select('Resolution', 'timeout')
    const minutes = page.getByRole('spinbutton', { name: 'Timeout minutes' })
    await minutes.fill('0')
    await field('Investigation note').fill('Private note on resolution')
    await press('Resolve report')
    await invalid(minutes, /whole number/)
    await minutes.fill('10')
    await press('Resolve report')
    await invalid(field('Decision reason'), /reason/)
    await descriptions({ 'Decision reason': /Enter .*reason.*Keep reporter details private/ })
    assert.equal(await field('Investigation note').inputValue(), 'Private note on resolution')
    assert.equal(await moderation.locator('li').filter({ hasText: 'Private note on resolution' }).count(), 0)
    await field('Decision reason').fill('Repeated event announcements')
    assert.equal(await moderation.locator('[aria-invalid=true]').count(), 0)
    await descriptions({ 'Decision reason': /^Members see reasons/ })
    await checkDecision('Resolve report', /case #2 for player with a 10-minute timeout.*pending staff note/)
    await focused(/^#2 .*timeout/)
    assert.equal(await moderation.locator('li').filter({ hasText: 'Private note on resolution' }).count(), 1)
    await descriptions({ 'Revoke #2': /member can read.*Keep reporter details private/ })
    await actor('player')
    assert.doesNotMatch(await moderation.textContent(), /Repeated posts|Private note|tester|Case queue/)
    await press('Submit appeal for case #2')
    await invalid(field('Appeal reason #2'), /appeal reason/)
    await field('Appeal reason #2').fill('The event time changed')
    await press('Submit appeal for case #2')
    await focused(/^#2 .*appealed/)
    await actor('tester')
    assert.doesNotMatch(await moderation.textContent(), /event time changed|Repeated event announcements/)
    await actor('moderator')
    await select('Status', 'appealed')
    await select('Decision on appeal', 'overturned')
    await field('Review reason').fill('Schedule change confirmed')
    await checkDecision('Review appeal', /Overturn the timeout for player in case #2.*final/)
    await select('Filter by member', 'player')
    await select('Action type', 'timeout')
    await select('Status', 'active')
    assert.match(await moderation.innerText(), /No cases match/)
    await select('Status', 'revoked')
    assert.deepEqual(await moderation.locator('li strong').allTextContents(),
      ['reported', 'claimed', 'investigated', 'investigated', 'timeout', 'appealed', 'overturned'])
    await actor('player')
    assert.match(await moderation.innerText(), /Schedule change confirmed/)
    assert.doesNotMatch(await moderation.textContent(), /Repeated posts|Private note|Case queue/)
    assert.doesNotMatch((await moderation.locator('.case-row').allTextContents()).join(' '), /tester/i)
    await actor('moderator')
    await visit('tickets')
    assert.equal(await subject.inputValue(), 'Weekend harvest')
    assert.equal(await message.inputValue(), 'Fictional practice request')
    await press('Open ticket')
    await focused(/^#1 .*Weekend harvest/)
    const reply = field('Reply')
    await reply.fill('Unsent first reply')
    await press('New ticket')
    assert.equal(await subject.inputValue(), '')
    assert.equal(await message.inputValue(), '')
    await subject.fill('Second ticket')
    await message.fill('Separate request')
    await press('Open ticket')
    assert.equal(await reply.inputValue(), '')
    await page.locator('.ticket-row').filter({ hasText: 'Weekend harvest' }).press('Enter')
    assert.equal(await reply.inputValue(), 'Unsent first reply')
    await press('Send reply')
    assert.equal(await reply.inputValue(), '')
    await actor('player')
    assert.equal(await subject.inputValue(), 'Member draft')
    await actor('moderator')
    await page.locator('#practice-backups summary').click()
    if (width === 375) await confirm('Save locally', /Replace the previous browser save/, true)
    else await press('Save locally')
    assert.match(await page.locator('#practice-status').innerText(), /saved/)
    await page.reload()
    await visit('moderation')
    await actor('moderator')
    await page.locator('#practice-backups summary').click()
    await confirm('Resume saved', /Replace the current exercise/, true)
    await select('Status', 'revoked')
    assert.match(await moderation.innerText(), /Schedule change confirmed/)
    assert.match(await moderation.innerText(), /Private note on resolution/)

    await visit('polls')
    const createPoll = async question => {
      await field('Question').fill(question)
      await field('Options · one per line').fill('Forest\nCoast')
      await press('Create poll')
    }
    await createPoll('Which map?')
    await visit('moderation')
    await select('Member', 'player')
    await select('Action', 'timeout')
    await field('Reason').fill('Fictional timeout')
    await confirm('Simulate action', /10-minute timeout for player/, true)
    await field('Revoke #3').fill('Unsent reason')
    await advance(0, 10)
    assert.equal(await moderation.locator('.case-status').textContent(), 'expired')
    await visit('polls')
    assert.match(await page.locator('#polls-view').innerText(), /Closes in 20 min/)
    await advance(10, 30)
    assert.equal(await page.locator('#polls-view .activity-state').innerText(), 'Closed')
    await visit('events')
    assert.match(await page.locator('#events-view').innerText(), /Starts in 30 min/)
    await advance(30, 60)
    assert.equal(await page.locator('#events-view .activity-state').innerText(), 'Started')
    await field('Event title').fill('Garden tour')
    await press('Create event')
    await field('Event title').fill('Unsent next event')
    await checkDecision('Cancel event #2', /Cancel event #2 “Garden tour”/)
    assert.equal(await page.locator('[data-result="event-2"] .activity-state').innerText(), 'Cancelled')
    await visit('polls')
    await createPoll('Which trail?')
    await field('Question').fill('Unsent next poll')
    await checkDecision('Close poll #2', /Close poll #2 “Which trail\?”/)
    assert.equal(await page.locator('[data-result="poll-2"] .activity-state').innerText(), 'Closed')
    await visit('workload')
    assert.match(await page.locator('#workload-view').innerText(), /No upcoming events or open polls/)
  }
  await cdp.detach()
  await checkModerationSwitch(page.context().browser())

  await page.setViewportSize({ width: 320, height: 720 })
  await page.reload()
  await visit('moderation')
  await actor('moderator')
  await page.getByRole('combobox', { name: 'Member', exact: true }).selectOption('player')
  for (let i = 1; i <= 12; i++) {
    await field('Reason').fill('Reminder ' + i)
    await press('Simulate action')
  }
  const queue = page.locator('#moderation-view .case-list')
  await queue.locator('button').last().press('Enter')
  await focused(/^#1 .*warning/)
  assert.ok(await queue.evaluate(el => {
    const row = el.querySelector('[aria-pressed=true]')
    const selected = row.getBoundingClientRect()
    const list = el.getBoundingClientRect()
    return row.innerText.startsWith('#1 ') && selected.top >= list.top - 1 && selected.bottom <= list.bottom + 1
  }), 'The oldest case should remain visible within the queue')
  await press('Revoke')
  await invalid(field('Revoke #1'), /revocation/)
  await page.getByRole('combobox', { name: 'Status', exact: true }).selectOption('open')
  assert.equal(await queue.locator('button').count(), 0)
  assert.equal(await page.locator('#practice-field-error, #moderation-view [aria-invalid=true]').count(), 0)
  await actor('player')
  const appeals = page.getByRole('button', { name: /^Submit appeal for case #/ })
  assert.equal(new Set(await appeals.allInnerTexts()).size, 12)
  await press('Submit appeal for case #1')
  await invalid(field('Appeal reason #1'), /appeal reason/)

  for (const width of [1366, 320]) {
    await page.setViewportSize({ width, height: 812 })
    await page.reload()
    await visit('moderation')
    const panel = page.locator('#moderation-view .protection')
    assert.equal(await panel.count(), 0)
    await actor('moderator')
    const scenario = panel.getByRole('combobox', { name: 'Scenario' })
    const preview = () => press('Run preview')
    const review = panel.getByRole('button', { name: /^Create review case/ })
    const threshold = panel.getByRole('spinbutton', { name: 'Message flood Threshold' })
    await preview()
    await focused(/^Event timeline$/)
    assert.equal(await panel.locator('li.permitted').count(), 4)
    assert.match(await panel.locator('li.detected').innerText(), /5 in 10s/)
    await panel.locator('summary').press('Enter')
    await threshold.fill('0')
    assert.equal(await review.count(), 0)
    await preview()
    assert.ok(await threshold.evaluate(el => el === document.activeElement && !el.validity.valid))
    await threshold.fill('6')
    await preview()
    assert.match(await panel.getByRole('status').innerText(), /Default 1 → Your rules 0/)
    assert.equal(await panel.locator('li.permitted').count(), 5)
    assert.equal(await queue.locator('button').count(), 0)
    await press('Reset to defaults')
    await panel.getByRole('checkbox', { name: 'newcomer' }).check()
    await preview()
    assert.equal(await panel.locator('li.exempt').count(), 5)
    await press('Reset to defaults')
    await scenario.selectOption('joins')
    const joins = panel.getByRole('checkbox', { name: 'Distinct joins' })
    await joins.uncheck()
    await preview()
    assert.match(await panel.innerText(), /Distinct joins is disabled/)
    assert.doesNotMatch(await panel.innerText(), /Lower the distinct join threshold/)
    await joins.check()
    await preview()
    assert.match(await panel.innerText(), /Lower the distinct join threshold/)
    await panel.getByRole('spinbutton', { name: 'Distinct joins Threshold' }).fill('1')
    const hosts = panel.getByRole('textbox', { name: /^Blocked hostnames/ })
    await hosts.clear()
    await preview()
    const status = panel.getByRole('status')
    assert.match(await status.innerText(), /Your rules 3/)
    assert.equal(await review.count(), 3)
    const changes = await status.evaluateHandle(el => {
      let updates = 0
      const observer = new MutationObserver(records => { updates += records.length })
      observer.observe(el, { childList: true, characterData: true, subtree: true })
      return () => {
        observer.disconnect()
        return updates
      }
    })
    await hosts.pressSequentially('x')
    assert.equal(await panel.locator('.protection-results > *').count(), 0)
    assert.equal(await status.innerText(), 'Settings changed. Preview again to compare results.')
    await hosts.pressSequentially('.example')
    assert.equal(await hosts.inputValue(), 'x.example')
    assert.equal(await changes.evaluate(stop => stop()), 1)
    await changes.dispose()
    await preview()
    await focused(/^Event timeline$/)
    assert.match(await status.innerText(), /Your rules 3/)

    // Each synthetic join has its own participant choice and review action.
    const findings = panel.locator('li.detected')
    const times = ['0 seconds', '1 second', '2 seconds']
    assert.equal(await findings.count(), times.length)
    assert.equal(await findings.getByRole('combobox').count(), times.length)
    const participant = at => findings.nth(at).getByRole('combobox',
      { name: 'Participant to review at ' + times[at], exact: true })
    const create = at => findings.nth(at).getByRole('button',
      { name: 'Create review case for Distinct joins at ' + times[at], exact: true })
    for (const at of times.keys()) {
      assert.equal(await findings.nth(at).locator('.protection-line span').first().innerText(), '+' + at + 's')
      assert.equal(await participant(at).inputValue(), '')
      assert.ok(await create(at).isDisabled())
    }
    await participant(2).selectOption('player')
    assert.ok(await create(0).isDisabled())
    assert.ok(await create(1).isDisabled())
    assert.ok(await create(2).isEnabled())
    assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth))
    await create(2).press('Enter')
    await focused(/^#1 .*report/)
    assert.match(await queue.locator('[aria-pressed=true]').innerText(), /^#1 .*player.*report/i)
    assert.match(await queue.innerText(), /open · Unassigned/i)
    assert.match(await page.locator('.case-workspace').innerText(),
      /Server-wide join activity.*No individual fault established\. At \+2s .*\[Protection joins\/joins\/3\]/)

    await threshold.fill('1')
    await scenario.selectOption('normal')
    const flood = panel.getByRole('button', { name: 'Create review case for Message flood at 0 seconds' })
    await preview()
    await flood.press('Enter')
    await focused(/^#2 .*report/)
    await preview()
    await flood.press('Enter')
    await focused(/already has a review case/)
    await scenario.selectOption('links')
    assert.equal(await page.locator('#practice-error').innerText(), '')
    await preview()
    await flood.press('Enter')
    await focused(/^#3 .*report/)
    assert.equal(await queue.locator('button').count(), 3)
  }
}

async function checkDirectModeration(page) {
  const { field, select, press, checkDecision, invalid, focused, noPrompt, exportSession } = practiceControls(page)
  const view = page.locator('#moderation-view')
  const access = view.locator('.member-access')
  const minutes = view.getByRole('spinbutton', { name: 'Duration in minutes' })
  const history = view.locator('.case-row ol li strong')
  const fits = async () => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    for (const selector of ['main', '.case-workspace', '.case-workspace .practice-card']) {
      assert.ok(await page.locator(selector).evaluateAll(nodes =>
        nodes.length && nodes.every(el => el.scrollWidth <= el.clientWidth)), selector + ' fits the viewport')
    }
  }

  await select('Member', 'tester')
  await field('Reason').fill('Practice reminder')
  await noPrompt('Simulate action')
  await focused(/^#1 .*tester.*warning/)
  await select('Member', 'player')
  const initial = await access.innerText()
  assert.match(initial, /^Active .*post in [1-9]/)
  await select('Action', 'timeout')
  await minutes.fill('1.5')
  await noPrompt('Simulate action')
  await invalid(minutes, /whole number/)
  await minutes.fill('12')
  await field('Reason').fill('   ')
  await noPrompt('Simulate action')
  await invalid(field('Reason'), /a reason/)
  await field('Reason').fill('Repeated event posts')
  const warning = await exportSession()
  assert.equal(warning.actions.length, 1)
  await checkDecision('Simulate action', /12-minute timeout for player.*cannot post.*voice/, async question => {
    assert.doesNotMatch(question, /Repeated event posts/)
    assert.equal(await minutes.inputValue(), '12')
    assert.equal(await field('Reason').inputValue(), 'Repeated event posts')
    assert.equal(await access.innerText(), initial)
    await fits()
    assert.deepEqual(await exportSession(), warning)
  })
  await focused(/^#2 .*player.*timeout.*12 min/)
  assert.deepEqual(await history.allTextContents(), ['timeout'])
  const muted = await access.innerText()
  assert.match(muted, /^Timed out .*post in 0 channels and join 0 voice rooms/)
  const active = await exportSession()
  assert.equal(active.actions.length, 2)

  await noPrompt('Revoke')
  await invalid(field('Revoke #2'), /reason for revocation/)
  await field('Revoke #2').fill('Review complete')
  await checkDecision('Revoke', /Revoke the timeout for player in case #2.*end immediately.*case history/, async question => {
    assert.doesNotMatch(question, /Review complete/)
    assert.equal(await field('Revoke #2').inputValue(), 'Review complete')
    assert.equal(await access.innerText(), muted)
    await fits()
    assert.deepEqual(await exportSession(), active)
  })
  await focused(/^#2 .*player.*timeout/)
  assert.equal(await access.innerText(), initial)
  assert.deepEqual(await history.allTextContents(), ['timeout', 'revoked'])
  assert.equal((await exportSession()).actions.length, 3)
  await view.locator('.case-list button').filter({ hasText: '#1' }).press('Enter')
  await field('Revoke #1').fill('Reminder corrected')
  await checkDecision('Revoke', /Revoke the warning for tester in case #1.*marked as revoked/)
  assert.deepEqual(await history.allTextContents(), ['warning', 'revoked'])
  assert.equal((await exportSession()).actions.length, 4)
  await fits()
  return active
}

async function checkServerChange(page) {
  const { visit, actor, field, select, press, confirm, noPrompt, exportSession } = practiceControls(page)
  const json = field('Server configuration')
  const operator = page.locator('#operator')
  const queue = page.locator('.case-list button')
  const stored = () => page.evaluate(() =>
    localStorage.getItem(JSON.stringify(['cc-practice', location.pathname, 'Orchard Club'])))
  const warning = /discard the current exercise and unsent drafts.*Export simulation.*excludes unfinished fields/s
  const edit = async name => {
    await visit('overview')
    await press('Edit JSON')
    const layout = JSON.parse(await json.inputValue())
    layout.server.name = name
    const proposed = JSON.stringify(layout)
    await json.fill(proposed)
    return proposed
  }
  const cancelSwitch = async () => {
    const proposed = await edit('Orchard Market')
    await confirm('Update draft', warning, false)
    assert.equal(await json.inputValue(), proposed)
    assert.ok(await page.locator('#save').evaluate(el => el === document.activeElement))
    await press('Cancel')
    assert.equal(await page.locator('#server').textContent(), 'Orchard Club')
    await visit('moderation')
    assert.equal(await operator.inputValue(), 'moderator')
  }

  await page.reload()
  await visit('moderation')
  await actor('moderator')
  const protection = page.locator('#moderation-view .protection')
  await protection.locator('summary').press('Enter')
  const threshold = protection.getByRole('spinbutton', { name: 'Message flood Threshold' })
  await threshold.fill('8')
  await cancelSwitch()
  assert.equal(await threshold.inputValue(), '8')
  await press('Reset to defaults')
  await field('Reason').fill('Unsubmitted reminder')
  await cancelSwitch()
  assert.equal(await field('Reason').inputValue(), 'Unsubmitted reminder')
  await select('Member', 'tester')
  await noPrompt('Simulate action')
  await page.locator('#practice-backups summary').press('Enter')
  if (await stored()) await confirm('Save locally', /Replace the previous browser save/, true)
  else await press('Save locally')
  const previous = await stored()
  assert.equal(JSON.parse(previous).actions.length, 1)

  await select('Member', 'player')
  await field('Reason').fill('Second reminder')
  await noPrompt('Simulate action')
  await queue.filter({ hasText: '#1' }).press('Enter')
  await field('Revoke #1').fill('Pending staff review')
  const current = await exportSession()
  assert.equal(current.actions.length, 2)
  assert.doesNotMatch(JSON.stringify(current), /Pending staff review/)
  await edit('Orchard Club')
  await noPrompt('Update draft')
  await cancelSwitch()
  assert.equal(await queue.count(), 2)
  assert.match(await page.locator('.case-list [aria-pressed=true]').innerText(), /^#1 .*tester/)
  assert.equal(await field('Revoke #1').inputValue(), 'Pending staff review')
  assert.deepEqual(await exportSession(), current)
  assert.equal(await stored(), previous)

  await edit('Orchard Market')
  await confirm('Update draft', warning, true)
  assert.equal(await page.locator('#server').textContent(), 'Orchard Market')
  await visit('moderation')
  assert.equal(await operator.inputValue(), 'player')
  await actor('moderator')
  assert.equal(await queue.count(), 0)
  assert.equal(await stored(), previous)
  await field('Reason').fill('Keep this draft')
  await visit('overview')
  await confirm('Reset draft', warning, false)
  await visit('moderation')
  assert.equal(await field('Reason').inputValue(), 'Keep this draft')
  await field('Reason').clear()
  await edit('Orchard Club')
  await noPrompt('Update draft')
  await visit('moderation')
  await actor('moderator')
  await page.locator('#practice-backups summary').press('Enter')
  await confirm('Resume saved', /Replace the current exercise with 1 action at/, true)
  assert.equal(await queue.count(), 1)
  assert.match(await queue.innerText(), /^#1 .*tester/)
  assert.equal(await field('Revoke #1').inputValue(), '')
  assert.deepEqual(await exportSession(), JSON.parse(previous))
  assert.equal(await stored(), previous)
}

// Reopen the same active timeout with moderation disabled in a separate synthetic build.
async function checkModerationSwitch(browser) {
  const dir = await mkdtemp(join(tmpdir(), 'cc-moderation-'))
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  const errors = []
  page.on('pageerror', () => errors.push('Preview error'))
  page.on('request', request => { if (!request.url().startsWith('file:')) errors.push('Unexpected request') })
  page.setDefaultTimeout(5000)
  try {
    const project = offlineProject(dir)
    const url = pathToFileURL(join(dir, '.local/designer.html')).href
    const history = new Map()
    const { visit, actor, select, field } = practiceControls(page)
    for (const enabled of [true, false]) {
      project.switches(enabled)
      offlineCommand(dir, 'designer/build', 0)
      for (const width of [1366, 375]) {
        await page.setViewportSize({ width, height: 812 })
        await page.goto(url)
        await visit('moderation')
        await actor('moderator')
        await page.locator('#practice-backups summary').press('Enter')
        if (enabled) {
          history.set(width, await checkDirectModeration(page))
          await checkServerChange(page)
          continue
        }
        page.once('dialog', dialog => dialog.accept())
        await page.locator('#practice-file').setInputFiles({
          name: 'simulation.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(history.get(width))),
        })
        await field('Revoke #2').waitFor()
        await select('Member', 'player')
        assert.match(await page.locator('.member-access').innerText(), /^Timed out/)
        assert.ok(await field('Revoke #2').isDisabled())
        assert.ok(await field('Reason').isDisabled())
        for (const name of ['Simulate action', 'Revoke']) {
          assert.ok(await page.getByRole('button', { name, exact: true }).isDisabled())
        }
        assert.ok(await page.getByRole('button', { name: 'Advance clock by 12 min' }).isEnabled())
      }
    }
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
    await rm(dir, { recursive: true, force: true })
  }
}
