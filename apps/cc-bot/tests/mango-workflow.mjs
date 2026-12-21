// Optional offline integration check with the actual built Mango plugin.
// Pass a trusted plugin directory as the sole argument.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { botCommand } from '../src/bot.ts'
import { offlineCommand, offlineProject } from './offline-project.ts'
import { checkDashboardPractice } from './dashboard-practice.mjs'
import { confirmAction, checkIntegratedOperations, checkOperations, checkRepeatedActivities, checkWorkspaceDecisions } from './dashboard-operations.mjs'
import { createRequire } from 'node:module'
import { resolve, join } from 'node:path'
import { after, test } from 'node:test'
import { accessFor, compare, parseConfig, serialize, simulate } from '@reaperdxni/discord-core'

const folder = process.argv[2]
assert.ok(folder, 'Pass the local discord-server-designer plugin directory.')
const root = resolve(folder)
const manifest = JSON.parse(await readFile(join(root, 'mango-plugin.json'), 'utf8'))
assert.equal(manifest.id, 'discord-server-designer')
const { chromium, expect } = createRequire(join(root, 'package.json'))('@playwright/test')
// The dashboard workflows share only the built file. Each opens a fresh browser.
const projectDir = await mkdtemp(join(tmpdir(), 'cc-browser-'))
after(() => rm(projectDir, { recursive: true, force: true }))
offlineProject(projectDir).switches(true)
offlineCommand(projectDir, 'designer/build', 0)
const preview = pathToFileURL(join(projectDir, '.local/designer.html'))
const fixture = parseConfig(JSON.stringify({
  roles: ['Host', 'Visitor'],
  categories: [
    { name: 'Public', access: 'standard', text: ['general', 'help'], voice: ['Lounge'] },
    { name: 'Backstage', access: 'private', roles: ['Host'], text: ['planning'] },
  ],
}), 'Workshop')

async function mountPlugin(page, linked) {
  // Use only an in-memory copy. The plugin cannot select any real path.
  await page.route('http://localhost/', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><main style="height:100vh"></main>',
  }))
  await page.goto('http://localhost/')
  await page.addStyleTag({ path: join(root, 'styles.css') })
  await page.addScriptTag({ path: join(root, 'node_modules/vue/dist/vue.runtime.global.prod.js') })
  await page.evaluate(async ({ source, text, linked }) => {
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
    const plugin = await import(url)
    URL.revokeObjectURL(url)
    const registry = { register() {} }
    const server = '/demo/config/server.json'
    const bot = '/demo/config/bot.json'
    window.moduleWrites = []
    let tab
    let changed
    window.workspaceFile = text
    plugin.activate({
      vue: window.Vue,
      onBeforeClose() {},
      commands: registry,
      chat: { slashCommands: registry },
      ui: { tabs: { register(view) { tab = view } }, navItems: registry },
      workspace: { activeProject: () => '/demo' },
      storage: { get() {}, set() {} },
      data: { async list() { return [] }, async write([op]) { return [{ rev: op.expectedRev + 1 }] } },
      git: { async refresh() {} },
      files: {
        onChange(fn) { changed = fn; return { dispose() { changed = undefined } } },
        async list(path) {
          if (linked && path === '/demo')
            return [{ name: 'config', isDir: true }, { name: 'discord-designer.json', isDir: false }]
          if (linked && path === '/demo/config')
            return Object.keys(linked).filter(name => name.startsWith(path + '/'))
              .map(name => ({ name: name.slice(path.length + 1), isDir: false }))
          if (path === '/demo') return [{ name: 'config', isDir: true }]
          if (path === '/demo/config') return [{ name: 'server.json', isDir: false }]
          throw Error('Unexpected directory.')
        },
        async read(path) {
          if (linked && Object.hasOwn(linked, path)) return linked[path]
          if (!linked && path === server) return window.workspaceFile
          throw Error('Unexpected workspace path.')
        },
        async write(path, value) {
          if (linked && path === bot) {
            linked[path] = value
            window.moduleWrites.push(value)
          } else if (!linked && path === server) window.workspaceFile = value
          else throw Error('Unexpected workspace write.')
          changed('/demo')
        },
      },
    })
    window.replaceFromBot = value => { window.workspaceFile = value; changed('/demo') }
    window.Vue.createApp(tab.view.component, { ctx: { projectPath: '/demo' } }).mount('main')
  }, { source: await readFile(join(root, 'main.js'), 'utf8'), text: serialize(fixture), linked })
}

