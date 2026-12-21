import assert from 'node:assert/strict'
import test from 'node:test'
import {
  extensionIds, ModuleDisabled, parseExtensions, requireExtensionWrite, requireModuleWrite, SetupError,
} from '@reaperdxni/discord-core'

test('extension configuration rejects unknown, duplicate and malformed switches', () => {
  for (const body of ['"__proto__":true', '"bugs":0', '"other":true', '"bugs":true,"bugs":false']) {
    assert.throws(() => parseExtensions('{"version":1,"modules":{' + body + '}}'), SetupError)
  }
  assert.throws(() => parseExtensions('{"version":2,"modules":{}}'), SetupError)
})

test('only explicitly enabled extensions pass the switch gate and retired writes always fail', () => {
  assert.throws(() => requireModuleWrite(undefined, 'playtesting'), ModuleDisabled)
  for (const id of extensionIds) {
    const settings = parseExtensions(JSON.stringify({ version: 1, modules: { [id]: true } }))
    assert.throws(() => requireExtensionWrite(undefined, id), ModuleDisabled)
    assert.throws(() => requireExtensionWrite(parseExtensions(), id), ModuleDisabled)
    requireExtensionWrite(settings, id)
    for (const other of extensionIds) {
      if (other !== id) assert.throws(() => requireExtensionWrite(settings, other), ModuleDisabled)
    }
  }
})
