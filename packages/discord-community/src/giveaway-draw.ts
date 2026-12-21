import { SetupError } from '@reaperdxni/discord-core'

export type RandomIndex = (upperExclusive: number) => number

// Accept only whole multiples of the pool size so every index has the same number of samples.
export function secureRandomIndex(upperExclusive: number): number {
  const range = 2 ** 32
  if (!Number.isInteger(upperExclusive) || upperExclusive < 1 || upperExclusive > range) {
    throw new SetupError('Invalid giveaway pool size.')
  }
  const limit = range - range % upperExclusive
  const sample = new Uint32Array(1)
  try {
    do {
      globalThis.crypto.getRandomValues(sample)
    } while (sample[0] >= limit)
  } catch {
    throw new SetupError('Secure randomness is unavailable. Try the draw again later.')
  }
  return sample[0] % upperExclusive
}

// Partial Fisher–Yates on a copy. Nothing is committed until every selection succeeds.
export function selectWinners(eligible: readonly string[], count: number, randomIndex: RandomIndex = secureRandomIndex) {
  if (!Number.isSafeInteger(count) || count < 1 || new Set(eligible).size !== eligible.length) {
    throw new SetupError('Invalid giveaway pool or winner count.')
  }
  if (eligible.length < count) {
    throw new SetupError('Not enough eligible participants. Need ' + count + ', found ' + eligible.length + '.')
  }
  const pool = eligible.slice()
  const winners: string[] = []
  while (winners.length < count) {
    const index = randomIndex(pool.length)
    if (!Number.isInteger(index) || index < 0 || index >= pool.length) {
      throw new SetupError('Invalid giveaway selection. Try the draw again.')
    }
    winners.push(pool[index])
    pool[index] = pool.at(-1)!
    pool.pop()
  }
  return winners
}
