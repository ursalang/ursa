// Mathematical functions that give the same results on every platform.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.
//
// The result of each function is the double nearest to the exact answer, so it
// does not depend on how it is calculated. This file uses only those operations
// on doubles whose results JavaScript specifies exactly: not `**', nor most of
// the functions of `Math'.
//
// Each function first does a quick calculation with pairs of doubles, whose error
// is small, but not zero. If the answer is so near to halfway between two doubles
// that the error could matter, it is calculated again with BigInts, with more and
// more digits until it is certain. That ends because, apart from the cases that
// are dealt with separately, the exact answer is never a rational number, so
// it is not halfway between two doubles.

import {bitLength} from './exact.js'

// Doubles.

const buffer = new ArrayBuffer(8)
const doubles = new Float64Array(buffer)
const words = new Uint32Array(buffer)
const bits = new BigUint64Array(buffer)

// The index in `words' of the word that contains the sign and exponent.
doubles[0] = 1
const highWord = words[0] === 0 ? 1 : 0

// The powers of 2 from -1074 to 1023.
const powersOf2 = new Float64Array(2098)
powersOf2[1074] = 1
for (let i = 1; i <= 1074; i += 1) {
  powersOf2[1074 - i] = powersOf2[1075 - i] / 2
  if (i <= 1023) {
    powersOf2[1074 + i] = powersOf2[1073 + i] * 2
  }
}

// Unlike a `safe' integer, x may be too big for x + 1 to be a double.
function isWhole(x: number): boolean {
  // eslint-disable-next-line unicorn/prefer-number-is-safe-integer
  return Number.isInteger(x)
}

function powerOf2(n: number): number {
  return powersOf2[n + 1074]
}

// The whole numbers m and e for which a positive double is m * 2 ** e.
function parts(x: number): [bigint, number] {
  doubles[0] = x
  const exponent = Number(bits[0] >> 52n)
  const fraction = BigInt.asUintN(52, bits[0])
  return exponent === 0 ? [fraction, -1074] : [fraction | (1n << 52n), exponent - 1075]
}

// Exact calculation: a real number is represented by a BigInt that is 2 ** p times
// as big, for some precision p. Unless noted otherwise, the error of each function
// below is a small multiple of the number of terms that it adds up, which is less
// than p, so that it is far less than `maxError'.

const maxError = 1n << 40n

// An approximation n / 2 ** p, whose error is at most error / 2 ** p.
type Approximation = {n: bigint, p: number, error?: bigint}

// The double nearest to an approximation, or undefined if it is not certain.
function nearest({n, p, error = maxError}: Approximation): number | undefined {
  if (n < 0n) {
    const result = nearest({n: -n, p, error})
    return result === undefined ? undefined : -result
  }
  // The number of bits that do not fit in a double, whose last bit is worth at
  // least 2 ** -1074.
  const extra = Math.max(bitLength(n) - 53, p - 1074)
  if (extra <= 0) {
    if (error !== 0n) {
      return undefined
    }
    return p < -1023 ? Infinity : Number(n) * powerOf2(-p)
  }
  const half = 1n << BigInt(extra - 1)
  const roundDown = (n: bigint) => (n + half) >> BigInt(extra)
  let result = roundDown(n - error)
  if (result !== roundDown(n + error)) {
    return undefined
  }
  // This can only happen if the error is 0: round to even.
  if (error === 0n && BigInt.asUintN(extra, n) === half) {
    result -= result & 1n
  }
  const exponent = extra - p
  return exponent > 971 ? Infinity : Number(result) * powerOf2(exponent)
}

// Round the answer that `approximate' gives with enough precision.
function calculate(approximate: (p: number) => Approximation): number {
  let p = 160
  let result = nearest(approximate(p))
  while (result === undefined) {
    p *= 2
    result = nearest(approximate(p))
  }
  return result
}

function toBig(x: number, p: number): bigint {
  const [m, e] = parts(Math.abs(x))
  const n = e + p >= 0 ? m << BigInt(e + p) : m >> BigInt(-e - p)
  return x < 0 ? -n : n
}

// The sum of z ** k / k for odd k, whose signs alternate if `alternate' is true.
// z is not negative.
function oddPowers(z: bigint, p: number, alternate: boolean): bigint {
  const square = (z * z) >> BigInt(p)
  let sum = 0n
  let power = z
  for (let k = 1n; power !== 0n; k += 2n) {
    sum += (alternate && (k & 2n) !== 0n ? -power : power) / k
    power = (power * square) >> BigInt(p)
  }
  return sum
}

