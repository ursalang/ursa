// Tests of special cases of mathematical functions. See also test/maths.ursa.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import test from 'ava'

import * as maths from './maths.js'

const special = [NaN, Infinity, -Infinity, 0, -0]

// JavaScript specifies the results of its own functions exactly for these numbers.
for (const name of ['exp', 'log', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh'] as const) {
  test(`Special cases of ${name}`, (t) => {
    const numbers = ['log', 'asin', 'acos'].includes(name) ? [...special, 1, -1] : special
    for (const x of numbers) {
      t.is(maths[name](x), Math[name](x), `${name}(${x})`)
    }
    for (const x of [2, -2]) {
      t.is(Number.isNaN(maths[name](x)), Number.isNaN(Math[name](x)), `${name}(${x})`)
    }
  })
}

test('Special cases of atan2', (t) => {
  for (const y of [...special, 1, -1]) {
    for (const x of Math.abs(y) === 1 ? special : [...special, 1, -1]) {
      t.is(maths.atan2(y, x), Math.atan2(y, x), `atan2(${y}, ${x})`)
    }
  }
})

test('Special cases of **', (t) => {
  for (const x of [...special, 1, -1, 2, -2, 0.5, -0.5]) {
    for (const y of [...special, 1, -1, 2, -2, 0.5, -0.5, 3, -3, 2 ** 53, 1e300]) {
      t.is(maths.power(x, y), x ** y, `${x} ** ${y}`)
    }
  }
})
