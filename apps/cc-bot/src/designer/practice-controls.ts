import { validCaseText, type Casebook } from '@reaperdxni/discord-moderation'
import { node } from './dom.ts'

export const cancelled = Symbol('cancelled')
export type ActionResult = typeof cancelled | string | void | { announcement: string, focus?: string }
export type Button = (label: string, run: () => ActionResult, style?: string, refresh?: boolean) => HTMLButtonElement

type Decision = { question: string, commit: () => ActionResult }

export function decisionButton(button: Button, label: string, prepare: () => Decision, style?: string) {
  const control = button(label, () => {
    const { question, commit } = prepare()
    if (!confirm(question) || !control.isConnected || control.disabled || control.closest('[hidden]')) return cancelled
    return commit()
  }, style)
  return control
}

export function clockQuestion(from: number, to: number) {
  return 'Advance the shared clock from minute ' + from + ' to minute ' + to + '? You cannot rewind it.\n\n' +
    'Events may start, polls and giveaway entries may close, and timeouts may expire. ' +
    'Scheduled updates may become due but will still need confirmation.'
}

export function clockButton(button: Button, cases: Casebook, actor: string, deadline: number) {
  const minutes = deadline - cases.minute
  return decisionButton(button, 'Advance clock by ' + minutes + ' min', () => ({
    question: clockQuestion(cases.minute, deadline),
    commit: () => {
      cases.advance(actor, minutes)
      return { announcement: 'Shared clock advanced to minute ' + cases.minute + '.' }
    },
  }), 'quiet')
}

export class PracticeFieldError extends Error {
  control: Control
  constructor(control: Control, message: string) {
    super(message)
    this.control = control
  }

  show() {
    const field = this.control
    const feedback = node('small', this.message)
    feedback.id = 'practice-field-error'
    field.closest('label')!.after(feedback)
    field.setAttribute('aria-invalid', 'true')
    field.setAttribute('aria-describedby', [feedback.id, field.getAttribute('aria-describedby')].filter(Boolean).join(' '))
    field.addEventListener('input', clearFieldError, { once: true })
    field.focus({ preventScroll: true })
    field.scrollIntoView({ block: 'center' })
  }
}

export function clearFieldError() {
  const field = document.querySelector('[aria-describedby~="practice-field-error"]')
  if (!field) return
  field.removeEventListener('input', clearFieldError)
  field.removeAttribute('aria-invalid')
  const help = field.getAttribute('aria-describedby')?.split(' ').filter(id => id !== 'practice-field-error').join(' ')
  if (help) field.setAttribute('aria-describedby', help)
  else field.removeAttribute('aria-describedby')
  document.getElementById('practice-field-error')?.remove()
}

export function readText(control: HTMLInputElement, label: string) {
  if (!validCaseText(control.value)) throw new PracticeFieldError(control, 'Enter ' + label + ' (1–500 characters on one line).')
  return control.value
}

// Only lock the composer. History, access checks and the shared clock stay available.
export function disableControls(card: HTMLElement, except?: HTMLElement) {
  for (const control of card.querySelectorAll('button, input, select, textarea')) {
    if (control !== except) control.setAttribute('disabled', '')
  }
}

export function field(label: string, control: HTMLElement) {
  const item = node('label', label)
  item.append(control)
  return item
}

export function input(limit: number, hint: string) {
  const box = node('input')
  box.maxLength = limit
  box.placeholder = hint
  box.autocomplete = 'off'
  return box
}

export function message(hint: string) {
  const box = node('textarea')
  box.rows = 3
  box.maxLength = 1500
  box.placeholder = hint
  return box
}

export function panel(title: string) {
  const card = node('div', '', 'practice-card')
  card.append(node('h2', title))
  return card
}

// Unsent fields belong to the browser session only, outside the serialized action log.
const drafts = new Map<string, string[]>()
const pending = new Set<string>()
const editorDefaults = new Map<string, string>()
type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement

export function resetDrafts() {
  drafts.clear()
  pending.clear()
  editorDefaults.clear()
}

export function hasDrafts() {
  return pending.size > 0
}

// Protection rules and update sections have their own per-profile editors.
// Compare them with their initial fields without keeping a second copy of user input.
export function checkEditorDraft(actor: string, name: string, editor: Element | null) {
  if (!editor) return
  const key = JSON.stringify([actor, name])
  const fields = editor.querySelectorAll<Control>('input, textarea, select')
  const value = JSON.stringify(Array.from(fields, control =>
    control instanceof HTMLInputElement && control.type === 'checkbox' ? control.checked : control.value))
  if (!editorDefaults.has(key)) editorDefaults.set(key, value)
  if (value === editorDefaults.get(key)) pending.delete(key)
  else pending.add(key)
}

export function remember(actor: string, form: string, ...controls: Control[]) {
  const key = JSON.stringify([actor, form])
  const values = drafts.get(key)
  const initial = controls.map(control => control.value)
  const preference = ['moderation-member', 'case-filters', 'knowledge-search', 'suggestion-search'].includes(form)
  controls.forEach((control, index) => {
    control.autocomplete = 'off'
    if (values) control.value = values[index]
    control.addEventListener('input', () => {
      const current = controls.map(item => item.value)
      drafts.set(key, current)
      if (!preference && current.some((value, i) => value !== initial[i])) pending.add(key)
      else pending.delete(key)
    })
  })
  // Call only after a successful submission.
  return () => {
    drafts.delete(key)
    pending.delete(key)
  }
}