test('Mango workspace edit → bot simulation → CC preview export → Mango refresh', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  const errors = []
  const page = await context.newPage()
  context.setDefaultTimeout(5000)
  context.on('weberror', event => errors.push(event.error().message))
  await mountPlugin(page)
  const click = name => page.getByRole('button', { name, exact: true }).click()
  const workspace = page.locator('.workspace-trigger')
  await workspace.click()
  await click('config')
  await click('server.json')
  await expect(workspace).toHaveText('Linked')
  await click('Roles')
  await click('Host')
  const role = page.getByLabel('Role name')
  await role.fill('Organizer')
  await role.press('Enter')
  await page.getByTitle('Move down').click()
  await page.getByTitle('Undo').click()
  await expect(page.locator('.rowname').first()).toHaveText('Organizer')
  await page.getByTitle('Redo').click()
  await expect(page.locator('.rowname').first()).toHaveText('Visitor')
  await click(await page.getByRole('button', { name: 'Server design', exact: true }).count() ? 'Server design' : 'Structure')
  await page.locator('.rowname').filter({ hasText: 'general' }).click()
  const channel = page.getByLabel('Channel name')
  await channel.fill('coordination')
  await channel.press('Enter')
  await page.getByRole('combobox', { name: 'Category' }).selectOption({ label: 'Backstage' })
  await expect(workspace).toHaveText('Review changes')
  await workspace.click()
  assert.equal(await page.evaluate(() => window.workspaceFile), serialize(fixture))
  await click('Save reviewed changes')
  await expect(workspace).toHaveText('Linked')
  await page.keyboard.press('Escape')

  const saved = await page.evaluate(() => window.workspaceFile)
  const draft = parseConfig(saved)
  const expected = structuredClone(fixture)
  expected.roles[0].name = 'Organizer'
  expected.roles.reverse()
  const moved = expected.categories[0].channels.shift()
  moved.name = 'coordination'
  expected.categories[1].channels.push(moved)
  assert.deepEqual(draft, expected)
  assert.equal(serialize(draft), saved)
  const { state } = await simulate(draft)
  assert.equal(compare(draft, state).count, 0)
  const target = state.channels.find(c => c.resourceId === moved.id)
  const organizer = state.roles.find(r => r.resourceId === fixture.roles[0].id)
  assert.equal(accessFor(state, target, []), 'Hidden')
  assert.equal(accessFor(state, target, [organizer.id]), 'Post')

  const cc = await context.newPage()
  const requests = []
  cc.on('request', request => requests.push(request.url()))
  await cc.goto(preview.href)
  await cc.setViewportSize({ width: 390, height: 800 })
  await expect(cc.locator('.overview-module')).toHaveCount(6)
  assert.equal(await cc.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await cc.setViewportSize({ width: 1280, height: 850 })
  await cc.locator('#edit').click()
  await cc.locator('#fields textarea').fill('{')
  await cc.locator('#save').click()
  await expect(cc.locator('#error')).toContainText('Invalid JSON')
  await cc.locator('#fields textarea').fill(saved)
  await cc.locator('#save').click()
  await cc.locator('#editor').waitFor({ state: 'hidden' })
  // The new layout has different IDs. Never fall back to a channel with a familiar name.
  await cc.locator('#welcome').click()
  await expect(cc.locator('#export-welcome')).toBeDisabled()
  await expect(cc.locator('#content')).toBeEmpty()
  const help = draft.categories[0].channels[0]
  await cc.locator('#destination').selectOption(help.id)
  await cc.locator('#member-name').fill('Test @everyone')
  await cc.locator('#template').fill('Hi {member}! Read ')
  await cc.locator('#channel-token').selectOption(help.id)
  await expect(cc.locator('#content')).toHaveText('Hi Test ＠everyone! Read #' + help.name)
  await cc.locator('#verification').click()
  await cc.locator('#include-verification').check()
  await expect(cc.locator('#export-verification')).toBeDisabled()
  await cc.locator('#rules-channel').selectOption(help.id)
  await expect(cc.locator('#member-role option').filter({ hasText: /^Visitor$/ })).toHaveCount(1)
  await expect(cc.locator('#member-role')).not.toContainText('Organizer')
  await cc.locator('#member-role').selectOption(draft.roles[0].id)
  // The replacement layout has no matching permission fixture.
  await expect(cc.locator('#verify-state')).toHaveText('Permission check unavailable')
  await expect(cc.locator('#accept-rules')).toBeDisabled()
  await cc.locator('#account').selectOption('bot')
  await expect(cc.locator('#accept-rules')).toBeDisabled()
  await expect(cc.locator('#verify-result')).toHaveText('No role assigned.')
  await cc.setViewportSize({ width: 375, height: 780 })
  assert.ok(await cc.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth))
  await cc.setViewportSize({ width: 1280, height: 850 })
  await cc.locator('#welcome').click()
  const downloadWelcome = cc.waitForEvent('download')
  await cc.locator('#export-welcome').click()
  const welcome = await downloadWelcome
  assert.equal(welcome.suggestedFilename(), 'community.json')
  assert.deepEqual(JSON.parse(await readFile(await welcome.path(), 'utf8')), {
    version: 1, verification: { rulesChannelId: help.id, roleId: draft.roles[0].id },
    welcome: { channelId: help.id, template: 'Hi {member}! Read {channel:' + help.id + '}' },
  })
  await cc.locator('#verification').click()
  await cc.locator('#include-verification').uncheck()
  await expect(cc.locator('#verify-state')).toHaveText('Verification rule required')
  await expect(cc.locator('#export-verification')).toBeDisabled()
  await cc.locator('#include-verification').check()
  await cc.locator('#welcome').click()
  await cc.locator('#template').fill('{channel:' + moved.id + '}')
  await expect(cc.locator('#welcome-error')).toContainText('public')
  await expect(cc.locator('#content')).toBeEmpty()
  await expect(cc.locator('#export-welcome')).toBeDisabled()
  await cc.locator('#access').click()
  await cc.locator('#role').selectOption({ label: 'Visitor' })
  await expect(cc.locator('#tree')).not.toContainText('coordination')
  // A role taking a previous label must not inherit that role's view.
  expected.roles[0].name = 'Guest'
  expected.roles[1].name = 'Visitor'
  await cc.locator('#edit').click()
  await cc.locator('#fields textarea').fill(serialize(expected))
  await cc.locator('#save').click()
  await cc.locator('#verification').click()
  await expect(cc.locator('#member-role option:checked')).toHaveText('Guest')
  await expect(cc.locator('#export-verification')).toBeDisabled()
  await cc.locator('#access').click()
  await expect(cc.locator('#role option:checked')).toHaveText('Guest')
  await expect(cc.locator('#tree')).not.toContainText('coordination')
  await cc.locator('#role').selectOption({ label: 'Visitor' })
  await expect(cc.locator('#tree')).toContainText('coordination')
  await cc.locator('#tree button').filter({ hasText: 'Backstage' }).click()
  await cc.getByLabel('Category name').fill('Organizers')
  await cc.locator('#save').click()
  const pending = cc.waitForEvent('download')
  await cc.locator('#export').click()
  const download = await pending
  const exported = await readFile(await download.path(), 'utf8')
  expected.categories[1].name = 'Organizers'
  assert.deepEqual(parseConfig(exported), expected)
  await cc.locator('#diff').click()
  await expect(cc.locator('#lines')).toContainText('Organizers')
  cc.once('dialog', dialog => dialog.accept())
  await cc.locator('#reset').click()
  await expect(cc.locator('#count')).toHaveText('0')
  await cc.locator('#edit').click()
  await cc.locator('#fields textarea').fill(exported)
  await cc.locator('#save').click()
  await expect(cc.locator('#role option:checked')).toHaveText('@everyone')
  await expect(cc.locator('#tree')).not.toContainText('Organizers')
  await cc.locator('#role').selectOption({ label: 'Visitor' })
  await expect(cc.locator('#tree')).toContainText('Organizers')
  await cc.locator('#add').click()
  await cc.getByLabel('Category name').fill('Volunteers')
  await cc.getByRole('combobox', { name: 'Access' }).selectOption('private')
  await cc.getByRole('checkbox', { name: 'Guest' }).check()
  await cc.getByLabel('Channel name').fill('   ')
  await cc.locator('#save').click()
  await expect(cc.locator('#error')).not.toBeEmpty()
  await cc.getByLabel('Channel name').fill('registration')
  await cc.locator('#save').click()
  await cc.locator('#editor').waitFor({ state: 'hidden' })
  await expect(cc.locator('#tree')).not.toContainText('Volunteers')
  await cc.locator('#role').selectOption({ label: 'Guest' })
  await expect(cc.locator('#tree')).toContainText('Volunteers')
  assert.deepEqual(requests, [preview.href])
  await cc.close()
  await page.bringToFront()
  await page.evaluate(value => window.replaceFromBot(value), exported)
  await expect(page.locator('.group-title').last()).toContainText('Organizers')
  await expect(workspace).toHaveText('Linked')
  assert.deepEqual(errors, [])
})

test('dashboard keyboard navigation preserves drafts and links to the affected views offline', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  page.setDefaultTimeout(5000)
  const requests = []
  const errors = []
  page.on('request', request => requests.push(request.url()))
  page.on('pageerror', error => errors.push(error.message))
  const menu = page.getByRole('button', { name: 'Open menu' })
  const overview = page.locator('#overview-view')
  const heading = page.locator('#page-title')
  const visit = async id => {
    if (await menu.isVisible()) await menu.press('Enter')
    await page.locator('#navigation #' + id).press('Enter')
    await expect(heading).toBeFocused()
    await expect(page.locator('#drawer')).toBeHidden()
    assert.ok(await page.locator('main').evaluate(el =>
      el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth))
  }
  await page.goto(preview.href)
  await expect(heading).toHaveText('Overview')
  await expect(overview.locator('.overview-module')).toHaveCount(6)
  await expect(overview.locator('.overview-summary')).toContainText('6 / 6 ready')
  await expect(page.getByRole('button', { name: 'Playtesting' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Edit JSON' }).press('Enter')
  const field = page.getByLabel('Server configuration')
  const layout = JSON.parse(await field.inputValue())
  layout.categories[0].name = 'Garden gates'
  await field.fill(JSON.stringify(layout))
  await page.getByRole('button', { name: 'Update draft' }).press('Enter')
  await expect(overview.locator('.overview-summary')).toContainText('1 pending change')
  await overview.getByRole('button', { name: 'Draft changes' }).press('Enter')
  await expect(page.locator('#lines')).toContainText('Garden gates')
  await visit('overview')
  await overview.locator('.overview-module').filter({ hasText: 'Tickets' }).press('Enter')
  const subject = page.getByRole('textbox', { name: 'Subject' })
  await subject.fill('Weekend harvest')
  await page.setViewportSize({ width: 375, height: 812 })
  await menu.press('Enter')
  await page.keyboard.press('Escape')
  await expect(menu).toBeFocused()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await expect(page.locator('#overview')).toBeFocused()
  assert.ok(await page.locator('#overview').evaluate(button =>
    button.matches(':focus-visible') && getComputedStyle(button).outlineStyle !== 'none'))
  await page.keyboard.press('Enter')
  for (const id of ['access', 'diff', 'scenario', 'welcome', 'verification', 'moderation', 'polls', 'events',
    'tickets']) await visit(id)
  await expect(subject).toHaveValue('Weekend harvest')
  await visit('overview')
  await expect(overview.locator('.overview-change')).toContainText('Garden gates')
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Reset draft' }).press('Enter')
  await expect(overview.locator('.overview-summary')).toContainText('No pending changes')
  await visit('welcome')
  await page.fill('#template', 'Hello from the garden!')
  await visit('verification')
  await page.uncheck('#include-verification')
  await visit('overview')
  await expect(overview.locator('.overview-summary')).toContainText('2 pending changes')
  await expect(overview).not.toContainText('Hello from the garden!')
  await expect(overview).toContainText('Export blocked. Select “Include verification”')
  await expect(overview).not.toContainText('Open an edited view to export')
  await overview.locator('.overview-links').getByRole('button', { name: 'Verification' }).press('Enter')
  await expect(page.locator('#include-verification')).toBeFocused()
  await expect(page.locator('#export-verification')).toBeDisabled()
  await page.keyboard.press('Space')
  await visit('overview')
  await expect(overview).toContainText('Open an edited view to export')
  await overview.locator('.overview-links').getByRole('button', { name: 'Welcome' }).press('Enter')
  await expect(page.locator('#template')).toHaveValue('Hello from the garden!')
  await page.fill('#template', 'Invalid {unknown}')
  await visit('overview')
  await expect(overview).toContainText('Export blocked.')
  await overview.locator('.overview-links').getByRole('button', { name: 'Welcome' }).press('Enter')
  await expect(page.locator('#template')).toBeFocused()
  page.once('dialog', dialog => dialog.accept())
  await page.locator('#restore-welcome').press('Enter')
  await expect(page.locator('#template')).toBeFocused()
  await expect(page.locator('#export-welcome')).toBeEnabled()
  assert.deepEqual(requests, [preview.href])
  assert.deepEqual(errors, [])
})

test('community actions preserve private drafts and move keyboard focus to the result', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => { if (request.url() !== preview.href) errors.push('Unexpected request') })
  await page.goto(preview.href)
  await checkDashboardPractice(page)
  await page.reload()
  await checkOperations(page)
  assert.deepEqual(errors, [])
})

