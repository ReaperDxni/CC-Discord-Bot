import { z } from 'zod'
import { SetupError } from './errors.ts'
import type { PermissionFixture } from './permission-fixture.ts'
import type { ChannelDecisions, Decision } from './permission-model.ts'
import { id, readJson, type Config } from './schema.ts'

const threadSchema = z.strictObject({
  id, channelId: id, visibility: z.enum(['public', 'private']),
  memberIds: z.array(id).max(51).refine(ids => new Set(ids).size === ids.length),
  archived: z.boolean().optional(), locked: z.boolean().optional(),
  checkBotReply: z.boolean().optional(),
})
const list = z.array(threadSchema).max(250)
export type ThreadScenario = z.infer<typeof threadSchema>

export function parseThreads(source: string) {
  const input = readJson(source, 131072, 'Thread scenarios exceed 128 KiB.')
  const result = z.strictObject({ version: z.literal(1), threads: list }).safeParse(input)
  if (!result.success) throw new SetupError('Invalid version 1 thread scenarios. Check fields, IDs and limits.')
  return result.data.threads
}

export function bindThreads(config: Config, fixture: PermissionFixture, input: ThreadScenario[]) {
  const result = list.safeParse(input)
  if (!result.success) throw new SetupError('Invalid thread scenarios.')
  const members = new Set(['bot', ...fixture.members.map(person => person.id)])
  const channels = new Map(config.categories.flatMap(c => c.channels).map(c => [c.id, c.type]))
  const ids = new Set<string>()
  const groups = new Map<string, ThreadScenario[]>()
  for (const thread of result.data) {
    if (ids.has(thread.id)) throw new SetupError('Duplicate thread ID.')
    ids.add(thread.id)
    const type = channels.get(thread.channelId)
    if (!type || type === 'voice' || type === 'stage') throw new SetupError('Invalid thread parent channel.')
    if (thread.visibility === 'private' && type !== 'text') throw new SetupError('Private threads require a text channel.')
    if (thread.memberIds.some(id => !members.has(id))) throw new SetupError('Unknown thread member ID.')
    if (!groups.has(thread.channelId)) groups.set(thread.channelId, [])
    groups.get(thread.channelId)!.push(thread)
  }
  return groups
}

export function threadAccess(thread: ThreadScenario, memberId: string, parent: ChannelDecisions) {
  const canManage = parent.ManageThreads!.allowed
  let view: Decision = { allowed: true, reason: 'Public thread in a visible channel' }
  if (!parent.ViewChannel!.allowed) view = { allowed: false, reason: 'Requires parent ViewChannel' }
  else if (thread.visibility === 'private') {
    if (thread.memberIds.includes(memberId)) view = { allowed: true, reason: 'Private thread member' }
    else if (canManage) view = { allowed: true, reason: 'ManageThreads grants private access' }
    else view = { allowed: false, reason: 'Requires membership or ManageThreads' }
  }
  const hidden = { allowed: false, reason: 'Requires ViewThread' }
  let reply = view.allowed ? parent.SendMessagesInThreads! : hidden
  if (view.allowed && thread.locked && !canManage) {
    reply = { allowed: false, reason: 'Locked thread requires ManageThreads' }
  }
  return {
    id: thread.id, visibility: thread.visibility, archived: !!thread.archived, locked: !!thread.locked,
    wouldUnarchive: !!thread.archived && reply.allowed,
    permissions: {
      ViewThread: view,
      ReadMessageHistory: view.allowed ? parent.ReadMessageHistory! : hidden,
      SendMessagesInThreads: reply,
    },
  }
}