function constant(calculate: (p: number) => bigint): (p: number) => bigint {
  const values = new Map<number, bigint>()
  return (p) => {
    let value = values.get(p)
    if (value === undefined) {
      value = calculate(p)
      values.set(p, value)
    }
    return value
  }
}

const bigAtanOfInverse = (n: bigint, p: number) => oddPowers((1n << BigInt(p)) / n, p, true)
const bigLn2 = constant((p) => 2n * oddPowers((1n << BigInt(p)) / 3n, p, false))
const bigPi = constant((p) => (16n * bigAtanOfInverse(5n, p)) - (4n * bigAtanOfInverse(239n, p)))
const bigAtanOfHalf = constant((p) => bigAtanOfInverse(2n, p))

// The number n from 1 to 2, and the whole number k, for which exp(x) = n * 2 ** k.
// The error in k * log(2) is less than 2 ** 11 times that in log(2).
function bigExp(x: bigint, p: number): [bigint, number] {
  const ln2 = bigLn2(p)
  const k = (x / ln2) - (x < 0n ? 1n : 0n)
  // Use exp(r) = exp(r / 256) ** 256, which makes the error up to 256 times bigger.
  const r = (x - (k * ln2)) >> 8n
  let sum = 0n
  let term = 1n << BigInt(p)
  for (let i = 1n; term !== 0n; i += 1n) {
    sum += term
    term = ((term * r) >> BigInt(p)) / i
  }
  for (let i = 0; i < 8; i += 1) {
    sum = (sum * sum) >> BigInt(p)
  }
  return [sum, Number(k)]
}

// The logarithm of a positive double.
function bigLog(x: number, p: number): bigint {
  const [m, e] = parts(x)
  // x = m / one * 2 ** exponent, where m / one is from 3/4 to 3/2.
  let one = 1n << BigInt(bitLength(m) - 1)
  if (2n * m > 3n * one) {
    one *= 2n
  }
  const exponent = e + bitLength(one) - 1
  const numerator = m - one
  const z = ((numerator < 0n ? -numerator : numerator) << BigInt(p)) / (m + one)
  const log = 2n * oddPowers(z, p, false)
  return (numerator < 0n ? -log : log) + (BigInt(exponent) * bigLn2(p))
}

// The sine and cosine of an angle, which is not negative.
function bigSinCos(x: bigint, p: number): [bigint, bigint] {
  const square = (x * x) >> BigInt(p)
  const series = (first: bigint, i: bigint) => {
    let sum = 0n
    for (let term = first; term !== 0n; i += 2n) {
      sum += term
      term = -((term * square) >> BigInt(p)) / ((i + 1n) * (i + 2n))
    }
    return sum
  }
  return [series(x, 1n), series(1n << BigInt(p), 0n)]
}

// The sine and cosine of the result of adding some quarter turns to an angle.
function turn([sin, cos]: [bigint, bigint], quarters: bigint): [bigint, bigint] {
  switch (quarters & 3n) {
    case 0n:
      return [sin, cos]
    case 1n:
      return [cos, -sin]
    case 2n:
      return [-sin, -cos]
    default:
      return [-cos, sin]
  }
}

// The sine and cosine of a positive double.
function bigSinCosOfDouble(x: number, p: number): [bigint, bigint] {
  // The bigger x is, the more digits of pi are needed.
  const extra = Math.max(0, parts(x)[1] + 53)
  const big = toBig(x, p + extra)
  const halfPi = bigPi(p + extra) / 2n
  const quarters = big / halfPi
  return turn(bigSinCos((big - (quarters * halfPi)) >> BigInt(extra), p), quarters)
}

// The angle, from 0 to pi / 2, whose tangent is y / x, neither of which is negative.
function bigAtan(y: bigint, x: bigint, p: number): bigint {
  if (y > x) {
    return (bigPi(p) / 2n) - bigAtan(x, y, p)
  }
  if (3n * y <= x) {
    return oddPowers((y << BigInt(p)) / x, p, true)
  }
  // atan(z) = atan(1/2) + atan((z - 1/2) / (1 + z / 2))
  const numerator = (2n * y) - x
  const z = ((numerator < 0n ? -numerator : numerator) << BigInt(p)) / ((2n * x) + y)
  const atan = oddPowers(z, p, true)
  return bigAtanOfHalf(p) + (numerator < 0n ? -atan : atan)
}