test('staff decisions expose inline errors, task updates and distinct activity targets', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block', hasTouch: true })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => { if (request.url() !== preview.href) errors.push('Unexpected request') })
  await page.goto(preview.href)
  await checkWorkspaceDecisions(page, checkStatus)
  await page.reload()
  await checkRepeatedActivities(page)
  assert.deepEqual(errors, [])
})

test('dashboard keeps keyboard focus through resizing, removing channels and saving categories', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const press = key => page.keyboard.press(key)
  const focus = async selector => {
    const target = page.locator(selector)
    await expect(target).toBeFocused()
    await expect(target).toBeInViewport()
    assert.ok(await target.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none'))
  }
  const small = { width: 375, height: 667 }
  const desktop = { width: 1280, height: 900 }
  await page.setViewportSize(small)
  await page.goto(preview.href + '#access')
  await page.locator('#menu').press('Enter')
  await focus('#close-menu')
  await press('Escape')
  await focus('#menu')
  await page.setViewportSize(desktop)
  await focus('#access')
  await page.setViewportSize(small)
  await focus('#menu')

  await page.locator('#edit').press('Enter')
  const json = page.locator('#fields textarea')
  const layout = JSON.parse(await json.inputValue())
  layout.roles[0].name = 'R'.repeat(90)
  await json.fill(JSON.stringify(layout))
  await page.locator('#save').press('Enter')
  await expect(page.locator('#editor')).toBeHidden()
  await page.locator('#tree button').first().press('Enter')
  await page.getByRole('combobox', { name: 'Access', exact: true }).selectOption('private')
  await expect(page.locator('fieldset')).toContainText('R'.repeat(90))
  assert.ok(await page.locator('#editor').evaluate(el => el.scrollWidth <= el.clientWidth))
  await page.locator('.channel-row input').first().fill('fresh-name')
  await press('Tab')
  await expect(page.locator(':focus')).toHaveAccessibleName(/Remove channel 1 .*fresh-name/)
  await press('Enter')
  await focus('.channel-row input')
  await press('Tab')
  await expect(page.locator(':focus')).toHaveAccessibleName(/Remove channel 1 .*rules/)
  await press('Enter')
  await expect(page.getByRole('button', { name: '+ Add channel' })).toBeFocused()
  await press('Escape')

  for (const viewport of [small, desktop]) {
    await page.setViewportSize(viewport)
    for (const source of ['tree', 'matrix']) {
      const target = '#' + source + ' button[data-category="0"]'
      await page.locator(target).press('Enter')
      const name = source + '-' + viewport.width
      await page.getByLabel('Category name').fill(name)
      for (let i = 0; i < 15 && !(await page.locator('#save:focus').count()); i++) await press('Tab')
      await focus('#save')
      await press('Enter')
      await expect(page.locator(target)).toContainText(name)
      await focus(target)
      await press('Tab')
      await focus('#' + source + ' button[data-category="1"]')
    }
  }
  assert.deepEqual(errors, [])
})

test('CC snapshot export, rehearsal, blocked imports and recovery all stay offline', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  page.setDefaultTimeout(5000)
  const requests = []
  const errors = []
  page.on('request', request => requests.push(request.url()))
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(preview.href)
  await page.click('#scenario')
  await expect(page.locator('#plan-count')).toHaveText('No managed changes')
  await page.click('#edit')
  await page.fill('#fields textarea', serialize(fixture))
  await page.click('#save')
  const download = page.waitForEvent('download')
  await page.click('#save-snapshot')
  const snapshot = JSON.parse(await readFile(await (await download).path(), 'utf8'))
  const load = data => page.setInputFiles('#snapshot-file', {
    name: 'test.snapshot.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
  })
  await load(snapshot)
  await expect(page.locator('#plan-count')).toHaveText('No managed changes')
  await page.locator('#tree button').first().click()
  await page.getByLabel('Channel name').first().fill('lobby')
  await page.click('#save')
  await expect(page.locator('#operations summary')).toContainText('lobby')
  await page.click('#operations summary')
  await expect(page.locator('#operations pre').first()).toContainText('general')
  await page.click('#rehearse')
  await expect(page.locator('#plan-status')).toContainText('0 changes remaining')
  delete snapshot.state.roles[0].resourceId
  await load(snapshot)
  await expect(page.locator('#plan-count')).toContainText('1 blocked')
  await expect(page.locator('#rehearse')).toBeDisabled()
  await expect(page.locator('#operations')).toContainText('1 preserved')
  await page.setViewportSize({ width: 375, height: 760 })
  assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth))
  await load({ version: 2 })
  await expect(page.locator('#plan-status')).toContainText('Expected a version 1 offline snapshot')
  await expect(page.locator('#operations')).toBeEmpty()
  await expect(page.locator('#rehearse')).toBeDisabled()
  await page.locator('#restore-snapshot').press('Enter')
  await expect(page.locator('#load-snapshot')).toBeFocused()
  await expect(page.locator('#source-name')).toHaveText('Bundled server')
  await expect(page.locator('#plan-status')).not.toContainText('Expected a version')
  assert.deepEqual(requests, [preview.href])
  assert.deepEqual(errors, [])
})

test('CC ticket visibility, moderation, expiry and transcript remain local', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  page.setDefaultTimeout(5000)
  const requests = []
  const errors = []
  page.on('request', request => requests.push(request.url()))
  page.on('pageerror', error => errors.push(error.message))
  const click = name => page.getByRole('button', { name, exact: true }).click()
  const actor = id => page.selectOption('#operator', id)
  const field = name => page.getByRole('textbox', { name, exact: true })
  await page.goto(preview.href + '#tickets')
  await actor('player')
  await field('Subject').fill('Missing event')
  await field('Message').fill('<b>Is the event running?</b>')
  await click('Open ticket')
  await expect(page.locator('.ticket-log')).toContainText('<b>Is the event running?</b>')
  await expect(page.locator('.ticket-log b')).toHaveCount(0)
  await actor('tester')
  await expect(page.locator('#tickets-view')).not.toContainText('Missing event')
  await click('Moderation')
  await expect(page.locator('#moderation-view')).toContainText('Report a member')
  await expect(page.locator('#moderation-view')).not.toContainText('Case queue')
  await actor('moderator')
  await click('Tickets')
  await click('Claim ticket')
  await field('Reply').fill('The event starts tomorrow.')
  await click('Send reply')
  await click('Moderation')
  const target = page.getByRole('combobox', { name: 'Member', exact: true })
  await target.selectOption('player')
  await field('Reason').fill('Practice warning')
  await click('Simulate action')
  await click('Revoke')
  await expect(page.locator('#practice-field-error')).toContainText('reason')
  await expect(field('Revoke #1')).toBeFocused()
  await field('Revoke #1').fill('Resolved')
  await confirmAction(page, 'Revoke', true, 'Revoke the warning for player in case #1')
  await expect(page.locator('.case-row')).toContainText('Resolved')
  await page.getByRole('combobox', { name: 'Action', exact: true }).selectOption('timeout')
  await field('Reason').fill('Practice timeout')
  await confirmAction(page, 'Simulate action', true, 'Simulate a 10-minute timeout for player')
  await expect(page.locator('.member-access')).toContainText('Timed out · Can post in 0 channels')
  await page.setViewportSize({ width: 375, height: 800 })
  assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth))
  await actor('player')
  await expect(page.locator('#moderation-view')).toContainText('Practice warning')
  await expect(page.locator('#moderation-view')).toContainText('Practice timeout')
  await expect(page.locator('#moderation-view')).not.toContainText('Case queue')
  await actor('tester')
  await expect(page.locator('#moderation-view')).not.toContainText('Practice warning')
  await expect(page.locator('#moderation-view')).not.toContainText('Practice timeout')
  await actor('player')
  await page.click('#menu')
  await click('Tickets')
  await expect(page.locator('.ticket-log')).toContainText('tomorrow')
  await expect(field('Reply')).toHaveCount(0)
  assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth))
  await actor('moderator')
  await page.click('#menu')
  await click('Moderation')
  await confirmAction(page, 'Advance clock by 10 min', true, 'Advance the shared clock from minute 0 to minute 10')
  await expect(page.locator('.member-access')).toContainText('Active')
  await page.click('#menu')
  await click('Tickets')
  await field('Resolution').fill('Answered')
  await click('Close ticket')
  await actor('player')
  const pending = page.waitForEvent('download')
  await click('Export transcript')
  const exportFile = await pending
  const { ticket, offline } = JSON.parse(await readFile(await exportFile.path(), 'utf8'))
  assert.equal(offline, true)
  assert.equal(ticket.closed, true)
  assert.deepEqual(ticket.history.map(entry => entry.type), ['open', 'claim', 'reply', 'close'])
  await actor('moderator')
  await click('Reopen')
  await expect(page.getByRole('button', { name: 'Claim ticket' })).toBeVisible()
  await page.reload()
  await expect(page.locator('#tickets-view')).toContainText('No tickets yet')
  assert.deepEqual(requests.map(url => url.split('#')[0]), [preview.href, preview.href])
  assert.deepEqual(errors, [])
})

