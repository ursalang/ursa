// Exact numbers: whole numbers and fractions of any size.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {ArkNativeError} from './error.js'

// A fraction that is not a whole number, in its lowest terms. The denominator is
// positive.
export class Fraction {
  constructor(readonly num: bigint, readonly den: bigint) {}

  toString(): string {
    return exactToString(this)
  }
}

// A number: a BigInt if it is whole, and otherwise a Fraction. So, each number has
// only one form.
export type Exact = bigint | Fraction

function abs(n: bigint): bigint {
  return n < 0n ? -n : n
}

function gcd(x: bigint, y: bigint): bigint {
  let [a, b] = [abs(x), abs(y)]
  while (b > BigInt(Number.MAX_SAFE_INTEGER)) {
    [a, b] = [b, a % b]
  }
  if (b === 0n) {
    return a
  }
  // Ordinary numbers are faster.
  let [m, n] = [Number(b), Number(a % b)]
  while (n !== 0) {
    [m, n] = [n, m % n]
  }
  return BigInt(m)
}

function numerator(x: Exact): bigint {
  return typeof x === 'bigint' ? x : x.num
}

function denominator(x: Exact): bigint {
  return typeof x === 'bigint' ? 1n : x.den
}

function makeExact(num: bigint, den: bigint): Exact {
  const divisor = den < 0n ? -gcd(num, den) : gcd(num, den)
  return den === divisor ? num / divisor : new Fraction(num / divisor, den / divisor)
}

// Divide whole numbers, rounding down. The divisor must be positive.
function floorDiv(x: bigint, y: bigint): bigint {
  const q = x / y
  return x < 0n && q * y !== x ? q - 1n : q
}

// Divide whole numbers, rounding to the nearest, or, halfway between two, to the
// one further from 0. The divisor must be positive.
function roundDiv(x: bigint, y: bigint): bigint {
  const q = ((2n * abs(x)) + y) / (2n * y)
  return x < 0n ? -q : q
}

// The number of bits in a whole number that is not negative.
export function bitLength(n: bigint): number {
  const hex = n.toString(16)
  return (hex.length * 4) - Math.clz32(Number.parseInt(hex[0], 16)) + 28
}

// The nearest floating-point number, in a format whose numbers have the given
// number of significant bits, and whose least number is 2 ** minExponent. Halfway
// between two, it is the one whose last bit is 0.
function nearestFloat(x: Exact, precision: number, minExponent: number): number {
  const num = abs(numerator(x))
  const den = denominator(x)
  // Find the bits of the result, or fewer if it is too small to have that many.
  let exponent = Math.max(bitLength(num) - bitLength(den) - precision, minExponent)
  for (;;) {
    const n = exponent < 0 ? num << BigInt(-exponent) : num
    const d = exponent < 0 ? den : den << BigInt(exponent)
    let bits = n / d
    const rest = 2n * (n - (bits * d))
    if (rest > d || (rest === d && bits % 2n === 1n)) {
      bits += 1n
    }
    if (bits <= 2n ** BigInt(precision)) {
      const res = exponent > 971 ? Infinity : Number(bits) * (2 ** exponent)
      return numerator(x) < 0n ? -res : res
    }
    exponent += 1
  }
}

export function exactToNumber(x: Exact): number {
  return typeof x === 'bigint' ? Number(x) : nearestFloat(x, 53, -1074)
}

// The nearest 32-bit floating-point number. Rounding to 64 bits first could give
// a different one.
export function exactToFloat32(x: Exact): number {
  return Math.fround(nearestFloat(x, 24, -149))
}

// The exact value of a finite floating-point number.
export function exactFromNumber(x: number): Exact {
  let num = x
  let shift = 0n
  // The number may be greater than any safe integer.
  // eslint-disable-next-line unicorn/prefer-number-is-safe-integer
  while (!Number.isInteger(num)) {
    num *= 2
    shift += 1n
  }
  return shift === 0n ? BigInt(num) : new Fraction(BigInt(num), 1n << shift)
}

function decimal(n: bigint, places: number): string {
  const digits = abs(n).toString().padStart(places + 1, '0')
  const whole = digits.slice(0, digits.length - places)
  return `${n < 0n ? '-' : ''}${whole}${places === 0 ? '' : `.${digits.slice(-places)}`}`
}

// As a decimal if that is exact, and otherwise as a fraction.
export function exactToString(x: Exact): string {
  if (typeof x === 'bigint') {
    return x.toString()
  }
  // It is a decimal if the only prime factors of the denominator are 2 and 5.
  const bits = x.den.toString(2)
  const twos = bits.length - 1 - bits.lastIndexOf('1')
  let rest = x.den >> BigInt(twos)
  let fives = 0
  while (rest % 5n === 0n) {
    rest /= 5n
    fives += 1
  }
  if (rest !== 1n) {
    return `${x.num}/${x.den}`
  }
  const places = Math.max(twos, fives)
  return decimal(x.num * (10n ** BigInt(places)) / x.den, places)
}

// In a base from 2 to 36. In bases other than 10, a number that is not whole is
// always written as a fraction.
export function exactToBase(x: Exact, base: number): string {
  if (base === 10) {
    return exactToString(x)
  }
  const num = numerator(x).toString(base)
  return typeof x === 'bigint' ? num : `${num}/${x.den.toString(base)}`
}

export function exactToFixed(x: Exact, places: number): string {
  return decimal(roundDiv(numerator(x) * (10n ** BigInt(places)), denominator(x)), places)
}