// The square root of a positive whole number, rounded down.
function bigSqrt(n: bigint): bigint {
  let root = 1n << BigInt(Math.ceil(bitLength(n) / 2))
  for (;;) {
    const next = (root + (n / root)) / 2n
    if (next >= root) {
      return root
    }
    root = next
  }
}

// The sides of a right-angled triangle whose hypotenuse is the same multiple of 1:
// x, which is from 0 up to 1, and sqrt(1 - x * x).
function bigSides(x: number, p: number): [bigint, bigint] {
  const [m, e] = parts(x)
  return [m << BigInt(p), bigSqrt(((1n << BigInt(-2 * e)) - (m * m)) << BigInt(2 * p))]
}

// exp(x) + sign * exp(-x), halved. x is positive.
function bigHyperbolic(x: number, sign: bigint, p: number): Approximation {
  const [n, k] = bigExp(toBig(x, p), p)
  const inverse = (1n << BigInt(2 * p)) / n
  return {n: (n << BigInt(2 * k)) + (sign * inverse), p: p + k + 1, error: maxError << BigInt(2 * k)}
}

function bigTanh(x: number, p: number): Approximation {
  const [n, k] = bigExp(toBig(2 * x, p), p)
  const power = n << BigInt(k)
  const one = 1n << BigInt(p)
  return {n: ((power - one) << BigInt(p)) / (power + one), p}
}

function bigTan(x: number, p: number): Approximation {
  const [sin, cos] = bigSinCosOfDouble(x, p)
  const one = 1n << BigInt(p)
  // cos is not 0 if p is big enough.
  return cos * cos <= maxError * maxError
    ? {n: 0n, p, error: one}
    : {n: (sin * one) / cos, p, error: (maxError * 2n * one * one) / (cos * cos)}
}

// x ** y, if it might be halfway between two doubles, in which case it is
// calculated exactly. x is positive.
//
// If x is m * 2 ** e, where m is odd, then x ** y can only be halfway between
// two doubles if m ** y is a whole number of at most 54 bits. So, either m is 1; or
// y is a / 2 ** k, where m has a whole 2 ** k'th root, r, and r ** a is at least
// 3 ** a, so a is at most 34.
function exactPower(x: number, y: number): Approximation | undefined {
  let [m, e] = parts(x)
  const zeros = bitLength(m & -m) - 1
  m >>= BigInt(zeros)
  e += zeros
  if (m === 1n) {
    return isWhole(e * y) ? {n: 1n, p: -e * y, error: 0n} : undefined
  }
  while (!isWhole(y)) {
    const root = bigSqrt(m)
    if (root * root !== m || e % 2 !== 0) {
      return undefined
    }
    m = root
    e /= 2
    y *= 2
  }
  return y > 0 && y <= 34 ? {n: m ** BigInt(y), p: -e * y, error: 0n} : undefined
}

function bigPower(x: number, y: number): number {
  const exact = exactPower(x, y)
  if (exact !== undefined) {
    return nearest(exact)!
  }
  const [m, e] = parts(Math.abs(y))
  return calculate((p) => {
    // The error in log(x) is multiplied by y.
    const extra = Math.max(0, e + 53)
    const product = bigLog(x, p + extra) * (y < 0 ? -m : m)
    const shift = BigInt(extra - e)
    const [n, k] = bigExp(product >> shift, p)
    return {n, p: p - k}
  })
}

// Quick calculation: a real number is represented by the sum of two doubles, the
// second of which is much smaller than the first. Each function returns the first,
// and puts the second in `low'. Unless noted otherwise, the errors of the functions
// for arithmetic are less than 2 ** -100 times the result.

const low = new Float64Array(1)

// a + b, exactly, if a is 0 or at least as big as b.
function addSmaller(a: number, b: number): number {
  const sum = a + b
  low[0] = b - (sum - a)
  return sum
}

// a + b, exactly.
function addDoubles(a: number, b: number): number {
  const sum = a + b
  const b2 = sum - a
  low[0] = (a - (sum - b2)) + (b - b2)
  return sum
}

