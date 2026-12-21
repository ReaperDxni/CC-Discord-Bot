import assert from 'node:assert/strict'
import { SetupError, type BotModuleId } from '@reaperdxni/discord-core'
import type { PracticeBot } from '../src/practice.ts'
import type { localCommunity } from '../src/database/community.ts'

export function managed(...disabled: BotModuleId[]): PracticeBot {
  const bot: PracticeBot = {
    administration: { staffRoleIds: ['role-cc-moderator'] },
    config: { version: 1, modules: {
      welcome: true, verification: true, tickets: true, moderation: true, events: true, polls: true, playtesting: true,
    } },
  }
  for (const id of disabled) bot.config.modules[id] = false
  return bot
}

export const exercises = ['tickets', 'moderation', 'events', 'polls'] as const
type Actions = Omit<ReturnType<typeof localCommunity>, 'acceptRules' | 'view' | 'transcript' | 'knowledge' | 'bugs' | 'suggestions' | 'giveaways' | 'selfRoles' | 'updates'>

// Run the same denial checks against both adapters, including secondary actions on record #1.
export function checkDenied(service: Actions, id: typeof exercises[number]) {
  const actions = {
    tickets: [
      () => service.open('guest', { category: 'Support', subject: 'Map', message: 'Where?' }),
      () => service.act('helper', 1, { type: 'claim' }),
      () => service.act('helper', 1, { type: 'release' }),
      () => service.act('guest', 1, { type: 'reply', message: 'Update' }),
      () => service.act('helper', 1, { type: 'close', message: 'Done' }),
      () => service.act('helper', 1, { type: 'reopen' }),
    ],
    moderation: [
      () => service.issue('helper', 'guest', { type: 'warning', reason: 'Reminder' }),
      () => service.issue('helper', 'guest', { type: 'timeout', minutes: 1, reason: 'Break' }),
      () => service.revoke('helper', 1, 'Resolved'),
      () => service.report('guest', 'sample', 'Repeated posts'),
      () => service.claim('helper', 1),
      () => service.investigate('helper', 1, 'Reviewed'),
      () => service.resolve('helper', 1, { type: 'warning', reason: 'Reminder' }),
      () => service.appeal('guest', 1, 'New evidence'),
      () => service.reviewAppeal('helper', 1, { type: 'overturned', reason: 'Corrected' }),
    ],
    events: [
      () => service.schedule('helper', { title: 'Weekend', startsIn: 10, capacity: 1 }),
      () => service.register('guest', 1),
      () => service.leave('guest', 1),
      () => service.cancel('helper', 1),
    ],
    polls: [
      () => service.ask('helper', { question: 'Choose', options: ['A', 'B'], closesIn: 5 }),
      () => service.vote('guest', 1, 0),
      () => service.vote('guest', 1, null),
      () => service.close('helper', 1),
    ],
  }
  for (const action of actions[id]) {
    assert.throws(action, error => error instanceof SetupError && error.message.includes(id + ' module is disabled'))
  }
}