test('community exercises share the clock, omit retired application controls', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  page.setDefaultTimeout(5000)
  const requests = []
  const errors = []
  page.on('request', request => requests.push(request.url()))
  page.on('pageerror', error => errors.push(error.message))
  const click = name => page.getByRole('button', { name, exact: true }).click()
  const actor = id => page.selectOption('#operator', id)
  const compact = async () => {
    await page.setViewportSize({ width: 375, height: 800 })
    assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth))
    await page.setViewportSize({ width: 1280, height: 900 })
  }
  await page.goto(preview.href + '#events')
  await actor('moderator')
  await page.getByLabel('Event title').fill('Forest weekend')
  await page.getByLabel('Places', { exact: true }).fill('1')
  await click('Create event')
  await actor('player')
  await click('Join event')
  await actor('tester')
  await click('Join waitlist')
  await expect(page.locator('#events-view')).toContainText('Waitlist #1')
  await actor('player')
  await click('Leave event')
  await actor('tester')
  await expect(page.locator('#events-view')).toContainText('Going')
  await actor('moderator')
  await expect(page.locator('#events-view')).toContainText('Going · tester')
  await compact()
  await click('Polls')
  await page.getByLabel('Question', { exact: true }).fill('Where should we play?')
  await page.getByLabel('Options · one per line').fill('Forest\nCoast')
  await click('Create poll')
  await actor('player')
  await page.locator('.vote').first().click()
  await page.locator('.vote').last().click()
  await expect(page.locator('#polls-view')).toContainText('1 vote')
  await expect(page.locator('.vote').last()).toContainText('100%')
  await compact()
  await actor('moderator')
  await click('Events')
  await confirmAction(page, 'Advance clock by 60 min', true, 'Advance the shared clock from minute 0 to minute 60')
  await click('Polls')
  await expect(page.locator('.vote').last()).toBeDisabled()
  await expect(page.locator('#playtesting, #playtesting-view')).toHaveCount(0)
  await page.reload()
  await expect(page.locator('#events-view')).toContainText('No events scheduled')
  assert.deepEqual(requests.map(url => url.split('#')[0]), [preview.href, preview.href])
  assert.deepEqual(errors, [])
})

test('staff can save, resume and transfer practice history while invalid files preserve the session', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const click = name => page.getByRole('button', { name, exact: true }).click()
  const actor = id => page.selectOption('#operator', id)
  const panel = page.locator('#practice-backups')
  await page.goto(preview.href + '#tickets')
  await actor('player')
  await expect(panel).toBeHidden()
  await page.getByLabel('Subject').fill('Lost character')
  await page.getByRole('textbox',{name:'Message',exact:true}).fill('Practice request')
  await click('Open ticket')
  await actor('moderator')
  await click('Claim ticket')
  const reply = page.getByRole('textbox', { name: 'Reply', exact: true })
  await reply.fill('Unsent sample reply')
  await panel.locator('summary').click()
  await click('Save locally')
  await expect(page.locator('#practice-status')).toContainText('saved')
  const download = page.waitForEvent('download')
  await click('Export simulation')
  const path = await (await download).path()
  assert.doesNotMatch(await readFile(path, 'utf8'), /Unsent sample reply/)
  await page.reload()
  await actor('moderator')
  await expect(page.locator('#tickets-view')).toContainText('No tickets yet')
  await panel.locator('summary').click()
  page.once('dialog', dialog => dialog.accept())
  await click('Resume saved')
  await expect(page.locator('.ticket-log')).toContainText('Practice request')
  await expect(reply).toHaveValue('')
  await reply.fill('New session draft')
  await expect(page.getByRole('button',{name:'Release',exact:true})).toBeVisible()
  await page.locator('#practice-file').setInputFiles({ name: 'broken.json', mimeType:'application/json', buffer:Buffer.from('{}') })
  await expect(page.locator('#practice-error')).toContainText('Invalid offline')
  await expect(page.locator('.ticket-log')).toContainText('Practice request')
  await expect(reply).toHaveValue('New session draft')
  await click('Release')
  await expect(page.getByRole('button',{name:'Claim ticket'})).toBeVisible()
  page.once('dialog', dialog => dialog.accept())
  await page.locator('#practice-file').setInputFiles(path)
  await expect(page.getByRole('button',{name:'Release',exact:true})).toBeVisible()
  await expect(reply).toHaveValue('')
  await page.setViewportSize({width:375,height:720})
  assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth))
  page.once('dialog', dialog => dialog.accept())
  await click('Remove local save')
  await click('Resume saved')
  await expect(page.locator('#practice-error')).toContainText('No local simulation')
  await actor('tester')
  await expect(panel).toBeHidden()
  await expect(page.locator('#tickets-view')).not.toContainText('Lost character')
  assert.deepEqual(errors, [])
})

test('mixed V1 history restores with polls disabled and keeps tickets usable', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'orchard-history-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const project = offlineProject(dir)
  project.write('config/bot.json', { version: 1, modules: {
    welcome: true, verification: true, tickets: true, moderation: true, events: true, polls: false, playtesting: false,
  } })
  offlineCommand(dir, 'designer/build', 0)
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const actor = id => page.selectOption('#operator', id)
  const button = name => page.getByRole('button', { name, exact: true })
  const panel = page.locator('#practice-backups')
  const exportHistory = async () => {
    const download = page.waitForEvent('download')
    await button('Export simulation').press('Enter')
    return JSON.parse(await readFile(await (await download).path(), 'utf8'))
  }
  const importHistory = data => page.locator('#practice-file').setInputFiles({
    name: 'exercise.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
  })

  // Start with an export from the same roster, then include an old application.
  await page.goto(preview.href + '#tickets')
  await actor('moderator')
  await panel.locator('summary').press('Enter')
  const saved = await exportHistory()
  saved.actions.push(
    ['ticket.open', 'player', { category: 'Support', subject: 'Map help', message: 'Where is the orchard?' }],
    ['poll.ask', 'moderator', { question: 'Choose a map', options: ['Forest', 'Coast'], closesIn: 30 }],
    ['poll.vote', 'player', 1, 1],
    ['application.submit', 'player', { availability: 'Friday', motivation: 'Testing' }],
  )
  for (const width of [1366, 375]) {
    await page.setViewportSize({ width, height: 812 })
    if (width === 375) await page.reload()
    else await page.goto(pathToFileURL(join(dir, '.local/designer.html')).href + '#tickets')
    await actor('moderator')
    await panel.locator('summary').press('Enter')
    page.once('dialog', dialog => dialog.accept())
    await importHistory(saved)
    await expect(page.locator('#practice-status')).toContainText('Simulation restored')
    assert.deepEqual(await exportHistory(), saved)
    await button('Claim ticket').press('Enter')
    const reply = page.getByRole('textbox', { name: 'Reply', exact: true })
    await reply.fill('Unsent directions')
    await page.setViewportSize({ width, height: 640 })
    for (const [buffer, message] of [[Buffer.alloc(800001), '800 KB'], [Buffer.of(255), 'UTF-8']]) {
      const trigger = button('Import simulation')
      await trigger.focus()
      await page.locator('#practice-file').setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer })
      const error = page.locator('#practice-error')
      await expect(error).toContainText(message)
      await expect(error).toBeInViewport({ ratio: 1 })
      await expect(trigger).toBeFocused()
      await expect(reply).toHaveValue('Unsent directions')
    }
    await page.setViewportSize({ width, height: 812 })
    await importHistory({ ...saved, actions: [...saved.actions, ['poll.close', 'player', 1]] })
    await expect(page.locator('#practice-error')).toContainText('Invalid offline')
    await expect(reply).toHaveValue('Unsent directions')
    await button('Send reply').press('Enter')
    await actor('tester')
    await expect(panel).toBeHidden()
    await expect(page.locator('#tickets-view')).not.toContainText('Map help')
    await actor('player')
    await expect(page.locator('.ticket-log')).toContainText('Unsent directions')
    if (await page.locator('#menu').isVisible()) await page.locator('#menu').press('Enter')
    await page.locator('#navigation #polls').press('Enter')
    await expect(page.locator('#module-notice')).toContainText('disabled')
    const choices = page.locator('#polls-view .vote')
    await expect(choices.last()).toHaveAttribute('aria-pressed', 'true')
    await expect(choices.last()).toContainText('100%')
    await expect(choices.first()).toBeDisabled()
    await expect(button('Withdraw vote')).toBeDisabled()
    assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth))
    await actor('moderator')
    await expect(choices.last()).toHaveAttribute('aria-pressed', 'false')
    await expect(button('Create poll')).toBeDisabled()
    await expect(button('Close poll')).toBeDisabled()
    await expect(page.locator('#playtesting, #playtesting-view')).toHaveCount(0)
    assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth))
  }
  assert.deepEqual(errors, [])
})

