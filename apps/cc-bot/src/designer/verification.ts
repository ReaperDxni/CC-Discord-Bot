import { planVerification, restrictedRole, type Community } from '@reaperdxni/discord-community'
import { SetupError, type Config } from '@reaperdxni/discord-core'
import { verificationBlocker, type VerificationAccess } from '../verification.ts'
import { get } from './dom.ts'

declare const COMMUNITY_CONFIG: Community
declare const PERMISSION_FIXTURE: VerificationAccess['fixture']
declare const THREAD_SCENARIOS: VerificationAccess['threads']
const original = COMMUNITY_CONFIG.verification
const enabled = get('include-verification') as HTMLInputElement
const channel = get('rules-channel') as HTMLSelectElement
const role = get('member-role') as HTMLSelectElement
const account = get('account') as HTMLSelectElement
const accept = get('accept-rules') as HTMLButtonElement
const startOver = get('restart-verification') as HTMLButtonElement
const modules = BOT_RUNTIME?.config.modules
const administration = BOT_RUNTIME?.administration
get('verification-intro').hidden = modules?.verification === false
const state = get('verify-state')
let roleIds: string[] = []
let draft: Config
let validated: Pick<Community, 'verification'> | undefined
enabled.checked = !!original

function select(control: HTMLSelectElement, id: string) {
  control.value = id
  if (id && !control.value) {
    control.add(new Option('Unavailable · ' + id, id))
    control.value = id
  }
}

function restart() {
  roleIds = account.value === 'existing' && role.value ? [role.value] : []
  validated = render(false)
}

function render(accepted: boolean) {
  accept.disabled = true
  accept.textContent = 'Accept rules'
  channel.disabled = role.disabled = !enabled.checked
  account.disabled = startOver.disabled = !enabled.checked || modules?.verification === false
  get('rules-title').textContent = 'Rules'
  get('verify-result').textContent = ''
  const verification = enabled.checked ? { rulesChannelId: channel.value, roleId: role.value } : undefined
  if (modules?.verification && !verification) {
    state.dataset.status = 'error'
    state.textContent = 'Verification rule required'
    get('verify-result').textContent = 'Select “Include verification” to restore the rule.'
    return
  }
  try {
    if (verification && reservedRole(verification.roleId)) throw new SetupError('Choose a role outside staff and testing.')
    const settings = { ...COMMUNITY_CONFIG, verification }
    const plan = planVerification(draft, settings, {
      accepted, bot: account.value === 'bot', roleIds,
    }, modules)
    state.dataset.status = plan.status
    if (plan.status === 'disabled') {
      state.textContent = 'Verification disabled'
      get('verify-result').textContent = 'No role will be assigned.'
      return { verification }
    }
    get('rules-title').textContent = '# ' + plan.channelName
    if (modules && (plan.status === 'pending' || plan.status === 'assigned')) {
      try {
        const blocker = verificationBlocker(draft, settings, { fixture: PERMISSION_FIXTURE, threads: THREAD_SCENARIOS })
        if (blocker) {
          state.dataset.status = 'error'
          state.textContent = 'Role assignment blocked'
          get('verify-result').textContent = blocker + ' No role assigned.'
          return { verification }
        }
      } catch {
        state.dataset.status = 'error'
        state.textContent = 'Permission check unavailable'
        get('verify-result').textContent = 'Check the permission and thread samples against this draft. No role assigned.'
        return { verification }
      }
    }
    roleIds = plan.roleIds
    state.textContent = {
      pending: 'Waiting for confirmation',
      assigned: 'Rules accepted',
      'already-assigned': 'Role already assigned',
      skipped: 'Bot account skipped',
    }[plan.status]
    get('verify-result').textContent = {
      pending: 'Accept the rules to receive ' + plan.roleName + '.',
      assigned: 'Hypothetical assignment · Added ' + plan.roleName + ' to this sample member.',
      'already-assigned': 'The member keeps ' + plan.roleName + '. No duplicate role added.',
      skipped: 'No role assigned.',
    }[plan.status]
    accept.disabled = plan.status === 'skipped'
    accept.textContent = plan.status === 'assigned' || plan.status === 'already-assigned' ? 'Confirm again' : 'Accept rules'
    return { verification }
  } catch (error) {
    state.dataset.status = 'error'
    state.textContent = error instanceof SetupError ? error.message : 'Unable to simulate verification.'
  }
}

function reservedRole(id: string) {
  return administration?.staffRoleIds.includes(id) || id === administration?.testerRoleId
}

export function updateVerification(config: Config, options: HTMLOptionsCollection, changed: () => void) {
  const previous = draft ? { rulesChannelId: channel.value, roleId: role.value } : original
  draft = config
  channel.replaceChildren(new Option('Select a channel', ''))
  for (const option of Array.from(options)) channel.add(new Option(option.text, option.value))
  role.replaceChildren(new Option('Select a role', ''))
  for (const item of config.roles) {
    if (!restrictedRole(config, item.id) && !reservedRole(item.id)) role.add(new Option(item.name, item.id))
  }
  function restore(value: Community['verification']) {
    select(channel, value?.rulesChannelId ?? '')
    select(role, value?.roleId ?? '')
    restart()
  }
  restore(previous)
  enabled.onchange = channel.onchange = role.onchange = () => {
    restart()
    changed()
  }
  get('restore-verification').onclick = () => {
    enabled.checked = !!original
    restore(original)
    changed()
  }
}

export function verificationChanged() {
  if (!enabled.checked) return !!original
  return channel.value !== original?.rulesChannelId || role.value !== original?.roleId
}

export function verificationDraft() {
  if (modules?.verification && !enabled.checked) {
    return { issue: 'Export blocked. Select “Include verification” in Verification or disable verification in bot.json and rebuild.', field: enabled }
  }
  if (!validated) {
    const missingRole = !role.value || reservedRole(role.value) || restrictedRole(draft, role.value) ||
      !draft.roles.some(item => item.id === role.value)
    const field = channel.value && missingRole ? role : channel
    const label = field === role ? 'Member role' : 'Rules channel'
    return { issue: 'Export blocked. Check ' + label + ' in Verification. ' + state.textContent, field }
  }
  return { settings: validated, issue: '' }
}

account.onchange = restart
accept.onclick = () => { validated = render(true) }
startOver.onclick = restart