// a * b, exactly, if there is no overflow or underflow.
function multiplyDoubles(a: number, b: number): number {
  const product = a * b
  const a2 = a * 134_217_729
  const aHigh = a2 - (a2 - a)
  const aLow = a - aHigh
  const b2 = b * 134_217_729
  const bHigh = b2 - (b2 - b)
  const bLow = b - bHigh
  low[0] = (((aHigh * bHigh) - product) + (aHigh * bLow) + (aLow * bHigh)) + (aLow * bLow)
  return product
}

function add(a: number, aLow: number, b: number, bLow: number): number {
  const sum = addDoubles(a, b)
  const error = low[0]
  const lowSum = addDoubles(aLow, bLow)
  const lowError = low[0]
  const sum2 = addSmaller(sum, error + lowSum)
  return addSmaller(sum2, low[0] + lowError)
}

function multiply(a: number, aLow: number, b: number, bLow: number): number {
  const product = multiplyDoubles(a, b)
  return addSmaller(product, low[0] + ((a * bLow) + (aLow * b)))
}

function divide(a: number, aLow: number, b: number, bLow: number): number {
  const quotient = a / b
  const product = multiplyDoubles(quotient, b)
  return addSmaller(quotient, ((((a - product) - low[0]) + aLow) - (quotient * bLow)) / b)
}

// Convert n / 2 ** p to two doubles.
function toDoubles(n: bigint, p: number): [number, number] {
  const high = nearest({n, p, error: 0n})!
  return [high, nearest({n: n - toBig(high, p), p, error: 0n})!]
}

// Round a result whose error is at most `error', or return undefined if that is
// not certain.
function round(high: number, rest: number, error: number): number | undefined {
  const result = high + (rest - error)
  return result === high + (rest + error) ? result : undefined
}

// The tables are made when they are first needed.
const tablePrecision = 200

function lazyTable(start: number, end: number, entry: (i: number) => bigint): () => Float64Array {
  let table: Float64Array | undefined
  return () => {
    table ??= Float64Array.from(Array.from({length: end}, (_, i) => (
      i < start ? [0, 0] : toDoubles(entry(i), tablePrecision)
    )).flat())
    return table
  }
}

// Split a constant into doubles whose sum it is, all but the last two of which have
// only `size' bits, so that they can be multiplied exactly by small whole numbers.
function splitConstant(n: bigint, p: number, size: number, count: number): number[] {
  const result = []
  for (let i = 0; i < count; i += 1) {
    const shift = BigInt(bitLength(n) - size)
    const part = (n >> shift) << shift
    result.push(Number(part >> shift) * powerOf2(Number(shift) - p))
    n -= part
  }
  return [...result, ...toDoubles(n, p)]
}

// 2 ** (i / 128)
const expTable = lazyTable(0, 128, (i) => (
  bigExp((bigLn2(tablePrecision) * BigInt(i)) / 128n, tablePrecision)[0]
))
const [expStep1, expStep2, expStep3] = splitConstant(bigLn2(300) / 128n, 300, 33, 1)
const expStepInverse = 1 / (expStep1 + expStep2)

// The two doubles h and l, and the whole number `exponent', for which
// exp(x + xLow) = (h + l) * 2 ** exponent, where x is from -710 to 710. The error is
// less than 2 ** -73 times the result.
let exponent = 0
function quickExp(x: number, xLow: number): number {
  // x = k * log(2) / 128 + r. k has at most 18 bits.
  const k = Math.round(x * expStepInverse)
  const product = multiplyDoubles(k, expStep2)
  const productLow = low[0] + (k * expStep3)
  const difference = addDoubles(x - (k * expStep1), -product)
  const r = addDoubles(difference, (low[0] - productLow) + xLow)
  const rLow = low[0]
  // Add up r ** i / i!. r is less than 2 ** -8.
  const square = multiplyDoubles(r, r)
  const squareLow = low[0]
  const rest = r * square * ((1 / 6) + (r * ((1 / 24) + (r * ((1 / 120) + (r * ((1 / 720) + (r / 5040))))))))
  const sum = addSmaller(r, square / 2)
  const sumLow = low[0] + rLow + (r * rLow) + (squareLow / 2)
  const sum2 = addSmaller(sum, rest)
  const sum2Low = low[0] + sumLow
  const table = expTable()
  const i = k & 127
  exponent = (k - i) / 128
  const power = table[2 * i]
  const powerLow = table[(2 * i) + 1]
  const change = multiply(power, powerLow, sum2, sum2Low)
  const changeLow = low[0]
  const result = addSmaller(power, change)
  return addSmaller(result, low[0] + (powerLow + changeLow))
}