// Convert a literal, or the result of `exactToString'.
export function parseExact(s: string): Exact {
  if (/^0[bx]/.test(s)) {
    return BigInt(s)
  }
  const [num, den] = s.split('/', 2)
  if (den !== undefined) {
    return makeExact(BigInt(num), BigInt(den))
  }
  const [, whole, fraction = '', exponent = '0'] = /^(-?\d*)(?:\.(\d*))?(?:e(.*))?$/i.exec(s)!
  const digits = BigInt(whole + fraction)
  const power = Number(exponent) - fraction.length
  return limited(() => (power < 0 ? makeExact(digits, 10n ** BigInt(-power)) : digits * (10n ** BigInt(power))))
}

// Convert a whole number, without a sign, in a base from 2 to 36.
function parseDigits(s: string, base: number): bigint | undefined {
  let res = 0n
  for (const char of s) {
    const digit = Number.parseInt(char, base)
    if (Number.isNaN(digit)) {
      return undefined
    }
    res = (res * BigInt(base)) + BigInt(digit)
  }
  return res
}

// Convert the result of `exactToBase', or, in base 10, a literal, with or without
// a sign. Returns undefined if the string is not a number.
export function stringToExact(s: string, base: number): Exact | undefined {
  const [, sign, rest] = /^([+-]?)(.*)$/s.exec(s)!
  if (base === 10 && /^(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(rest)) {
    const res = parseExact(rest)
    return sign === '-' ? exactOps.sub(0n, res) : res
  }
  if (!/^[\da-z]+(?:\/[\da-z]+)?$/i.test(rest)) {
    return undefined
  }
  const [num, den = 1n] = rest.split('/').map((digits) => parseDigits(digits, base))
  return num === undefined || den === undefined || den === 0n ? undefined : makeExact(sign === '-' ? -num : num, den)
}

// JavaScript limits the size of BigInts.
function limited<T>(f: () => T): T {
  try {
    return f()
  } catch (error) {
    if (error instanceof RangeError) {
      throw new ArkNativeError('Number too large', {cause: error})
    }
    throw error
  }
}

function divide(x: Exact, y: Exact): Exact {
  if (y === 0n) {
    throw new ArkNativeError('Division by zero')
  }
  return makeExact(numerator(x) * denominator(y), denominator(x) * numerator(y))
}

function truncate(x: Exact): bigint {
  return numerator(x) / denominator(x)
}

function remainder(x: Exact, y: Exact): Exact {
  const quotient = truncate(divide(x, y))
  const den = denominator(x) * denominator(y)
  return makeExact((numerator(x) * denominator(y)) - (quotient * numerator(y) * denominator(x)), den)
}

function power(x: Exact, y: Exact): Exact {
  if (typeof y !== 'bigint') {
    throw new ArkNativeError(`**: ${y} is not a whole number: use Floats to get an inexact result`)
  }
  if (y === 0n) {
    return 1n
  }
  const res = typeof x === 'bigint' ? x ** abs(y) : new Fraction(x.num ** abs(y), x.den ** abs(y))
  return y < 0n ? divide(1n, res) : res
}

// The operands of a bitwise operator.
function whole(op: string, x: Exact): bigint {
  if (typeof x !== 'bigint') {
    throw new ArkNativeError(`${op}: ${x} is not a whole number`)
  }
  return x
}

function shiftDistance(op: string, x: Exact): bigint {
  const distance = whole(op, x)
  if (distance < 0n) {
    throw new ArkNativeError(`${op}: ${x} is less than 0`)
  }
  return distance
}

// The operations that give a number.
export const exactOps: Record<string, (x: Exact, y: Exact) => Exact> = {
  add: (x, y) => makeExact((numerator(x) * denominator(y)) + (numerator(y) * denominator(x)), denominator(x) * denominator(y)),
  sub: (x, y) => makeExact((numerator(x) * denominator(y)) - (numerator(y) * denominator(x)), denominator(x) * denominator(y)),
  mul: (x, y) => makeExact(numerator(x) * numerator(y), denominator(x) * denominator(y)),
  div: divide,
  mod: remainder,
  exp: power,
  bitwiseAnd: (x, y) => whole('&', x) & whole('&', y),
  bitwiseOr: (x, y) => whole('|', x) | whole('|', y),
  bitwiseXor: (x, y) => whole('^', x) ^ whole('^', y),
  shiftLeft: (x, y) => whole('<<', x) << shiftDistance('<<', y),
  shiftRight: (x, y) => whole('>>', x) >> shiftDistance('>>', y),
  gcd: (x, y) => gcd(whole('gcd', x), whole('gcd', y)),

}
for (const [name, op] of Object.entries(exactOps)) {
  exactOps[name] = (x, y) => limited(() => op(x, y))
}

export function bitwiseNot(x: Exact): bigint {
  return ~whole('~', x)
}

// The operations on a fraction, which give a whole number.
export const roundingOps: Record<string, (x: Exact) => bigint> = {
  floor: (x) => floorDiv(numerator(x), denominator(x)),
  ceil: (x) => -floorDiv(-numerator(x), denominator(x)),
  round: (x) => roundDiv(numerator(x), denominator(x)),
  trunc: truncate,
}

// Less than, equal to, or greater than 0, as x is to y.
export function compareExact(x: Exact, y: Exact): number {
  const difference = (numerator(x) * denominator(y)) - (numerator(y) * denominator(x))
  return Number(difference > 0n) - Number(difference < 0n)
}
