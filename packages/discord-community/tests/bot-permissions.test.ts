import assert from 'node:assert/strict'
import { test } from 'node:test'
import { botPermissionDiagnostics } from '../src/bot-permissions.ts'
import { checkBotDependencies } from '../src/bot.ts'
import { parseCommunity } from '../src/index.ts'

const community = parseCommunity(JSON.stringify({
  version: 1, welcome: { channelId: 'start', template: 'Private draft {channel:guide} {channel:guide}' },
  verification: { rulesChannelId: 'rules', roleId: 'guest' },
}))

function simulate(permissions: string[]) {
  const modules = { welcome: true, verification: true, tickets: true, moderation: true, events: true, polls: true, playtesting: true }
  const warnings = checkBotDependencies({ version: 1, modules }, { staffRoleIds: ['host'] }, {
    server: JSON.stringify({
      version: 1, server: { name: 'Workshop', description: '' },
      roles: [{ id: 'host', name: 'Host' }, { id: 'guest', name: 'Guest' }],
      categories: [{
        id: 'public', name: 'Public', access: 'standard', roles: [],
        channels: ['start', 'guide', 'rules'].map(id => ({ id, name: id, type: 'text' })),
      }],
    }),
    community: JSON.stringify(community),
    permissions: JSON.stringify({
      version: 1, everyone: ['ViewChannel', 'ReadMessageHistory'],
      roles: [{ id: 'host', permissions: [] }, { id: '@bot', permissions }, { id: 'guest', permissions: [] }],
      members: [], overwrites: [],
    }),
  })
  return botPermissionDiagnostics(community, warnings)
}

test('simulated posting and assignment denials only affect their own modules', () => {
  assert.deepEqual(simulate(['SendMessages', 'ManageRoles']), [])
  const posting = simulate(['ManageRoles'])
  const assignment = simulate(['SendMessages'])
  assert.deepEqual(posting.map(row => [row.code, row.moduleIds]), [['WELCOME_SEND_BLOCKED', ['welcome']]])
  assert.deepEqual(assignment.map(row => [row.code, row.moduleIds]), [['VERIFICATION_ASSIGNMENT_BLOCKED', ['verification']]])
  assert.match(posting[0].recommendation, /SendMessages/)
  assert.match(assignment[0].recommendation, /ManageRoles/)
  assert.ok([...posting, ...assignment].every(row => row.severity === 'warning'))
})

test('onboarding maps destinations and template references independently, including shared channels', () => {
  const warnings = ['start', 'guide', 'rules', 'unknown'].map(target => ({
    code: 'ONBOARDING_CHANNEL_UNAVAILABLE', target, message: 'Unavailable.', recommendation: 'Review access.',
  }))
  const ids = (settings: typeof community) => botPermissionDiagnostics(settings, warnings).map(row => row.moduleIds)
  assert.deepEqual(ids(community), [['welcome'], ['welcome'], ['verification'], []])
  assert.deepEqual(ids({ ...community, verification: undefined }), [['welcome'], ['welcome'], [], []])
  for (const rulesChannelId of ['start', 'guide']) {
    const mapped = ids({ ...community, verification: { rulesChannelId, roleId: 'guest' } })
    assert.deepEqual(mapped[rulesChannelId === 'start' ? 0 : 1], ['welcome', 'verification'])
    assert.deepEqual(mapped[2], [])
  }
})

test('draft and thread warnings stay global even when IDs overlap, preserving only safe metadata', () => {
  const warnings = ['MESSAGE_SEND_BLOCKED', 'BOT_THREAD_REOPENS'].map(code => ({
    code, target: 'start', message: 'Review delivery.', recommendation: 'Check the destination.',
  }))
  const input = warnings.map(row => Object.freeze({ ...row, template: community.welcome.template, token: 'private-value' }))
  const result = botPermissionDiagnostics(community, Object.freeze(input))
  assert.deepEqual(result, warnings.map(row => ({ ...row, severity: 'warning', moduleIds: [] })))
  assert.doesNotMatch(JSON.stringify(result), /Private draft|private-value/)
})