// Numbers with 9 bits after the point that are near to 128 / i, and minus their
// logarithms.
const inverse = (i: number) => Math.round(65_536 / i) / 512
const logTable = lazyTable(90, 182, (i) => -bigLog(inverse(i), tablePrecision))
const [ln2, ln2Low] = toDoubles(bigLn2(tablePrecision), tablePrecision)
const [third, thirdLow] = toDoubles((1n << BigInt(tablePrecision)) / 3n, tablePrecision)

// The logarithm of a positive finite double other than 1. The error is less than
// 2 ** -73 times the result.
function quickLog(x: number): number {
  let e = -1023
  if (x < powerOf2(-1022)) {
    x *= powerOf2(54)
    e -= 54
  }
  doubles[0] = x
  e += words[highWord] >>> 20
  words[highWord] = (words[highWord] & 0xF_FF_FF) | 0x3F_F0_00_00
  let m = doubles[0]
  if (m > 1.414) {
    m /= 2
    e += 1
  }
  // x = m * 2 ** e, and log(m) = log(1 + z) - log(c), where z is less than 2 ** -7.
  const i = Math.round(m * 128)
  const c = inverse(i)
  const product = multiplyDoubles(m, c)
  const z = addSmaller(product - 1, low[0])
  const zLow = low[0]
  // log(1 + z) = z - z ** 2 * (1/2 - z * (1/3 - z * (1/4 - ...)))
  const rest = z * ((1 / 4) - (z * ((1 / 5) - (z * ((1 / 6) - (z * ((1 / 7)
    - (z * ((1 / 8) - (z * ((1 / 9) - (z * ((1 / 10) - (z / 11))))))))))))))
  const sum1 = addSmaller(third, -rest)
  const product1 = multiply(sum1, low[0] + thirdLow, z, zLow)
  const sum2 = add(0.5, 0, -product1, -low[0])
  const sum2Low = low[0]
  const square = multiply(z, zLow, z, zLow)
  const product2 = multiply(square, low[0], sum2, sum2Low)
  const log = add(z, zLow, -product2, -low[0])
  if (e === 0 && i === 128) {
    return log
  }
  const logLow = low[0]
  const table = logTable()
  const sum3 = add(table[2 * i], table[(2 * i) + 1], log, logLow)
  const sum3Low = low[0]
  const whole = multiply(e, 0, ln2, ln2Low)
  return add(whole, low[0], sum3, sum3Low)
}

// sin(i * pi / 128)
const sinTable = lazyTable(0, 256, (i) => (
  turn(bigSinCos((bigPi(tablePrecision) * BigInt(i & 63)) / 128n, tablePrecision), BigInt(i >> 6))[0]
))
const [angle1, angle2, angle3, angle4] = splitConstant(bigPi(300) / 128n, 300, 26, 2)
const angleInverse = 128 / Math.PI

// The numbers for which an angle is k * pi / 128 + r. Instead of r, there are sin(r)
// and cos(r) - 1.
const reduced = {
  k: 0, sin: 0, sinLow: 0, cos: 0, cosLow: 0,
}

// Set `reduced' for an angle from 0 to 2 ** 20.
function reduceAngle(x: number) {
  // k has at most 26 bits.
  const k = Math.round(x * angleInverse)
  const difference = addDoubles(x - (k * angle1), -k * angle2)
  const differenceLow = low[0]
  const product = multiplyDoubles(k, angle3)
  const productLow = low[0] + (k * angle4)
  const r = addDoubles(difference, -product)
  const rLow = low[0] + (differenceLow - productLow)
  // Add up the series for sin(r), and that for cos(r) - 1. r is less than 2 ** -6.
  const square = multiply(r, rLow, r, rLow)
  const squareLow = low[0]
  const sinRest = r * square * ((-1 / 6) + (square * ((1 / 120)
    + (square * ((-1 / 5040) + (square * ((1 / 362_880) - (square / 39_916_800))))))))
  reduced.k = k
  reduced.sin = addSmaller(r, sinRest)
  reduced.sinLow = low[0] + rLow
  const cosRest = square * square * ((1 / 24) + (square * ((-1 / 720)
    + (square * ((1 / 40_320) - (square / 3_628_800))))))
  reduced.cos = addSmaller(-square / 2, cosRest)
  reduced.cosLow = low[0] - (squareLow / 2)
}