// Older Designer checkouts only support the layout and simulation tests above.
const adapter = join(root, 'src/bot-management.ts')
test('linked Designer and bot CLI agree on module switches, delivery checks and invalid inputs',
  { skip: !existsSync(adapter) }, async t => {
    const { readBotManagement } = await import(pathToFileURL(adapter).href)
    const project = await mkdtemp(join(tmpdir(), 'workshop-'))
    t.after(() => rm(project, { recursive: true, force: true }))
    await mkdir(join(project, 'config'))
    const workspace = {
      root: project,
      async list(folder) {
        const entries = await readdir(join(project, folder), { withFileTypes: true })
        return entries.map(entry => ({ name: entry.name, isDir: entry.isDirectory() }))
      },
      read: path => readFile(join(project, path), 'utf8'),
    }
    const link = { root: project, path: 'config/server.json', legacy: false }
    const save = (path, data) => writeFile(join(project, path), typeof data === 'string' ? data : JSON.stringify(data))
    const sample = name => readFile(new URL('../../../packages/discord-core/tests/fixtures/' + name, import.meta.url), 'utf8')
    async function check(expected) {
      const result = await readBotManagement(workspace, link)
      const cli = botCommand(['--json'], pathToFileURL(project + '/'))
      const summary = JSON.parse(cli.output)
      assert.equal(summary.status, expected)
      assert.equal(result.state, expected)
      if (expected === 'ready') {
        assert.deepEqual(result.config.modules, summary.modules)
        assert.deepEqual(result.warnings, summary.warnings)
        assert.ok(summary.warnings.some(w => w.code === 'WELCOME_SEND_BLOCKED'))
        assert.equal(summary.modules.tickets, false)
        assert.doesNotMatch(cli.output, /Draft body/)
      }
    }

    const optIn = { autoLink: true, botManagement: true, administration: { staffRoleIds: ['r-a'] } }
    await save('discord-designer.json', { autoLink: true })
    await check('not-enabled')
    await save('discord-designer.json', { ...optIn, redirect: 'elsewhere' })
    await check('invalid-marker')
    await save('discord-designer.json', optIn)
    await check('missing-config')
    await save(link.path, await sample('designer-v1.json'))
    await save('config/community.json', {
      version: 1, welcome: { channelId: 'updates', template: 'Welcome {member}!' },
      verification: { rulesChannelId: 'updates', roleId: 'r-b' },
    })
    await save('config/permissions.json', {
      version: 1, everyone: ['ViewChannel', 'ReadMessageHistory'], members: [], overwrites: [],
      roles: [{ id: 'r-a', permissions: [] }, { id: '@bot', permissions: ['ManageRoles'] }, { id: 'r-b', permissions: [] }],
    })
    const text = await sample('bot-v1.json')
    for (const invalid of [
      text.replace('"tickets"', '"tickets": true, "tickets"'),
      text.replace('"tickets"', '"unknown"'),
      text.replace('false', '"false"'),
      text.replace('"version": 1', '"version": 2'),
    ]) {
      await save('config/bot.json', invalid)
      await check('invalid-config')
    }
    await save('config/bot.json', text)
    await check('ready')
    const messages = channelId => ({
      version: 1, templates: [{ id: 'notice', content: 'Draft body' }],
      messages: [{ id: 'news', label: 'News', templateId: 'notice', channelId }],
    })
    await save('config/messages.json', messages('updates'))
    await check('ready')
    await save('config/messages.json', messages('removed'))
    await check('invalid-dependency')
    await rm(join(project, 'config/bot.json'))
    await mkdir(join(project, 'config/bot.json'))
    await check('read-error')
  })

test('standalone builds enforce saved switches and recover after rebuilding', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'orchard-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const project = offlineProject(dir)
  project.catalog()
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block', viewport: { width: 375, height: 800 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => { if (!request.url().startsWith('file:')) errors.push('Unexpected request') })
  const open = name => page.goto(pathToFileURL(join(dir, '.local', name + '.html')).href)
  const button = name => page.getByRole('button', { name, exact: true })
  for (const enabled of [false, true]) {
    project.switches(enabled)
    // Application decisions are independent of the optional role preview.
    if (enabled) project.write('discord-designer.json', {
      autoLink: true, botManagement: true, administration: { staffRoleIds: ['guide'] },
    })
    offlineCommand(dir, 'designer/build', 0)
    offlineCommand(dir, 'cli', 0, 'messages')
    await open('designer')
    const controls = [
      ['welcome'], ['verification', 'Accept rules'], ['tickets', 'Open ticket'],
      ['moderation', 'Simulate action'],
      ['events', 'Create event'], ['polls', 'Create poll'],
    ]
    for (const [tab, action] of controls) {
      await page.locator('#menu').press('Enter')
      await page.locator('#' + tab).press('Enter')
      await expect(page.locator('#page-title')).toBeFocused()
      if (tab === 'moderation') {
        await expect(button('Submit report')).toBeEnabled({ enabled })
        await page.selectOption('#operator', 'moderator')
        await expect(button('Run preview')).toHaveCount(enabled ? 1 : 0)
      }
      await expect(page.locator('#module-notice')).toBeVisible({ visible: !enabled })
      if (action) await expect(button(action)).toBeEnabled({ enabled })
      else await expect(page.locator('#content')).toHaveText('Welcome to Orchard Club, Alex!')
      assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth))
    }
    await page.locator('#open-workload').press('Enter')
    await expect(page.locator('#workload-view .ops-locked')).toHaveCount(enabled ? 0 : 4)
    const workspace = page.locator('#workload-view')
    await expect(workspace.getByRole('button')).toHaveCount(0)
    const filter = workspace.getByRole('combobox', { name: 'Filter by queue' })
    await filter.selectOption('appeals')
    await expect(workspace.getByRole('status')).toHaveText('No open tasks in this queue.')
    await expect(workspace.locator('[data-queue=appeals] .ops-locked')).toBeVisible({ visible: !enabled })
    await button('Clear filter').press('Enter')
    await expect(filter).toBeFocused()
    await expect(workspace.getByRole('button')).toHaveCount(0)
    await open('messages')
    await expect(button('Accept rules')).toBeEnabled({ enabled })
    await page.click('#reset')
    await expect(button('Accept rules')).toBeEnabled({ enabled })
    if (enabled) {
      await button('Accept rules').press('Enter')
      await expect(page.locator('#feedback')).toContainText('Added Member')
    }
  }
  assert.deepEqual(errors, [])
})

test('both community exports respect the opt-in and verification checks recover with ManageRoles', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cc-verification-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const project = offlineProject(dir)
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const build = async () => {
    offlineCommand(dir, 'designer/build', 0)
    await page.goto(pathToFileURL(join(dir, '.local/designer.html')).href)
    await page.click('#verification')
  }
  const include = page.locator('#include-verification')
  const state = page.locator('#verify-state')
  const accept = page.locator('#accept-rules')
  const issue = page.locator('#community-issue')
  const exports = async (required, included) => {
    for (const tab of ['verification', 'welcome']) {
      await page.click('#' + tab)
      const save = page.locator('#export-' + tab)
      if (required && !included) {
        await expect(issue).toBeVisible()
        await expect(issue).toContainText('Include verification')
        await expect(issue).toContainText('bot.json')
        await expect(save).toBeDisabled()
      } else {
        await expect(issue).toBeEmpty()
        const pending = page.waitForEvent('download')
        await save.click()
        const download = await pending
        assert.equal(download.suggestedFilename(), 'community.json')
        const file = JSON.parse(await readFile(await download.path(), 'utf8'))
        assert.deepEqual(file.verification, included ? { rulesChannelId: 'rules', roleId: 'member' } : undefined)
        assert.equal(file.welcome.channelId, 'welcome')
      }
    }
    await page.click('#verification')
  }
  project.switches(true)
  project.permissions(false)
  await build()
  await expect(state).toHaveText('Role assignment blocked')
  await expect(page.locator('#verify-result')).toContainText('ManageRoles')
  await expect(accept).toBeDisabled()
  await page.selectOption('#account', 'existing')
  await expect(state).toHaveText('Role already assigned')
  await page.selectOption('#account', 'new')
  await expect(accept).toBeDisabled()
  await include.uncheck()
  await exports(true, false)
  await include.check()
  await exports(true, true)
  await expect(accept).toBeDisabled()
  project.permissions(true)
  await build()
  await expect(state).toHaveText('Waiting for confirmation')
  await accept.press('Enter')
  await expect(page.locator('#verify-result')).toContainText('Hypothetical assignment · Added Member')
  await accept.click()
  await expect(state).toHaveText('Role already assigned')
  project.switches(false)
  await build()
  await include.uncheck()
  await exports(false, false)
  await rm(join(dir, 'discord-designer.json'))
  await rm(join(dir, 'config/bot.json'))
  await build()
  await expect(page.locator('.overview-state.unknown')).toHaveCount(6)
  await include.uncheck()
  await exports(false, false)
  assert.deepEqual(errors, [])
})

