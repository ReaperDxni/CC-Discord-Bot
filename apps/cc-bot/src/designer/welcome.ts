import { WelcomeFieldError, previewWelcomeTemplate, serializeCommunity, type Community } from '@reaperdxni/discord-community'
import { SetupError, type Config } from '@reaperdxni/discord-core'
import { updateVerification, verificationDraft } from './verification.ts'
import { download, get } from './dom.ts'

declare const COMMUNITY_CONFIG: Community
const original = COMMUNITY_CONFIG.welcome
const destination = get('destination') as HTMLSelectElement
const choices = get('channel-token') as HTMLSelectElement
const template = get('template') as HTMLTextAreaElement
const member = get('member-name') as HTMLInputElement
const save = get('export-welcome') as HTMLButtonElement
const otherSave = get('export-verification') as HTMLButtonElement
const reset = get('restore-welcome') as HTMLButtonElement
let draft: Config
let welcomeIssue: { message: string, field: HTMLElement } | undefined
template.value = original.template
get('welcome-intro').hidden = BOT_RUNTIME?.config.modules.welcome === false

export function welcomeChanged() {
  return destination.value !== original.channelId || template.value !== original.template
}

export function onboardingIssues() {
  const issues: Partial<Record<'verification' | 'welcome', { message: string, field: HTMLElement }>> = {}
  const verification = verificationDraft()
  if (verification.field) issues.verification = { message: verification.issue, field: verification.field }
  if (welcomeIssue) issues.welcome = welcomeIssue
  return issues
}

function preview() {
  const settings: Community = {
    version: 1, welcome: { channelId: destination.value, template: template.value },
  }
  reset.disabled = !welcomeChanged()
  save.disabled = otherSave.disabled = true
  const issue = get('community-issue')
  const verification = verificationDraft()
  issue.textContent = verification.issue
  get('bubble').hidden = true
  get('target').textContent = 'Preview unavailable'
  welcomeIssue = undefined
  for (const id of ['length', 'content', 'post-warning', 'welcome-error']) get(id).textContent = ''
  try {
    const plan = previewWelcomeTemplate(draft, settings, member.value)
    get('target').textContent = '# ' + plan.channelName
    get('length').textContent = plan.content.length + ' / 2000'
    get('content').textContent = plan.content
    get('bubble').hidden = false
    get('post-warning').textContent = plan.warning ?? 'Bot permissions have not been verified.'
    if (!verification.settings) return
    save.disabled = otherSave.disabled = false
    return { ...settings, ...verification.settings }
  } catch (error) {
    issue.textContent = [verification.issue, 'Review Welcome before exporting community.json.'].filter(Boolean).join(' ')
    const message = error instanceof SetupError ? error.message : 'Unable to preview the message.'
    // Rendering errors, including unresolved channel placeholders, belong to the template.
    const field = error instanceof WelcomeFieldError ? { member, destination, template }[error.field] : template
    welcomeIssue = { message: 'Export blocked. ' + message, field }
    get('welcome-error').textContent = message
  }
}

export function updateWelcome(config: Config, selected = destination.value || original.channelId) {
  draft = config
  destination.replaceChildren()
  choices.replaceChildren(new Option('+ Channel', ''))
  for (const category of config.categories) {
    if (category.access === 'private') continue
    for (const channel of category.channels) {
      if (channel.nsfw || !['text', 'announcement'].includes(channel.type)) continue
      const label = category.name + ' / #' + channel.name
      destination.add(new Option(label, channel.id))
      choices.add(new Option(label, channel.id))
    }
  }
  updateVerification(config, destination.options, preview)
  destination.value = selected
  if (!destination.value) {
    const unavailable = new Option('Unavailable · ' + selected, selected)
    destination.add(unavailable)
    destination.value = selected
  }
  preview()
}

function insert(token: string) {
  template.setRangeText('{' + token + '}', template.selectionStart, template.selectionEnd, 'end')
  template.focus()
  preview()
}

get('member-token').onclick = () => insert('member')
get('server-token').onclick = () => insert('server')
choices.onchange = () => {
  if (choices.value) insert('channel:' + choices.value)
  choices.value = ''
}
destination.onchange = member.oninput = template.oninput = preview
reset.onclick = () => {
  if (!confirm('Restore the original welcome channel and message?')) return
  template.value = original.template
  updateWelcome(draft, original.channelId)
  template.focus()
}
save.onclick = otherSave.onclick = () => {
  const settings = preview()
  if (settings) download('community.json', serializeCommunity(settings))
}
