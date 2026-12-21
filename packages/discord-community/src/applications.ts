import { z } from 'zod'
import { SetupError } from '@reaperdxni/discord-core'

function text(max: number) {
  return z.string().trim().min(1).max(max).refine(value =>
    !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(value.replaceAll('\n', '')))
}
const form = z.strictObject({ availability: text(120), motivation: text(1000) })
const decision = z.strictObject({ status: z.enum(['Approved', 'Declined']), reason: text(500) })
type Profile = { id: string, staff: boolean, enrolled: boolean }
export type Application = z.infer<typeof form> & {
  id: number, applicant: string, status: 'Pending' | 'Withdrawn' | 'Approved' | 'Declined',
  reviewer?: string, reason?: string,
}

function applicationHistory(profiles: Profile[], muted: (actor: string) => boolean,
  requests: Map<number, Application>, replaying: () => boolean) {
  const members = new Map(profiles.map(profile => [profile.id, { ...profile }]))
  if (members.size !== profiles.length) throw new SetupError('Duplicate application profile.')
  function profile(actor: string, write = false) {
    if (write && !replaying()) retired()
    const member = members.get(actor)
    if (!member || (write && muted(actor))) throw new SetupError('Choose an active application profile.')
    return member
  }
  function pending(id: number) {
    const request = requests.get(id)
    if (request?.status !== 'Pending') throw new SetupError('Pending application unavailable.')
    return request
  }
  return {
    list(actor: string) {
      const member = profile(actor)
      const staff = member.staff && !muted(actor)
      return Array.from(requests.values()).filter(item => staff || item.applicant === actor)
        .map(item => ({ ...item })).reverse()
    },
    submit(actor: string, input: z.infer<typeof form>) {
      const member = profile(actor, true)
      if (member.staff || member.enrolled) throw new SetupError('Choose a member without staff or tester access.')
      if (Array.from(requests.values()).some(item => item.applicant === actor &&
        (item.status === 'Pending' || item.status === 'Approved'))) {
        throw new SetupError('You already have an active application.')
      }
      const result = form.safeParse(input)
      if (!result.success) throw new SetupError('Enter your availability and a short motivation.')
      const id = requests.size + 1
      requests.set(id, { ...result.data, id, applicant: actor, status: 'Pending' })
      return id
    },
    withdraw(actor: string, id: number) {
      profile(actor, true)
      const request = requests.get(id)
      if (request?.applicant !== actor || request.status !== 'Pending') throw new SetupError('Pending application unavailable.')
      request.status = 'Withdrawn'
    },
    review(actor: string, id: number, input: z.infer<typeof decision>) {
      if (!profile(actor, true).staff) throw new SetupError('Choose a staff profile to review applications.')
      const request = pending(id)
      if (request.applicant === actor) throw new SetupError('Self-review is unavailable.')
      const parsed = decision.safeParse(input)
      if (!parsed.success) throw new SetupError('Choose a decision and give a reason for the applicant.')
      Object.assign(request, parsed.data, { reviewer: actor })
    },
  }
}

type History = ReturnType<typeof applicationHistory>

function retired(): never {
  throw new SetupError('The playtesting module is disabled permanently.')
}

// Keep the original signatures for consumers of the V1 API. Historical records
// can be queried by authorized profiles but never changed in a running session.
export function createApplications(profiles: Profile[], muted: (actor: string) => boolean,
  requests = new Map<number, Application>()): History {
  return applicationHistory(profiles, muted, requests, () => false)
}

// Replay into an isolated collection so even a retained replay callback cannot
// modify the restored view or a persistent collection.
export function restoreApplications(profiles: Profile[], muted: (actor: string) => boolean,
  replay: (commands: Omit<History, 'list'>) => void) {
  const requests = new Map<number, Application>()
  let replaying = true
  const history = applicationHistory(profiles, muted, requests, () => replaying)
  const { submit, withdraw, review } = history
  try {
    replay({ submit, withdraw, review })
  } finally {
    replaying = false
  }
  return history
}
