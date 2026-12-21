import { SetupError } from '@reaperdxni/discord-core'
import { createMessageSession, type MessageInputs } from '@reaperdxni/discord-community/messages'

const get = (id: string) => document.getElementById(id)!
const data: MessageInputs = JSON.parse(get('data').textContent!)
let session = createMessageSession(data)
let selected = session.messages[0].id
let json = false
const profile = get('profile') as HTMLSelectElement
const displayName = get('name') as HTMLInputElement
const body = get('body')
const feedback = get('feedback')
const check = get('check')
const nav = document.querySelector('nav')!
const icons: Record<string, string> = {
  rules: 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
  welcome: 'M3 5h18v14H3z M3 6l9 7 9-7',
  announcement: 'M3 9h5l12-5v16L8 15H3z M8 9v6l2 6H6l-2-6',
  'patch-notes': 'M5 3h10l4 4v14H5z M14 3v6h5 M9 12h6 M9 16h6',
  development: 'M8 6l-6 6 6 6 M16 6l6 6-6 6 M14 3l-4 18',
  reply: 'M21 15a3 3 0 0 1-3 3H9l-6 4V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3z M7 9h10M7 13h6',
}
function element<K extends keyof HTMLElementTagNameMap>(tag: K, value = '', className = '') {
  const node = document.createElement(tag)
  node.textContent = value
  node.className = className
  return node
}
function note(message: string) {
  feedback.textContent = message
  feedback.hidden = !message
}
function errorText(error: unknown) {
  return error instanceof SetupError ? error.message : 'Cannot preview this message.'
}

for (const id of session.profiles) profile.add(new Option(id[0].toUpperCase() + id.slice(1), id))
get('total').textContent = String(session.messages.length)
for (const item of session.messages) {
  const button = element('button')
  button.dataset.id = item.id
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  const path = document.createElementNS(svg.namespaceURI, 'path')
  path.setAttribute('d', Object.hasOwn(icons, item.id) ? icons[item.id] : icons.reply)
  svg.append(path)
  button.append(svg, element('span', item.label))
  button.onclick = () => { selected = item.id; render() }
  nav.append(button)
}

function render() {
  note('')
  body.replaceChildren()
  check.replaceChildren()
  for (const option of nav.querySelectorAll('button')) {
    option.setAttribute('aria-pressed', String(option.dataset.id === selected))
  }
  const item = session.messages.find(row => row.id === selected)!
  document.querySelector('h1')!.textContent = item.label
  get('channel').textContent = item.channelName
  get('preview').setAttribute('aria-pressed', String(!json))
  get('json').setAttribute('aria-pressed', String(json))
  try {
    const plan = session.preview(selected, profile.value, displayName.value)
    if (plan.threadId) get('channel').textContent += '  /  ' + plan.threadId
    if (!plan.visible) {
      body.append(element('p', 'This sample member cannot read the message.', 'muted'))
      return
    }
    const { payload } = plan
    if (json) body.append(element('pre', JSON.stringify(payload, null, 2)))
    else {
      const row = element('div', '', 'chat')
      const post = element('div', '', 'post')
      const author = element('div', 'CC Bot', 'author')
      author.append(element('span', 'APP'), element('small', 'Today at 10:00 AM'))
      post.append(author)
      if (payload.content) post.append(element('p', payload.content))
      for (const embed of payload.embeds) {
        const card = element('div', '', 'embed')
        if (embed.color !== undefined) card.style.borderLeftColor = '#' + embed.color.toString(16).padStart(6, '0')
        if (embed.author) card.append(element('strong', embed.author.name, 'byline'))
        if (embed.title) card.append(element('h3', embed.title))
        if (embed.description) card.append(element('p', embed.description))
        const fields = element('div', '', 'fields')
        for (const field of embed.fields ?? []) {
          const block = element('div', '', field.inline ? 'inline' : '')
          block.append(element('strong', field.name), element('p', field.value))
          fields.append(block)
        }
        if (fields.childElementCount) card.append(fields)
        if (embed.footer) card.append(element('small', embed.footer.text))
        post.append(card)
      }
      const buttons = element('div', '', 'actions')
      for (const action of plan.actions) {
        const button = element('button', action.label, action.style)
        button.disabled = !plan.canInteract || !!action.disabled
        button.onclick = () => {
          try {
            const result = session.interact(selected, profile.value, action.customId, displayName.value)
            if (result.status === 'open') { selected = result.messageId; render() }
            else note(result.text)
          } catch (error) { note(errorText(error)) }
        }
        buttons.append(button)
      }
      if (buttons.childElementCount) post.append(buttons)
      row.append(element('b', 'CC', 'mark avatar'), post)
      body.append(row)
    }
    if (plan.welcomeDisabled) body.append(element('p', 'Welcome disabled in bot.json. Template preview only.', 'warning'))
    if (plan.actions.some(action => action.disabled)) {
      body.append(element('p', 'Verification disabled in bot.json. Accepting the rules cannot assign a role.', 'warning'))
    }
    const heading = element('div', '', 'summary')
    heading.append(element('h2', 'Delivery check'), element('span', plan.canPost ? 'Posting allowed' : 'Posting blocked',
      plan.canPost ? 'pass' : 'blocked'))
    check.append(heading)
    for (const test of plan.checks) {
      const line = element('div', '', 'test')
      line.append(element('b', test.allowed ? '✓' : '!', test.allowed ? 'pass' : 'blocked'),
        element('strong', test.name), element('span', test.reason))
      check.append(line)
    }
    if (plan.wouldUnarchive) check.append(element('p', 'A reply would reopen this archived thread.', 'warning'))
    if (!plan.canInteract) check.append(element('p', 'Timed-out members cannot use these buttons.', 'warning'))
    const length = payload.embeds.length ? plan.characters + ' / 6,000 embed characters' : (payload.content?.length ?? 0) + ' / 2,000 characters'
    check.append(element('small', length + '   ·   Mentions off   ·   Actions run in memory only.'))
  } catch (error) { body.append(element('p', errorText(error), 'warning')) }
}
profile.onchange = render
displayName.oninput = render
get('reset').onclick = () => {
  session = createMessageSession(data)
  profile.selectedIndex = 0
  displayName.value = 'Alex'
  selected = session.messages[0].id
  json = false
  render()
}
get('preview').onclick = () => { json = false; render() }
get('json').onclick = () => { json = true; render() }
render()
