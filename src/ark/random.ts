// Random numbers. The same seed gives the same numbers on every platform.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {ArkNativeError} from './error.js'
import {type Exact, Fraction} from './exact.js'

const wordSize = 2 ** 32

// The state of the generator, which is xoshiro128**: see
// https://prng.di.unimi.it/
const state = crypto.getRandomValues(new Uint32Array(4))

function rotateLeft(x: number, bits: number): number {
  return (x << bits) | (x >>> (32 - bits))
}

// A whole number from 0 up to 2 ** 32 - 1.
function randomWord(): number {
  const result = Math.imul(rotateLeft(Math.imul(state[1], 5), 7), 9) >>> 0
  const shifted = state[1] << 9
  state[2] ^= state[0]
  state[3] ^= state[1]
  state[1] ^= state[2]
  state[0] ^= state[3]
  state[2] ^= shifted
  state[3] = rotateLeft(state[3], 11)
  return result
}

// The first numbers that SplitMix32 gives for a seed.
function splitMix(seed: number, length: number): number[] {
  return Array.from({length}, (_, i) => {
    let z = (seed + ((i + 1) * 0x9E_37_79_B9)) >>> 0
    z = Math.imul(z ^ (z >>> 16), 0x85_EB_CA_6B)
    z = Math.imul(z ^ (z >>> 13), 0xC2_B2_AE_35)
    return z ^ (z >>> 16)
  })
}

export function randomSeed(seed: number | Exact) {
  if (seed instanceof Fraction) {
    throw new ArkNativeError(`randomSeed: ${seed} is not a whole number`)
  }
  const bits = BigInt(seed)
  state.set([bits, bits >> 32n].flatMap((part) => splitMix(Number(BigInt.asUintN(32, part)), 2)))
}

// A number from 0 up to, but not including, 1. Every multiple of 2 ** -53 is
// equally likely.
export function random(): number {
  const high = randomWord() >>> 5
  const low = randomWord() >>> 6
  return ((high * (2 ** 26)) + low) / (2 ** 53)
}

// A whole number from 0 up to, but not including, `end'.
function randomBelow(end: number): number {
  // Leave out the numbers that would make some results more likely.
  const limit = wordSize - (wordSize % end)
  let word: number
  do {
    word = randomWord()
  } while (word >= limit)
  return word % end
}

export function randomInt(end: number | Exact): bigint {
  if (end instanceof Fraction || end < 1) {
    throw new ArkNativeError(`randomInt: ${end} is not a whole number greater than 0`)
  }
  if (end <= wordSize) {
    return BigInt(randomBelow(Number(end)))
  }
  const bits = (BigInt(end) - 1n).toString(2).length
  for (;;) {
    let res = 0n
    for (let i = 0; i < bits; i += 32) {
      res = (res << 32n) | BigInt(randomWord())
    }
    res = BigInt.asUintN(bits, res)
    if (res < end) {
      return res
    }
  }
}

// The numbers from 0 up to `length' - 1 in a random order.
export function randomOrder(length: number): number[] {
  const order = Array.from({length}, (_, i) => i)
  for (let i = length - 1; i > 0; i -= 1) {
    const j = randomBelow(i + 1)
    const last = order[i]
    order[i] = order[j]
    order[j] = last
  }
  return order
}
