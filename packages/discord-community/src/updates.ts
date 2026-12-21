import { safe } from './messages.ts'
import { z } from 'zod'
import { requireExtensionWrite, SetupError, type Extensions } from '@reaperdxni/discord-core'
import {
  assessUpdateDelivery, previewUpdate, updateInput, type UpdateContext, type UpdateInput, type UpdatePreview,
} from './update-policy.ts'

export const updateStatuses = ['Draft', 'Reviewed', 'Scheduled', 'Published', 'Cancelled'] as const
export type UpdateStatus = typeof updateStatuses[number]

const sequence = z.int().positive()
const timestamp = z.int().nonnegative()
const profile = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).refine(id => id !== 'bot')
const metadata = { id: sequence, revision: sequence, at: timestamp, actor: profile }
const input = updateInput
const template = z.strictObject({
  ...metadata, type: z.literal('template'), name: updateInput.shape.title.max(80), input,
})
export const updateEvent = z.discriminatedUnion('type', [
  template,
  z.strictObject({ ...metadata, type: z.literal('create'), input }),
  z.strictObject({ ...metadata, type: z.literal('edit'), input }),
  z.strictObject({ ...metadata, type: z.literal('review') }),
  z.strictObject({ ...metadata, type: z.literal('schedule'), scheduledAt: timestamp }),
  z.strictObject({ ...metadata, type: z.literal('publish') }),
  z.strictObject({ ...metadata, type: z.literal('cancel') }),
])
export const updateState = z.strictObject({ version: z.literal(1), events: z.array(updateEvent) })
export type UpdateState = z.infer<typeof updateState>
export type UpdateEvent = z.infer<typeof updateEvent>
export type UpdateTemplate = z.infer<typeof template>
type DraftEvent = Exclude<UpdateEvent, UpdateTemplate>
type Change = Exclude<DraftEvent, { type: 'create' }>
type WithoutMetadata<T> = T extends unknown ? Omit<T, keyof typeof metadata> : never
type Action = WithoutMetadata<z.input<typeof updateEvent>>

export type ManagedUpdate = {
  id: number
  label: string
  input: z.output<typeof updateInput>
  revision: number
  status: UpdateStatus
  createdBy: string
  createdAt: number
  updatedAt: number
  reviewedBy: string | null
  reviewedAt: number | null
  scheduledAt: number | null
  publishedAt: number | null
  due: boolean
}

export function updateAudit({ type, id, revision, actor, at }: UpdateEvent) {
  return { type, id, revision, actor, at }
}

export function updateLabel(id: number) {
  if (!sequence.safeParse(id).success) throw new SetupError('Update unavailable.')
  return 'UPD-' + String(id).padStart(4, '0')
}

export type Updates = {
  saveTemplate(actor: string, name: string, input: UpdateInput): number
  templates(actor: string): UpdateTemplate[]
  create(actor: string, input: UpdateInput): number
  edit(actor: string, id: number, revision: number, input: UpdateInput): void
  preview(actor: string, inputOrId: UpdateInput | number): UpdatePreview
  review(actor: string, id: number, revision: number): void
  schedule(actor: string, id: number, revision: number, scheduledAt: number): void
  // Explicit simulation for both immediate publication and a single due schedule.
  publish(actor: string, id: number, revision: number): void
  cancel(actor: string, id: number, revision: number): void
  manage(actor: string, id?: number): ManagedUpdate[]
  history(actor: string, id: number): DraftEvent[]
  audit(actor: string): ReturnType<typeof updateAudit>[]
}

type Item = {
  input: ManagedUpdate['input']
  status: UpdateStatus
  review: Extract<UpdateEvent, { type: 'review' }> | null
  scheduledAt: number | null
  history: DraftEvent[]
}

// Use the parsed fields in canonical order. Changing just the notification
// audience must not permit a second copy of the same post in the same channel.
function signature({ channelId, kind, version, title, body, sections }: Item['input']) {
  return safe(JSON.stringify([channelId, kind, version, title, body, sections]))
}

