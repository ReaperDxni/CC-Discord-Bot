import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  activeBotModuleIds, buildBotModuleStatuses, parseBotConfig, serializeBotConfig, type BotDiagnostic,
} from '@reaperdxni/discord-core'

const mixed = readFileSync(new URL('./fixtures/bot-v1.json', import.meta.url), 'utf8')
const warning: BotDiagnostic = {
  code: 'delivery', target: 'announcements', severity: 'warning', moduleIds: ['events', 'polls'],
  message: 'The bot cannot post announcements.', recommendation: 'Review Send Messages in announcements.',
}
const error: BotDiagnostic = {
  code: 'missing-role', target: 'host', severity: 'error', moduleIds: ['tickets', 'events'],
  message: 'The host role is missing.', recommendation: 'Check the configured host role ID.',
}

test('mixed switches produce six active statuses in canonical order without findings', () => {
  const config = parseBotConfig(mixed)
  const statuses = buildBotModuleStatuses(config, [])
  assert.deepEqual(statuses, activeBotModuleIds.map(id => ({
    id, enabled: id !== 'tickets', readiness: id === 'tickets' ? 'disabled' : 'ready', diagnostics: [],
  })))
})

test('disabled takes precedence over errors and errors over warnings, retaining relevant findings in order', () => {
  const statuses = buildBotModuleStatuses(parseBotConfig(mixed), [warning, error, { ...error, moduleIds: [] }])
  assert.deepEqual(statuses.map(status => [status.id, status.readiness, status.diagnostics]), [
    ['welcome', 'ready', []],
    ['verification', 'ready', []],
    ['tickets', 'disabled', [error]],
    ['moderation', 'ready', []],
    ['events', 'blocked', [warning, error]],
    ['polls', 'warning', [warning]],
  ])
})

test('status calculation leaves diagnostics and the canonical V1 file unchanged across calls', () => {
  const config = parseBotConfig(mixed)
  const diagnostics = [error, warning] as const
  const original = structuredClone(diagnostics)
  const first = buildBotModuleStatuses(config, diagnostics)
  assert.deepEqual(buildBotModuleStatuses(config, diagnostics), first)
  assert.deepEqual(diagnostics, original)
  assert.equal(serializeBotConfig(config), mixed)
})