// The sine of the angle in `reduced' plus quarters * pi / 2. The error is less than
// 2 ** -65 times the result, plus 2 ** -100.
function quickSin(quarters: number): number {
  const {k, sin, sinLow, cos, cosLow} = reduced
  // sin(a + r) = sin(a) + (sin(a) * (cos(r) - 1) + cos(a) * sin(r))
  const table = sinTable()
  const i = (k + (quarters * 64)) & 255
  const j = (i + 64) & 255
  const product1 = multiply(table[2 * i], table[(2 * i) + 1], cos, cosLow)
  const product1Low = low[0]
  const product2 = multiply(table[2 * j], table[(2 * j) + 1], sin, sinLow)
  const sum = add(product1, product1Low, product2, low[0])
  return add(table[2 * i], table[(2 * i) + 1], sum, low[0])
}

// atan(i / 64)
const atanTable = lazyTable(0, 65, (i) => bigAtan(BigInt(i), 64n, tablePrecision))
const [halfPi, halfPiLow] = toDoubles(bigPi(tablePrecision) / 2n, tablePrecision)

// The angle, from 0 to pi / 2, whose tangent is (y + yLow) / (x + xLow). Neither y nor
// x is negative, and any that is not 0 is from 2 ** -400 to 2 ** 400. The error is
// less than 2 ** -65 times the result.
function quickAtan(y: number, yLow: number, x: number, xLow: number): number {
  if (y > x) {
    const angle = quickAtan(x, xLow, y, yLow)
    return add(halfPi, halfPiLow, -angle, -low[0])
  }
  // atan(y / x) = atan(c) + atan(z), where z = (y - c * x) / (x + c * y), and is less
  // than 2 ** -6.
  const i = Math.round((y / x) * 64)
  const c = i / 64
  const productX = multiply(x, xLow, c, 0)
  const numerator = add(y, yLow, -productX, -low[0])
  const numeratorLow = low[0]
  const productY = multiply(y, yLow, c, 0)
  const denominator = add(x, xLow, productY, low[0])
  const z = divide(numerator, numeratorLow, denominator, low[0])
  const zLow = low[0]
  const square = z * z
  const rest = z * square * ((-1 / 3) + (square * ((1 / 5) + (square * ((-1 / 7)
    + (square * ((1 / 9) - (square / 11))))))))
  const atan = addSmaller(z, rest)
  const table = atanTable()
  return add(table[2 * i], table[(2 * i) + 1], atan, low[0] + zLow)
}

// sqrt(1 - x * x), where x is from 0 to 1.
function quickSide(x: number): number {
  const difference = addDoubles(1, -x)
  const differenceLow = low[0]
  const sum = addDoubles(1, x)
  const product = multiply(difference, differenceLow, sum, low[0])
  if (product === 0) {
    return 0
  }
  const productLow = low[0]
  const root = Math.sqrt(product)
  const square = multiplyDoubles(root, root)
  return addSmaller(root, (((product - square) - low[0]) + productLow) / (2 * root))
}

// sinh(x) or cosh(x), divided by 2 ** exponent, where x is from 2 ** -30 to 710. The
// error is less than 2 ** -64 times the result.
function quickHyperbolic(x: number, sign: number): number {
  if (sign < 0 && x < 1 / 64) {
    exponent = 0
    const square = x * x
    return addSmaller(x, x * square * ((1 / 6) + (square * ((1 / 120)
      + (square * ((1 / 5040) + (square * ((1 / 362_880) + (square / 39_916_800)))))))))
  }
  const power = quickExp(x, 0)
  const powerLow = low[0]
  // exp(-x) is too small to matter if x is big.
  const scale = exponent > 100 ? 0 : sign * powerOf2(-2 * exponent)
  exponent -= 1
  const inverse = divide(1, 0, power, powerLow)
  return add(power, powerLow, inverse * scale, low[0] * scale)
}

// The functions themselves.
//
// The answers for very small numbers are so near to simple ones that no
// calculation is needed: for example, sin(x) is nearer than half a unit in the last
// place to x.

const tiny = powerOf2(-27)