function checkTransition(item: Item, event: Change) {
  const { status, scheduledAt } = item
  if (status === 'Published' || status === 'Cancelled') throw new SetupError('This update is already final.')
  switch (event.type) {
    case 'edit':
      if (JSON.stringify(item.input) === JSON.stringify(event.input)) throw new SetupError('This draft is unchanged.')
      break
    case 'review':
      if (status !== 'Draft') throw new SetupError('Review a draft only once per revision.')
      break
    case 'schedule':
      if (status !== 'Reviewed') throw new SetupError('Review this draft before scheduling.')
      if (event.scheduledAt <= event.at) throw new SetupError('Choose a future publication time.')
      break
    case 'publish':
      if (status === 'Scheduled' && scheduledAt !== null) {
        if (event.at < scheduledAt) throw new SetupError('This scheduled update is not due yet.')
      } else if (status !== 'Reviewed') throw new SetupError('Review this draft before publication.')
      break
  }
}

// Only trusted storage may restore snapshots. Replay validates the original
// sequence and timing without retroactively applying today's channel permissions.
// Browser imports must replay actor commands through the service instead.
export function restoreUpdates(context: UpdateContext, muted: (actor: string) => boolean,
  now: () => number, extensions: Extensions | undefined, state: unknown) {
  const events: UpdateEvent[] = []
  const templates: UpdateTemplate[] = []
  const names = new Set<string>()
  const items: Item[] = []
  const submissions = new Map<string, number>()

  function authorize(actor: string, write = false) {
    const matches = context.permissions.members.filter(member => member.id === actor)
    const staff = context.administration?.staffRoleIds
    if (!profile.safeParse(actor).success || matches.length !== 1 || !staff?.some(roleId =>
      matches[0].roleIds.includes(roleId) && context.layout.roles.some(role => role.id === roleId))) {
      throw new SetupError('Choose an active staff profile.')
    }
    if (matches[0].timedOut || muted(actor)) throw new SetupError('Staff actions are unavailable during a timeout.')
    if (write) requireExtensionWrite(extensions, 'updates')
  }

  function lookup(id: number) {
    const item = Number.isSafeInteger(id) && id > 0 ? items[id - 1] : undefined
    if (!item) throw new SetupError('Update unavailable.')
    return item
  }

  function checkTime(at: number) {
    if (!timestamp.safeParse(at).success || at < (events.at(-1)?.at ?? 0)) throw new SetupError('Check the update clock.')
    return at
  }

  function validateDelivery(input: Item['input'], requirePosting: boolean) {
    const delivery = assessUpdateDelivery(context, input)
    // Keep valid drafts editable when the bot cannot post. An unsafe role
    // reference, unlike a missing bot grant, must never enter a new draft.
    if (!delivery.canPost && (requirePosting || delivery.checks.some(c => c.permission === 'NotificationRole' && !c.allowed))) {
      throw new SetupError('Update delivery blocked. ' + delivery.reason)
    }
  }

  function applyChange(item: Item, event: Change, replay: boolean) {
    if (event.revision !== item.history.length + 1) throw new SetupError('Review the latest update revision first.')
    checkTransition(item, event)
    if (!replay && event.type !== 'cancel') {
      if (event.type === 'edit') validateDelivery(event.input, false)
      else validateDelivery(item.input, true)
    }
    switch (event.type) {
      case 'edit':
        submissions.delete(signature(item.input))
        submissions.set(signature(event.input), event.id)
        item.input = event.input
        item.review = null
        item.scheduledAt = null
        item.status = 'Draft'
        break
      case 'review':
        item.review = event
        item.status = 'Reviewed'
        break
      case 'schedule':
        item.scheduledAt = event.scheduledAt
        item.status = 'Scheduled'
        break
      case 'publish':
        item.status = 'Published'
        break
      case 'cancel':
        submissions.delete(signature(item.input))
        item.status = 'Cancelled'
        break
    }
    item.history.push(event)
  }

  function apply(event: UpdateEvent, replay: boolean) {
    const { id, revision, at } = event
    checkTime(at)
    if (event.type === 'create' || event.type === 'edit') {
      const owner = submissions.get(signature(event.input))
      if (owner !== undefined && owner !== id) throw new SetupError('This update already exists in that channel.')
    }
    if (event.type === 'template') {
      if (id !== templates.length + 1 || revision !== 1) throw new SetupError('Invalid template sequence.')
      const name = event.name.normalize('NFKC').toLowerCase()
      if (names.has(name)) throw new SetupError('A template with that name already exists.')
      if (!replay) validateDelivery(event.input, false)
      names.add(name)
      templates.push(event)
    } else if (event.type === 'create') {
      if (id !== items.length + 1 || revision !== 1) throw new SetupError('Invalid update sequence.')
      if (!replay) validateDelivery(event.input, false)
      submissions.set(signature(event.input), id)
      items.push({ input: event.input, status: 'Draft', review: null, scheduledAt: null, history: [event] })
    } else {
      applyChange(lookup(id), event, replay)
    }
    events.push(event)
  }

  const parsed = updateState.safeParse(state)
  if (!parsed.success) throw new SetupError('Invalid update history.')
  try {
    for (const event of parsed.data.events) apply(event, true)
  } catch {
    throw new SetupError('Invalid update history.')
  }

  function record(actor: string, id: number, expected: number, action: Action) {
    authorize(actor, true)
    if (action.type !== 'create' && action.type !== 'template' && lookup(id).history.length !== expected) {
      throw new SetupError('Review the latest update revision first.')
    }
    const result = updateEvent.safeParse({ ...action, id, actor, revision: expected + 1, at: checkTime(now()) })
    if (!result.success) throw new SetupError('Check the update fields, text limits, mentions and schedule.')
    apply(result.data, false)
    return id
  }

  const service: Updates = {
    saveTemplate: (actor, name, input) => record(actor, templates.length + 1, 0, { type: 'template', name, input }),
    templates(actor) {
      authorize(actor)
      return structuredClone(templates)
    },
    create: (actor, input) => record(actor, items.length + 1, 0, { type: 'create', input }),
    edit(actor, id, revision, input) { record(actor, id, revision, { type: 'edit', input }) },
    review(actor, id, revision) { record(actor, id, revision, { type: 'review' }) },
    schedule(actor, id, revision, scheduledAt) { record(actor, id, revision, { type: 'schedule', scheduledAt }) },
    publish(actor, id, revision) { record(actor, id, revision, { type: 'publish' }) },
    cancel(actor, id, revision) { record(actor, id, revision, { type: 'cancel' }) },
    preview(actor, inputOrId) {
      authorize(actor, typeof inputOrId !== 'number')
      return previewUpdate(context, typeof inputOrId === 'number' ? lookup(inputOrId).input : inputOrId)
    },
    manage(actor, id) {
      authorize(actor)
      const at = checkTime(now())
      return (id === undefined ? items : [lookup(id)]).map(({ input, status, review, scheduledAt, history }) => {
        const first = history[0]
        const latest = history.at(-1)!
        return {
          id: first.id, label: updateLabel(first.id), input: structuredClone(input), status, revision: latest.revision,
          createdBy: first.actor, createdAt: first.at, updatedAt: latest.at,
          reviewedBy: review?.actor ?? null, reviewedAt: review?.at ?? null, scheduledAt,
          publishedAt: status === 'Published' ? latest.at : null,
          due: status === 'Scheduled' && scheduledAt !== null && at >= scheduledAt,
        }
      })
    },
    history(actor, id) {
      authorize(actor)
      return structuredClone(lookup(id).history)
    },
    audit(actor) {
      authorize(actor)
      return events.map(updateAudit)
    },
  }
  return { service, snapshot: (): UpdateState => structuredClone({ version: 1, events }) }
}

export function createUpdates(context: UpdateContext, muted: (actor: string) => boolean,
  now: () => number, extensions?: Extensions): Updates {
  return restoreUpdates(context, muted, now, extensions, { version: 1, events: [] }).service
}