// Reviewed module saves are available from Designer 0.9.0.
const [major, minor] = manifest.version.split('.').map(Number)
test('reviewed Mango saves disable and restore verification in the offline bot',
  { skip: major === 0 && minor < 9 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'orchard-modules-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    offlineProject(dir).switches(true)
    const original = JSON.parse(await readFile(join(dir, 'config/bot.json'), 'utf8'))
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
    t.after(() => browser.close())
    const errors = []
    async function openWorkspace(enabled) {
      // Reconstruct the host from disk in a fresh context. No Vue or browser state survives.
      const linked = {}
      for (const name of ['discord-designer.json', 'config/server.json', 'config/community.json',
        'config/permissions.json', 'config/bot.json'])
        linked['/demo/' + name] = await readFile(join(dir, name), 'utf8')
      const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
      page.setDefaultTimeout(5000)
      page.on('pageerror', error => errors.push(error.message))
      await mountPlugin(page, linked)
      const button = name => page.getByRole('button', { name, exact: true })
      await button('Bot Management').click()
      const control = page.getByRole('switch', { name: 'Verification' })
      await expect(control).toBeChecked({ checked: enabled })
      await expect(page.getByRole('switch')).toHaveCount(7)
      await expect(button('Review changes')).toHaveCount(0)
      const writes = () => page.evaluate(() => window.moduleWrites)
      assert.deepEqual(await writes(), [])
      return { page, button, control, writes }
    }
    let workspace = await openWorkspace(true)
    for (const verification of [false, true]) {
      const { page, button, control, writes } = workspace
      await control.press('Space')
      await button('Review changes').click()
      await expect(page.getByRole('heading', { name: 'Review changes' })).toBeVisible()
      assert.deepEqual(await writes(), [])
      await button('Save reviewed changes').click()
      await expect(page.getByText('Saved and verified config/bot.json.')).toBeVisible()
      await button('Reload').click()
      await expect(control).toBeChecked({ checked: verification })
      const saved = await writes()
      assert.equal(saved.length, 1)
      const [content] = saved
      const expected = { ...original.modules, verification }
      assert.deepEqual(JSON.parse(content), { version: 1, modules: expected })
      await writeFile(join(dir, 'config/bot.json'), content)
      await page.close()
      workspace = await openWorkspace(verification)
      const summary = JSON.parse(offlineCommand(dir, 'cli', 0, 'bot', '--json'))
      assert.equal(summary.status, 'ready')
      assert.deepEqual(summary.modules, expected)
      assert.match(offlineCommand(dir, 'cli', 0, 'verify'), verification
        ? /After confirmation · Member/ : /Disabled in bot.json · No role assigned/)
    }
    assert.deepEqual(errors, [])
  })

test('rendered Overview follows saved Mango switches, delivery checks and Welcome corrections', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'orchard-dashboard-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const project = offlineProject(dir)
  project.catalog()
  const permissions = JSON.parse(await readFile(join(dir, 'config/permissions.json'), 'utf8'))
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  page.setDefaultTimeout(5000)
  const overview = page.locator('#overview-view')
  for (const restored of [false, true]) {
    project.write('config/bot.json', { version: 1, modules: {
      welcome: true, verification: true, tickets: restored, moderation: true, events: true, polls: false, playtesting: true,
    } })
    project.write('config/permissions.json', { ...permissions,
      everyone: restored ? permissions.everyone : ['ViewChannel', 'ReadMessageHistory'] })
    const cli = JSON.parse(offlineCommand(dir, 'cli', 0, 'bot', '--json'))
    offlineCommand(dir, 'designer/build', 0)
    await page.goto(pathToFileURL(join(dir, '.local/designer.html')).href)
    const rows = overview.locator('.overview-module')
    await expect(rows).toHaveCount(6)
    for (const { id, enabled, readiness } of cli.moduleStatuses) {
      const row = rows.filter({ has: page.locator('strong', { hasText: new RegExp('^' + id + '$', 'i') }) })
      await expect(row.locator('span').first()).toHaveText(enabled ? 'Enabled' : 'Off')
      await expect(row.locator('.overview-state')).toHaveText(new RegExp('^' + readiness + '$', 'i'))
    }
    const findings = overview.locator('.overview-finding')
    const expected = new Map()
    for (const item of [...cli.warnings, ...cli.moduleStatuses.flatMap(row => row.diagnostics)]) {
      expected.set(JSON.stringify([item.code, item.target]), item)
    }
    await expect(findings).toHaveCount(expected.size)
    for (const { target, message, recommendation, severity = 'warning' } of expected.values()) {
      const finding = findings.filter({ hasText: message })
      await expect(finding.locator('strong.' + severity)).toContainText(target)
      await expect(finding).toContainText(recommendation)
    }
    assert.equal(cli.warnings.some(item => item.code === 'MESSAGE_SEND_BLOCKED'), !restored)
  }

  const correct = async id => {
    await page.locator('#overview').press('Enter')
    await overview.locator('.overview-links').getByRole('button', { name: 'Welcome' }).press('Enter')
    await expect(page.locator('#' + id)).toBeFocused()
  }
  await page.locator('#welcome').click()
  const name = page.locator('#member-name')
  for (const value of ['Alex\u202e', 'A'.repeat(81)]) {
    // Programmatic input exercises the model even beyond the HTML maxlength.
    await name.evaluate((field, value) => {
      field.value = value
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }, value)
    await expect(page.locator('#export-welcome')).toBeDisabled()
    await correct('member-name')
  }
  await name.fill('Alex')
  await page.fill('#template', '{unknown}')
  await correct('template')
  // Keep the invalid template while making the destination unavailable as well.
  await page.locator('#overview').click()
  await page.getByRole('button', { name: 'Edit JSON' }).click()
  const field = page.getByLabel('Server configuration')
  const layout = JSON.parse(await field.inputValue())
  layout.categories[0].channels[0].nsfw = true
  await field.fill(JSON.stringify(layout))
  await page.getByRole('button', { name: 'Update draft' }).click()
  await expect(overview).toContainText('placeholders')
  await correct('template')
  await page.fill('#template', 'Hi {member}')
  await expect(page.locator('#welcome-error')).toContainText('public')
  await correct('destination')
})

// Check Chromium's live region before and after an update. A visible message alone
// would also pass if the status element entered the tree too late.
async function checkStatus(cdp, selector, action, expected) {
  const { root } = await cdp.send('DOM.getDocument')
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector })
  async function read() {
    const { nodes: [region, ...related] } = await cdp.send('Accessibility.getPartialAXTree', { nodeId })
    assert.equal(region.ignored, false, selector)
    assert.equal(region.role.value, 'status')
    assert.equal(region.properties.find(item => item.name === 'live')?.value.value, 'polite')
    return related.filter(item => item.parentId === region.nodeId).map(item => item.name.value).join('')
  }
  assert.equal(await read(), '')
  await action()
  await expect.poll(read).toMatch(expected)
}