export function exp(x: number): number {
  if (Number.isNaN(x)) {
    return x
  }
  if (Math.abs(x) < 700) {
    if (Math.abs(x) < powerOf2(-54)) {
      return 1
    }
    const result = quickExp(x, 0)
    const rounded = round(result, low[0], result * powerOf2(-70))
    if (rounded !== undefined) {
      return rounded * powerOf2(exponent)
    }
  } else if (x > 710) {
    return Infinity
  } else if (x < -746) {
    return 0
  }
  return calculate((p) => {
    const [n, k] = bigExp(toBig(x, p), p)
    return {n, p: p - k}
  })
}

export function log(x: number): number {
  if (x === 0) {
    return -Infinity
  }
  if (!(x > 0)) {
    return NaN
  }
  if (x === 1) {
    return 0
  }
  if (x === Infinity) {
    return x
  }
  const result = quickLog(x)
  return round(result, low[0], Math.abs(result) * powerOf2(-70)) ?? calculate((p) => ({n: bigLog(x, p), p}))
}

// The limit of reduceAngle.
const quickAngle = powerOf2(20)

// The sine of x + quarters * pi / 2, or undefined if the quick calculation does not
// give it.
function roundSin(x: number, quarters: number): number | undefined {
  if (x > quickAngle) {
    return undefined
  }
  reduceAngle(x)
  const result = quickSin(quarters)
  return round(result, low[0], (Math.abs(result) * powerOf2(-64)) + powerOf2(-99))
}

export function sin(x: number): number {
  if (!Number.isFinite(x)) {
    return NaN
  }
  if (Math.abs(x) < tiny) {
    return x
  }
  if (x < 0) {
    return -sin(-x)
  }
  return roundSin(x, 0) ?? calculate((p) => ({n: bigSinCosOfDouble(x, p)[0], p}))
}

export function cos(x: number): number {
  if (!Number.isFinite(x)) {
    return NaN
  }
  if (Math.abs(x) < tiny) {
    return 1
  }
  x = Math.abs(x)
  return roundSin(x, 1) ?? calculate((p) => ({n: bigSinCosOfDouble(x, p)[1], p}))
}

function roundTan(x: number): number | undefined {
  if (x > quickAngle) {
    return undefined
  }
  reduceAngle(x)
  const sin = quickSin(0)
  const sinLow = low[0]
  const cos = quickSin(1)
  const result = divide(sin, sinLow, cos, low[0])
  const size = Math.abs(result)
  // An error in sin or cos that is not in proportion matters most when it is near 0.
  return round(result, low[0], (size * powerOf2(-63))
    + ((size / Math.min(Math.abs(sin), Math.abs(cos))) * powerOf2(-98)))
}

export function tan(x: number): number {
  if (!Number.isFinite(x)) {
    return NaN
  }
  if (Math.abs(x) < tiny) {
    return x
  }
  if (x < 0) {
    return -tan(-x)
  }
  return roundTan(x) ?? calculate((p) => bigTan(x, p))
}

function roundAtan(result: number): number | undefined {
  return round(result, low[0], result * powerOf2(-64))
}

export function asin(x: number): number {
  if (Math.abs(x) < tiny) {
    return x
  }
  if (!(Math.abs(x) <= 1)) {
    return NaN
  }
  if (x < 0) {
    return -asin(-x)
  }
  const side = quickSide(x)
  return roundAtan(quickAtan(x, 0, side, low[0]))
    ?? calculate((p) => ({n: bigAtan(...bigSides(x, p), p), p}))
}

export function acos(x: number): number {
  if (!(Math.abs(x) <= 1)) {
    return NaN
  }
  if (x === 1) {
    return 0
  }
  if (Math.abs(x) < powerOf2(-60)) {
    return halfPi
  }
  const size = Math.abs(x)
  const side = quickSide(size)
  let result = quickAtan(side, low[0], size, 0)
  if (x < 0) {
    result = add(2 * halfPi, 2 * halfPiLow, -result, -low[0])
  }
  return roundAtan(result) ?? calculate((p) => {
    const [side1, side2] = bigSides(size, p)
    const angle = bigAtan(side2, side1, p)
    return {n: x < 0 ? bigPi(p) - angle : angle, p}
  })
}

export function atan(x: number): number {
  return atan2(x, 1)
}

function isMiddling(x: number): boolean {
  return x > powerOf2(-400) && x < powerOf2(400)
}

