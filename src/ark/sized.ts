// The types of numbers that have a fixed size, other than Float.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {ArkNativeError} from './error.js'
import {type Exact} from './exact.js'

// The range of a type of whole numbers.
type IntRange = {
  bits: number
  isSigned: boolean
  min: bigint
  max: bigint
}

export const intNames = ['Int8', 'Int16', 'Int32', 'Int64', 'UInt8', 'UInt16', 'UInt32', 'UInt64'] as const

export type IntName = typeof intNames[number]

function intRange(name: IntName): IntRange {
  const isSigned = name.startsWith('Int')
  const bits = Number(/\d+$/.exec(name)![0])
  const count = 1n << BigInt(bits)
  return {
    bits, isSigned, min: isSigned ? -count / 2n : 0n, max: (isSigned ? count / 2n : count) - 1n,
  }
}

export const intRanges = Object.fromEntries(intNames.map((name) => [name, intRange(name)])) as Record<IntName, IntRange>

export function isIntName(name: unknown): name is IntName {
  return intNames.includes(name as IntName)
}

// Check that a number is a value of a type of whole numbers, and return it.
export function checkInt(x: Exact | number, name: IntName): bigint {
  // A number may be greater than any safe integer.
  // eslint-disable-next-line unicorn/prefer-number-is-safe-integer
  if (typeof x === 'number' ? !Number.isInteger(x) : typeof x !== 'bigint') {
    throw new ArkNativeError(`${x} is not a whole number`)
  }
  const n = BigInt(x as number | bigint)
  if (n < intRanges[name].min || n > intRanges[name].max) {
    throw new ArkNativeError(`${x} does not fit in ${name}`)
  }
  return n
}

// The shortest decimal that is nearer to a 32-bit floating-point number than to any
// other, as a JavaScript number.
export function shortFloat32(x: number): number {
  if (x === 0) {
    return x // It may be -0.
  }
  // Nine digits are always enough.
  let res = x
  for (let digits = 9; digits > 0; digits -= 1) {
    const shorter = Number(x.toPrecision(digits))
    if (Math.fround(shorter) !== x) {
      break
    }
    res = shorter
  }
  return res
}
