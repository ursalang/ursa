// Tests of exact numbers.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import test from 'ava'

import {
  compareExact, type Exact, exactFromNumber, exactOps, exactToFixed, exactToNumber, exactToString, parseExact, roundingOps,
} from './exact.js'

test('Converting literals', (t) => {
  for (const [source, expected] of [
    ['12', '12'],
    ['.5', '0.5'],
    ['1.50', '1.5'],
    ['2.0', '2'],
    ['1e3', '1000'],
    ['1.5e+3', '1500'],
    ['25e-3', '0.025'],
    ['0xfF', '255'],
    ['0b101', '5'],
    ['-0.25', '-0.25'],
    ['-1/3', '-1/3'],
    ['4/6', '2/3'],
    ['0.00000000000000000000000000001', '0.00000000000000000000000000001'],
  ]) {
    t.is(exactToString(parseExact(source)), expected, source)
  }
  t.throws(() => parseExact('1e10000000000'), {message: 'Number too large'})
})

test('The nearest floating-point number', (t) => {
  // JavaScript converts decimals to the nearest one.
  const cases = `
    0.1 0.3 123456789.123456789 1e-5 1.7976931348623157e308 1e309 -1.5e400 2.5e-324 2.4e-324 4.9e-324
    2.2250738585072011e-308 2.2250738585072014e-308 9007199254740993 9007199254740992.5 9007199254740993.5
    4503599627370496.5 4503599627370497.5 1.00000000000000011102230246251565404236316680908203125 0.99999999999999999999 1e-400
  `.trim().split(/\s+/)
  // Pseudo-random numbers of many sizes.
  let seed = 1
  const random = () => {
    seed = (seed * 48271) % 2147483647
    return seed
  }
  for (let i = 0; i < 2000; i += 1) {
    cases.push(`${random()}${random()}.${random()}e${(random() % 640) - 330}`)
  }
  for (const source of cases) {
    const expected = parseFloat(source)
    t.is(exactToNumber(parseExact(source)), expected === 0 ? 0 : expected, source)
    const finite = Number.isFinite(expected) ? expected : 1
    t.is(exactToNumber(exactFromNumber(finite)), finite, source)
  }
})

test('Fractions', (t) => {
  const op = (name: string, x: string, y: string) => exactToString(exactOps[name](parseExact(x), parseExact(y)))
  t.is(op('add', '1/3', '1/6'), '0.5')
  t.is(op('add', '1/3', '2/3'), '1')
  t.is(op('sub', '1/3', '1/2'), '-1/6')
  t.is(op('mul', '-2/3', '3/2'), '-1')
  t.is(op('div', '1/3', '-1/6'), '-2')
  t.is(op('mod', '7/2', '4/3'), '5/6')
  t.is(op('mod', '-7/2', '4/3'), '-5/6')
  t.is(op('exp', '-2/3', '-3'), '-3.375')
  t.is(op('exp', '2/3', '0'), '1')
  t.is(op('exp', '0', '0'), '1')
  // A denominator that is larger than any number that JavaScript holds exactly.
  t.is(op('add', '1/123456789012345678901234567890', '1/123456789012345678901234567890'), '1/61728394506172839450617283945')
  t.is(op('mul', '1/123456789012345678901234567890', '246913578024691357802469135780'), '2')
  t.is(compareExact(parseExact('1/3'), parseExact('0.3333')), 1)
  t.is(compareExact(parseExact('-1/3'), parseExact('0')), -1)
})

test('Rounding', (t) => {
  const round = (x: string) => Object.values(roundingOps).map((op) => Number(op(parseExact(x))))
  t.deepEqual(Object.keys(roundingOps), ['floor', 'ceil', 'round', 'trunc'])
  t.deepEqual(round('5/2'), [2, 3, 3, 2])
  t.deepEqual(round('-5/2'), [-3, -2, -3, -2])
  t.deepEqual(round('7/3'), [2, 3, 2, 2])
  t.deepEqual(round('-8/3'), [-3, -2, -3, -2])
  t.is(exactToFixed(parseExact('2/3'), 3), '0.667')
  t.is(exactToFixed(parseExact('-0.0005'), 3), '-0.001')
  t.is(exactToFixed(parseExact('-0.0004'), 3), '0.000')
  t.is(exactToFixed(parseExact('2.5'), 0), '3')
  t.is(exactToFixed(12n, 2), '12.00')
})

test('Errors', (t) => {
  const half = parseExact('0.5')
  for (const [name, x, y, message] of [
    ['div', half, 0n, 'Division by zero'],
    ['mod', 1n, 0n, 'Division by zero'],
    ['exp', 0n, -1n, 'Division by zero'],
    ['exp', 2n, half, '**: 0.5 is not a whole number: use Floats to get an inexact result'],
    ['exp', 2n, 10n ** 12n, 'Number too large'],
    ['bitwiseAnd', half, 1n, '&: 0.5 is not a whole number'],
    ['shiftLeft', 1n, -1n, '<<: -1 is less than 0'],
    ['shiftRight', 1n, half, '>>: 0.5 is not a whole number'],
    ['shiftLeft', 1n, 10n ** 12n, 'Number too large'],
  ] as [string, Exact, Exact, string][]) {
    t.throws(() => exactOps[name](x, y), {message})
  }
})
