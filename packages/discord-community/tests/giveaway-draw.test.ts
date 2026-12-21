import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SetupError } from '@reaperdxni/discord-core'
import { secureRandomIndex, selectWinners } from '../src/giveaway-draw.ts'

test('each ordered pair is reachable exactly once across all possible indices for a three-person draw', () => {
  const members = ['a', 'b', 'c']
  const outcomes = new Set<string>()
  for (let first = 0; first < 3; first++) {
    for (let second = 0; second < 2; second++) {
      const bounds: number[] = []
      const winners = selectWinners(members, 2, limit => {
        bounds.push(limit)
        return limit === 3 ? first : second
      })
      assert.deepEqual(bounds, [3, 2])
      assert.notEqual(winners[0], winners[1])
      outcomes.add(winners.join(''))
    }
  }
  assert.deepEqual([...outcomes].sort(), ['ab', 'ac', 'ba', 'bc', 'ca', 'cb'])
  assert.deepEqual(members, ['a', 'b', 'c'])
})

test('default selection uses Web Crypto, rejecting the partial interval and failing closed when unavailable', t => {
  const samples = [0xffffffff, 5, 0]
  const source = t.mock.method(globalThis.crypto, 'getRandomValues', (buffer: Uint32Array) => {
    buffer[0] = samples.shift()!
    return buffer
  })
  assert.deepEqual(selectWinners(['a', 'b', 'c'], 2), ['c', 'a'])
  assert.equal(samples.length, 0)
  source.mock.mockImplementation(() => { throw new Error('test failure') })
  assert.throws(() => secureRandomIndex(2), { message: 'Secure randomness is unavailable. Try the draw again later.' })
  source.mock.restore()
  assert.equal(secureRandomIndex(1), 0)
  for (const limit of [0, -1, 0.1, NaN, Infinity, 2 ** 32 + 1]) {
    assert.throws(() => secureRandomIndex(limit), SetupError)
  }
})

test('invalid inputs never consume randomness and a bad selection leaves the source unchanged', () => {
  const fail = () => assert.fail('Unexpected random selection')
  const pool = ['a', 'b']
  for (const count of [0, -1, 0.5, 3, NaN, Infinity]) assert.throws(() => selectWinners(pool, count, fail), SetupError)
  assert.throws(() => selectWinners(['a', 'a'], 1, fail), SetupError)
  for (const bad of [1, -1, 0.5, NaN, Infinity]) {
    assert.throws(() => selectWinners(pool, 2, limit => limit === 2 ? 0 : bad), /Invalid giveaway selection/)
  }
  assert.deepEqual(pool, ['a', 'b'])
})