async function checkSearchHints(page) {
  const colors = await page.locator('.binding-review input[type=search]:visible').evaluateAll(fields =>
    fields.map(field => {
      const hint = getComputedStyle(field, '::placeholder')
      return [hint.color, getComputedStyle(field).backgroundColor, hint.opacity]
    }))
  assert.equal(colors.length, 2)
  function luminance(color) {
    assert.match(color, /^rgb\(/)
    const [r, g, b] = color.match(/\d+/g).map(value => value / 255)
      .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  for (const [hint, background, opacity] of colors) {
    assert.equal(opacity, '1')
    const ratio = (luminance(hint) + 0.05) / (luminance(background) + 0.05)
    assert.ok(ratio >= 4.5, 'Search hint contrast ' + ratio)
  }
}

test('Server plan reviews explicit Discord identities and exports a reusable offline comparison', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  page.setDefaultTimeout(5000)
  const requests = []
  const errors = []
  page.on('request', request => requests.push(request.url()))
  page.on('pageerror', error => errors.push(error.message))
  const source = await readFile(new URL('fixtures/orchard-observation.json', import.meta.url))
  const load = () => page.setInputFiles('#observation-file', {
    name: 'before.observation.json', mimeType: 'application/json', buffer: source,
  })
  const importLinks = data => page.setInputFiles('#bindings-file', {
    name: 'server.bindings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
  })
  await page.goto(preview.href)
  await page.click('#scenario')
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Accessibility.enable')
  await checkStatus(cdp, '#plan-status', () => page.setInputFiles('#observation-file', {
    name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{'),
  }), /Invalid JSON/)
  await load()
  const header = page.locator('.binding-header')
  await expect(header).toContainText('0 linked')
  await checkStatus(cdp, '#binding-status', () => importLinks({}), /Import rejected/)
  await expect(page.locator('#export-bindings')).toBeDisabled()
  await expect(page.locator('#rehearse')).toBeDisabled()
  const choose = id => page.locator('[data-resource="' + id + '"]').press('Enter')
  const link = digit => page.locator('.binding-options button[value="12345678901234567' + digit + '"]').press('Enter')
  await choose('guide')
  await expect(page.locator('.binding-options button')).toHaveCount(1)
  await checkSearchHints(page)
  await link(1)
  await expect(page.locator('[data-resource="guide"]')).toBeFocused()
  await choose('guide')
  const emptyDownload = page.waitForEvent('download')
  await page.locator('#export-bindings').press('Enter')
  const empty = JSON.parse(await readFile(await (await emptyDownload).path(), 'utf8'))
  assert.deepEqual(empty.links, [])
  await expect(page.locator('#export-bindings')).toBeDisabled()
  await expect(page.locator('#load-bindings:focus-visible')).toBeFocused()
  await choose('guide')
  await link(1)
  await choose('start')
  await link(3)
  await choose('welcome')
  await link(4)
  await choose('rules')
  await expect(page.locator('.binding-options button')).toHaveCount(2)
  await expect(page.locator('#plan-count')).toContainText('1 blocked')
  await expect(page.locator('#rehearse')).toBeDisabled()
  await link(5)
  await expect(header).toContainText('4 linked')
  await page.click('#show-differences')
  await expect(page.locator('#operations')).toContainText('3 preserved')
  await page.locator('#operations summary').filter({ hasText: 'welcome' }).click()
  await expect(page.locator('#operations details[open]')).toContainText('greetings')
  await checkStatus(cdp, '#plan-status', () => page.locator('#rehearse').press('Enter'), /Test passed · 0 changes remaining/)
  const pending = page.waitForEvent('download')
  await page.click('#export-bindings')
  const file = await pending
  assert.equal(file.suggestedFilename(), 'server.bindings.json')
  const dir = join(projectDir, 'observations')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'before.observation.json'), source)
  await file.saveAs(join(dir, file.suggestedFilename()))
  const bindings = JSON.parse(await readFile(join(dir, file.suggestedFilename()), 'utf8'))
  assert.equal(bindings.guildId, JSON.parse(source).guildId)
  assert.equal(bindings.links.length, 4)
  const comparison = offlineCommand(projectDir, 'cli', 0, 'compare', 'before', 'server')
  assert.match(comparison, /4 linked · 3 unlinked/)
  assert.match(comparison, /rename text welcome/)
  assert.doesNotMatch(comparison, /blocked/)

  await load()
  await expect(header).toContainText('0 linked')
  await importLinks(bindings)
  await expect(header).toContainText('4 linked')
  for (const [invalid, reason] of [
    [{ ...bindings, guildId: '123456789012345699' }, 'belong to this Discord server'],
    [{ ...bindings, links: [...bindings.links, bindings.links[0]] }, 'duplicate'],
    [{ ...bindings, links: [{ resourceId: 'welcome', discordId: '123456789012345677' }] }, 'incompatible'],
  ]) {
    await importLinks(invalid)
    await expect(page.locator('#binding-status')).toContainText(reason)
    await expect(header).toContainText('4 linked')
  }
  await page.locator('#tree button').first().click()
  await page.getByLabel('Channel name').first().fill('arrivals')
  await page.click('#save')
  await expect(page.locator('.binding-row').filter({ hasText: 'arrivals' })).toContainText('greetings')
  await page.setViewportSize({ width: 375, height: 760 })
  await choose('rules')
  await choose('rules')
  await expect(page.locator('.binding-options button')).toHaveCount(2)
  assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth))
  await link(5)
  await page.locator('#tree button').first().click()
  await page.getByLabel('Channel type').first().selectOption('voice')
  await page.click('#save')
  await expect(page.locator('#binding-panel')).toContainText('welcome')
  await expect(page.locator('#rehearse')).toBeDisabled()
  await expect(page.locator('#export-bindings')).toBeDisabled()
  await page.getByRole('button', { name: 'Unlink affected resources' }).click()
  await expect(header).toContainText('3 linked')
  await expect(page.locator('#export-bindings')).toBeEnabled()
  await page.setInputFiles('#observation-file', {
    name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{'),
  })
  await expect(page.locator('#binding-status')).toContainText('Import rejected')
  await expect(header).toContainText('3 linked')
  page.once('dialog', dialog => dialog.dismiss())
  await page.click('#restore-snapshot')
  await expect(header).toContainText('3 linked')
  page.once('dialog', dialog => dialog.accept())
  await page.click('#restore-snapshot')
  await expect(page.locator('#observation-tools')).toBeHidden()
  await expect(page.locator('#source-name')).toHaveText('Bundled server')
  assert.deepEqual(errors, [])
  assert.deepEqual(requests, [preview.href])
})

test('Overview imports local readiness, preserves it on errors and clears it by keyboard', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => { if (!request.url().startsWith('file:')) errors.push('Unexpected request') })
  await page.goto(preview.href)
  const panel = page.getByRole('region', { name: 'Discord readiness' })
  const load = panel.getByRole('button', { name: 'Import report' })
  async function pick(file) {
    const pending = page.waitForEvent('filechooser')
    await load.press('Enter')
    await (await pending).setFiles(typeof file === 'string' ? join(import.meta.dirname, 'fixtures', file) : {
      name: 'readiness.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)),
    })
  }
  await pick('orchard-readiness.json')
  await expect(panel.getByRole('status')).toContainText('2 of 6 modules blocked')
  await expect(panel.getByRole('status')).toContainText('0 of 1 draft blocked')
  await expect(panel.locator('details[open]')).toHaveCount(2)
  await expect(panel).toContainText('Orchard Helper')
  await expect(panel).toContainText('Moderate Members')
  await expect(panel).toContainText('Message destinations')
  await page.click('#access')
  await page.click('#overview')
  await expect(panel).toContainText('Role too high')
  await page.setViewportSize({ width: 320, height: 800 })
  await pick('orchard-observation.json')
  await expect(panel.getByRole('status')).toContainText('previous snapshot is still displayed')
  assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth))
  await expect(panel).toContainText('Orchard Helper')
  const sample = JSON.parse(await readFile(join(import.meta.dirname, 'fixtures/orchard-readiness.json'), 'utf8'))
  const stale = structuredClone(sample)
  stale.bindingBlockers.push({
    target: 'welcome', requirement: 'Binding', code: 'staleBinding',
    remediation: 'Refresh the capture and review the missing resource on both sides.',
  })
  const incomplete = structuredClone(sample)
  const verification = incomplete.modules.find(item => item.id === 'verification')
  verification.checks = verification.checks.filter(row => row.requirement !== 'RoleHierarchy')
  verification.status = 'ready'
  const ready = structuredClone(sample)
  ready.name = 'Orchard Annex'
  ready.bot.username = 'Annex Helper'
  const verificationOf = report => report.modules.find(item => item.id === 'verification')
  const successful = verificationOf(ready)
  const hierarchy = successful.checks.find(row => row.requirement === 'RoleHierarchy')
  hierarchy.code = 'passed'
  hierarchy.remediation = ''
  successful.status = 'ready'
  await pick(ready)
  const status = panel.getByRole('status')
  const details = panel.locator('details').filter({ hasText: 'Verification' })
  await expect(status).toContainText('Snapshot loaded · 1 of 6 modules blocked')
  await expect(panel.locator('dl')).toContainText(ready.name)
  await expect(details.locator('summary')).toHaveText('Verification Ready')

  const partials = ['ReadMessageHistory', 'SendMessages'].map(requirement => {
    const partial = structuredClone(ready)
    verificationOf(partial).checks = successful.checks.filter(row => row.requirement !== requirement)
    return partial
  })
  const roleOnly = structuredClone(ready)
  verificationOf(roleOnly).checks = successful.checks.filter(row => row.target !== 'rules')
  const sameTarget = structuredClone(ready)
  for (const row of verificationOf(sameTarget).checks) row.target = 'rules'
  const conflictingRole = structuredClone(ready)
  const moderation = conflictingRole.modules.find(item => item.id === 'moderation')
  Object.assign(moderation.checks.find(row => row.requirement === 'StaffRole'), {
    target: 'rules', code: 'missingBinding', remediation: 'Review and bind this resource to a Discord ID.',
  })
  const contradictory = structuredClone(ready)
  const rules = verificationOf(contradictory)
  const historyCheck = rules.checks.find(row => row.requirement === 'ReadMessageHistory')
  historyCheck.code = 'missingBinding'
  historyCheck.remediation = 'Review and bind this resource to a Discord ID.'
  rules.status = 'blocked'

  for (const invalid of [stale, incomplete, ...partials, contradictory, roleOnly, sameTarget, conflictingRole]) {
    await pick(sample)
    await expect(status).toContainText('Snapshot loaded · 2 of 6 modules blocked')
    const results = await panel.locator('details').allTextContents()
    await pick({ ...invalid, name: ready.name, bot: ready.bot })
    await expect(status).toContainText('previous snapshot is still displayed')
    await expect(panel.locator('dl')).toContainText(sample.name)
    await expect(panel.locator('dl')).toContainText(sample.bot.username)
    await expect(panel).not.toContainText('Annex')
    await expect(details.locator('summary')).toHaveText('Verification Blocked')
    await expect(details.getByText('Role too high')).toBeVisible()
    await expect(details.getByText('Read Message History')).toBeVisible()
    await expect(details.getByText('Send Messages')).toBeVisible()
    await expect(panel.locator('details')).toHaveText(results)
  }
  await panel.getByRole('button', { name: 'Clear report' }).press('Enter')
  await expect(load).toBeFocused()
  await expect(panel.locator('details')).toHaveCount(0)
  await pick('orchard-readiness.json')
  await expect(panel.getByRole('status')).toContainText('Snapshot loaded')
  await page.reload()
  await expect(load).toBeVisible()
  await expect(panel.locator('details')).toHaveCount(0)
  assert.deepEqual(errors, [])
})

