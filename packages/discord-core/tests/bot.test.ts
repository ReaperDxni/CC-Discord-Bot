import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  botModuleIds, parseBotConfig, parseBotMarker, serializeBotConfig, SetupError,
} from '@reaperdxni/discord-core'

const mixed = readFileSync(new URL('./fixtures/bot-v1.json', import.meta.url), 'utf8')
const config = parseBotConfig(mixed)
const administration = { staffRoleIds: ['host'], testerRoleId: 'tester' }
const marker = { autoLink: true, botManagement: true, administration }

test('version 1 preserves all seven switches and serializes in canonical module order', () => {
  assert.deepEqual(botModuleIds, ['welcome', 'verification', 'tickets', 'moderation', 'events', 'polls', 'playtesting'])
  assert.deepEqual(Object.keys(config.modules), botModuleIds)
  for (const id of botModuleIds) assert.equal(config.modules[id], id !== 'tickets')
  const modules = Object.fromEntries(Object.entries(config.modules).reverse())
  assert.equal(serializeBotConfig(parseBotConfig(JSON.stringify({ modules, version: 1 }))), mixed)
  assert.throws(() => serializeBotConfig({ ...config, ...{ extra: true } }), SetupError)
})

test('unknown, missing, duplicated or non-boolean module values are rejected', () => {
  for (const id of botModuleIds) {
    for (const value of [undefined, 'true', null, [], {}, 0, 1]) {
      const modules = { ...config.modules, [id]: value }
      assert.throws(() => parseBotConfig(JSON.stringify({ ...config, modules })), SetupError)
    }
  }
  for (const value of [null, [], {}, { modules: config.modules }, { version: 1 },
    { ...config, version: 2 }, { ...config, version: '1' }, { ...config, extra: true },
    { ...config, modules: { ...config.modules, unknown: false } }]) {
    assert.throws(() => parseBotConfig(JSON.stringify(value)), SetupError)
  }
  assert.throws(() => parseBotConfig(mixed.replace('"tickets"', '"tick\\u0065ts": true, "tickets"')), /Duplicate/)
  assert.throws(() => parseBotConfig(mixed.replace('"tickets"', '"__proto__": true, "tickets"')), SetupError)
  assert.throws(() => parseBotConfig('{'), /Invalid JSON/)
})

test('only an explicit opt-in requires linked administration', () => {
  for (const value of [{}, { autoLink: true }, { botManagement: false }, { administration: true, other: 1 }]) {
    assert.equal(parseBotMarker(JSON.stringify(value)), undefined)
  }
  assert.deepEqual(parseBotMarker(JSON.stringify(marker)), administration)
  assert.deepEqual(parseBotMarker(JSON.stringify({ ...marker, administration: { staffRoleIds: ['host'] } })),
    { staffRoleIds: ['host'] })
  for (const value of [null, [], 'true', { botManagement: null }, { botManagement: 'true' },
    { ...marker, autoLink: false }, { botManagement: true, administration }, { ...marker, extra: false },
    { botManagement: true, autoLink: true }]) {
    assert.throws(() => parseBotMarker(JSON.stringify(value)), SetupError)
  }
  for (const roles of [{}, null, { staffRoleIds: [] }, { staffRoleIds: 'host' },
    { staffRoleIds: ['host', 'host'] }, { staffRoleIds: ['host'], testerRoleId: 'host' },
    { staffRoleIds: ['bad id'] }, { staffRoleIds: ['a'.repeat(65)] },
    { ...administration, testerRoleId: '@bot' }, { ...administration, other: [] }]) {
    assert.throws(() => parseBotMarker(JSON.stringify({ ...marker, administration: roles })), SetupError)
  }
  assert.throws(() => parseBotMarker('{"botManagement":false,"botManagement":true}'), /Duplicate/)
})

test('both parsers enforce 8192 UTF-8 bytes including whitespace and multibyte characters', () => {
  const markerText = JSON.stringify({ label: '🌿' })
  for (const [parse, source] of [[parseBotMarker, markerText], [parseBotConfig, mixed]] as const) {
    const exact = source + ' '.repeat(8192 - Buffer.byteLength(source))
    assert.doesNotThrow(() => parse(exact))
    assert.throws(() => parse(exact + ' '), /8192/)
  }
})