export function atan2(y: number, x: number): number {
  if (Number.isNaN(x) || Number.isNaN(y)) {
    return NaN
  }
  const isLeft = x < 0 || Object.is(x, -0)
  if (y < 0 || Object.is(y, -0)) {
    return -atan2(-y, x)
  }
  if (y === 0 || (Math.abs(x) === Infinity && y !== Infinity)) {
    return isLeft ? Math.PI : 0
  }
  if (x === 0 || y === Infinity) {
    if (Math.abs(x) === Infinity) {
      return isLeft ? 3 * (Math.PI / 4) : Math.PI / 4
    }
    return halfPi
  }
  const size = Math.abs(x)
  if (isMiddling(y) && isMiddling(size)) {
    let result = quickAtan(y, 0, size, 0)
    if (isLeft) {
      result = add(2 * halfPi, 2 * halfPiLow, -result, -low[0])
    }
    const rounded = roundAtan(result)
    if (rounded !== undefined) {
      return rounded
    }
  }
  const [my, ey] = parts(y)
  const [mx, ex] = parts(size)
  const e = Math.min(ey, ex)
  return calculate((p) => {
    const angle = bigAtan(my << BigInt(ey - e), mx << BigInt(ex - e), p)
    return {n: isLeft ? bigPi(p) - angle : angle, p}
  })
}

function hyperbolic(x: number, sign: 1 | -1): number {
  if (x < 700) {
    const result = quickHyperbolic(x, sign)
    const rounded = round(result, low[0], result * powerOf2(-63))
    if (rounded !== undefined) {
      return rounded * powerOf2(exponent)
    }
  } else if (x > 711) {
    return Infinity
  }
  return calculate((p) => bigHyperbolic(x, BigInt(sign), p))
}

export function sinh(x: number): number {
  if (Number.isNaN(x) || Math.abs(x) < tiny) {
    return x
  }
  return x < 0 ? -hyperbolic(-x, -1) : hyperbolic(x, -1)
}

export function cosh(x: number): number {
  if (Number.isNaN(x)) {
    return x
  }
  return Math.abs(x) < tiny ? 1 : hyperbolic(Math.abs(x), 1)
}

export function tanh(x: number): number {
  if (Number.isNaN(x) || Math.abs(x) < tiny) {
    return x
  }
  if (x < 0) {
    return -tanh(-x)
  }
  if (x > 20) {
    return 1
  }
  const sinh = quickHyperbolic(x, -1)
  const sinhLow = low[0]
  const sinhExponent = exponent
  const cosh = quickHyperbolic(x, 1)
  const result = divide(sinh, sinhLow, cosh, low[0])
  const rounded = round(result, low[0], result * powerOf2(-62))
  return rounded === undefined
    ? calculate((p) => bigTanh(x, p))
    : rounded * powerOf2(sinhExponent - exponent)
}

// x ** y, where x is positive and finite, and y is finite and not 0.
function positivePower(x: number, y: number): number {
  if (x === 1) {
    return 1
  }
  const log = quickLog(x)
  const logLow = low[0]
  const size = y * log
  if (size > 710) {
    return Infinity
  }
  if (size < -746) {
    return 0
  }
  if (Math.abs(size) < powerOf2(-55)) {
    return 1
  }
  if (Math.abs(size) < 700) {
    const product = multiply(log, logLow, y, 0)
    const result = quickExp(product, low[0])
    const rounded = round(result, low[0], result * (1 + Math.abs(size)) * powerOf2(-70))
    if (rounded !== undefined) {
      return rounded * powerOf2(exponent)
    }
  }
  return bigPower(x, y)
}

// x ** y, with the same special cases as in JavaScript.
export function power(x: number, y: number): number {
  if (y === 0) {
    return 1
  }
  if (Number.isNaN(x) || Number.isNaN(y)) {
    return NaN
  }
  const size = Math.abs(x)
  if (Math.abs(y) === Infinity) {
    if (size === 1) {
      return NaN
    }
    return (size > 1) === (y > 0) ? Infinity : 0
  }
  const isNegative = (x < 0 || Object.is(x, -0)) && Math.abs(y) % 2 === 1
  let result: number
  if (size === 0 || size === Infinity) {
    result = (size === 0) === (y > 0) ? 0 : Infinity
  } else if (x < 0 && !isWhole(y)) {
    return NaN
  } else {
    result = positivePower(size, y)
  }
  return isNegative ? -result : result
}