test('readiness preserves case-sensitive draft names and keeps wrapped badges inside keyboard focus', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block', viewport: { width: 320, height: 800 } })
  page.setDefaultTimeout(5000)
  await page.goto(preview.href)
  const panel = page.getByRole('region', { name: 'Discord readiness' })
  const sample = JSON.parse(await readFile(join(import.meta.dirname, 'fixtures/orchard-readiness.json'), 'utf8'))
  const ids = ['rules', 'Rules', 'weekend-announcement', 'garden-news']
  sample.drafts = ids.map(id => ({ ...sample.drafts[0], id }))
  await panel.locator('input').setInputFiles({
    name: 'drafts.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(sample)),
  })
  await expect(panel.getByRole('status')).toContainText('0 of 4 drafts blocked')
  const cdp = await page.context().newCDPSession(page)
  const { nodes } = await cdp.send('Accessibility.getFullAXTree')
  const names = nodes.filter(node => node.role.value === 'DisclosureTriangle').map(node => node.name.value)
  for (const id of ids) assert.ok(names.includes(id + ' Ready'), id)

  const summaries = panel.locator('summary')
  const long = summaries.filter({ hasText: 'weekend-announcement' })
  const next = summaries.filter({ hasText: 'garden-news' })
  for (const spaced of [false, true]) {
    if (spaced) await page.addStyleTag({ content: `
      * { line-height: 1.5 !important; letter-spacing: .12em !important; word-spacing: .16em !important }
    ` })
    await summaries.filter({ hasText: /^Rules Ready$/ }).press('Tab')
    await expect(long).toBeFocused()
    assert.ok(await long.evaluate(element => element.matches(':focus-visible')))
    const box = await long.boundingBox()
    const badge = await long.locator('.overview-state').boundingBox()
    assert.ok(badge.x >= box.x && badge.x + badge.width <= box.x + box.width)
    assert.ok(badge.y >= box.y && badge.y + badge.height <= box.y + box.height)
    assert.ok(badge.y + badge.height < (await next.boundingBox()).y)
    assert.ok(await page.locator('main').evaluate(element => element.scrollWidth <= element.clientWidth))
    await long.press('Enter')
    await expect(long.locator('..').locator('ul')).toBeVisible()
    await long.press('Enter')
    await long.press('Tab')
    await expect(next).toBeFocused()
  }
})

test('knowledge maintenance, ticket recommendations and disabled assistance', async t => {
  const { checkDashboardKnowledge, checkDisabledKnowledge } = await import('./dashboard-knowledge.mjs')
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  for (const [enabled, tickets] of [[true, true], [false, true], [true, false]]) {
    const dir = await mkdtemp(join(tmpdir(), 'cc-articles-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const project = offlineProject(dir)
    project.switches(true)
    if (!tickets) {
      const bot = JSON.parse(await readFile(join(dir, 'config/bot.json'), 'utf8'))
      bot.modules.tickets = false
      project.write('config/bot.json', bot)
    }
    const permissions = JSON.parse(await readFile(join(dir, 'config/permissions.json'), 'utf8'))
    permissions.members.push({ id: 'team', roleIds: ['guide'] })
    project.write('config/permissions.json', permissions)
    project.write('config/extensions.json', { version: 1, modules: { knowledgeBase: enabled } })
    offlineCommand(dir, 'designer/build', 0)
    const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
    page.setDefaultTimeout(4000)
    const url = pathToFileURL(join(dir, '.local/designer.html')).href
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('request', request => { if (request.url() !== url) errors.push('Unexpected request') })
    await page.goto(url)
    const overview = await page.locator('#overview-view').innerText()
    if (!tickets) {
      assert.match(overview, /Offline article management · Ticket assistance unavailable because tickets are disabled/)
    } else if (enabled) {
      assert.match(overview, /Offline article management and ticket assistance/)
      await checkDashboardKnowledge(page)
    } else await checkDisabledKnowledge(page)
    assert.deepEqual(errors, [])
    await page.close()
  }
})

test('bug reporting, private triage and disabled history', async t => {
  const { checkDashboardBugs, checkDisabledBugs } = await import('./dashboard-bugs.mjs')
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  let history
  for (const enabled of [true, false]) {
    const dir = await mkdtemp(join(tmpdir(), 'cc-bugs-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const project = offlineProject(dir)
    project.switches(true)
    project.write('config/extensions.json', { version: 1, modules: { knowledgeBase: enabled, bugs: enabled } })
    offlineCommand(dir, 'designer/build', 0)
    const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
    page.setDefaultTimeout(5000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(pathToFileURL(join(dir, '.local/designer.html')).href)
    if (enabled) history = await checkDashboardBugs(page)
    else await checkDisabledBugs(page, history)
    assert.deepEqual(errors, [])
    await page.close()
  }
})

test('suggestion moderation, voting and disabled history', async t => {
  const { checkDashboardSuggestions, checkDisabledSuggestions } = await import('./dashboard-suggestions.mjs')
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  let history
  for (const enabled of [true, false]) {
    const dir = await mkdtemp(join(tmpdir(), 'cc-suggestions-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const project = offlineProject(dir)
    project.switches(true)
    project.write('config/extensions.json', { version: 1, modules: { suggestions: enabled } })
    offlineCommand(dir, 'designer/build', 0)
    const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
    page.setDefaultTimeout(5000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(pathToFileURL(join(dir, '.local/designer.html')).href)
    if (enabled) history = await checkDashboardSuggestions(page)
    else await checkDisabledSuggestions(page, history)
    assert.deepEqual(errors, [])
    await page.close()
  }
})

test('integrated staff queues and disabled replay at desktop and mobile widths', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  await checkIntegratedOperations(browser)
})

test('reviewed updates and disabled history', async t => {
  const { checkDashboardUpdates } = await import('./dashboard-updates.mjs')
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  await checkDashboardUpdates(browser)
})

test('giveaway lifecycle, draws and disabled history', async t => {
  const { checkDashboardGiveaways, checkDisabledGiveaways } = await import('./dashboard-giveaways.mjs')
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  let history
  for (const enabled of [true, false]) {
    const dir = await mkdtemp(join(tmpdir(), 'cc-giveaways-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const project = offlineProject(dir)
    project.switches(true)
    project.write('config/extensions.json', { version: 1, modules: { giveaways: enabled } })
    offlineCommand(dir, 'designer/build', 0)
    const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
    page.setDefaultTimeout(5000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(pathToFileURL(join(dir, '.local/designer.html')).href)
    if (enabled) history = await checkDashboardGiveaways(page)
    else await checkDisabledGiveaways(page, history)
    assert.deepEqual(errors, [])
    await page.close()
  }
})

test('notification choices, keyboard confirmation and disabled history', async t => {
  const { checkDashboardSelfRoles } = await import('./dashboard-self-roles.mjs')
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  t.after(() => browser.close())
  await checkDashboardSelfRoles(browser)
})
