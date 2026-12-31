// Tests of the trait Arith, and of complex numbers.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import test from 'ava'

import {run, testRuntimeError, testUrsaGroup as testGroup} from '../testutil.js'
import {
  ArkBooleanTraitType, ArkFloatTraitType, ArkNumberTraitType, ArkStringTraitType,
} from '../ark/data.js'
import {compile} from './compiler.js'

const Bool = ArkBooleanTraitType
const Float = ArkFloatTraitType
const Num = ArkNumberTraitType
const Str = ArkStringTraitType

const sum = 'let sum = fn<T: Arith>(l: List<T>, zero: T): T { var s = zero; for x in l.iter() { s := s + x }; s }; '
const mod5 = 'struct Mod5 { n: Num }; impl Eq for Mod5 { equals: fn(self, o) { self.n == o.n } }; impl Arith for Mod5 { neg: fn(self) { Mod5 {n = (5 - self.n) % 5} }; add: fn(self, o) { Mod5 {n = (self.n + o.n) % 5} }; sub: fn(self, o) { self + -o }; mul: fn(self, o) { Mod5 {n = self.n * o.n % 5} }; div: fn(self, o) { self * o * o * o } }; '

testGroup('Arith', [
  [`${sum}sum([1, 2], 1/2)`, '3.5', Num],
  [`${sum}sum([sqrt(4), 1], 0)`, 3, Float],
  ['let f = fn<T: Arith>(x: T, y: T): T { -(x - y) * x / y }; f(3, 1)', -6, Num],
  ['let f = fn<T: Arith>(x: T, y: T): Bool { x == y }; f(3, 1)', false, Bool],
  // The operators do not make a type a user-defined one.
  ['let f = fn(x, y) { x * y }; f(3, 2)', 6, Num],
  // User-defined types.
  [`${mod5}(Mod5 {n = 3} / Mod5 {n = 2} - Mod5 {n = 1}).n`, 3, Num],
  [`${mod5}${sum}sum([Mod5 {n = 3}, Mod5 {n = 4}], Mod5 {n = 0}).n`, 2, Num],
])

// `z' is exact, and `w' is not.
const z = 'let z = Complex {re = 1; im = 2}; '
const w = 'let w: Complex<Float> = Complex {re = 3; im = -4}; '

testGroup('Complex', [
  [`${z}(z + z).toString()`, '2 + 4i', Str],
  [`${z}(z - z * z).toString()`, '4 - 2i', Str],
  [`${z}(z / (z + z)).re`, '0.5', Num],
  [`${z}(-z).im`, -2, Num],
  [`${z}(+z).conj().im`, -2, Num],
  [`${z}z.norm()`, 5, Num],
  [`${z}z == z + z - z`, true, Bool],
  [`${z}z != z.conj()`, true, Bool],
  [`${w}w.abs()`, 5, Float],
  [`${w}w.arg()`, Math.atan2(-4, 3), Float],
  [`${w}(w * w).re`, -7, Float],
  // In generic code, and with other types of parts.
  [`${z}${sum}sum([z, z], z).im`, 6, Num],
  [`${mod5}(Complex {re = Mod5 {n = 2}; im = Mod5 {n = 4}} * Complex {re = Mod5 {n = 3}; im = Mod5 {n = 1}}).im.n`, 4, Num],
  // Impls in a program.
  [`${z}trait Show { show: fn(self): Str }; impl<T: Arith> Show for Complex<T> { show: fn(self) { "z" } }; z.show()`, 'z', Str],
  // A type of the program's own.
  ['struct Complex { x: Num }; Complex {x = 1}.x', 1, Num],
])

testGroup('Complex: toString', [
  ['Complex {re = 1/3; im = -1/3}.toString()', '1/3 - 1/3*1i', Str],
  ['Complex {re = 0.5; im = 2 ** 100}.toString()', '0.5 + 1267650600228229401496703205376i', Str],
  ['Complex {re = infinity; im = -infinity}.toString()', 'Infinity - Infinity*1i', Str],
  ['Complex {re = 1e-9.toFloat(); im = 1e30}.toString()', '1e-9 + 1e+30i', Str],
])

// The error is reported where the program divides.
testRuntimeError('Complex: division by zero', `${z}let f = fn(x: Complex<Num>): Complex<Num> { z / x }; f(z - z)`, `\
Line 1, col 79:
> 1 | let z = Complex {re = 1; im = 2}; let f = fn(x: Complex<Num>): Complex<Num> { z / x }; f(z - z)
                                                                                    ^~~~~

Division by zero

Traceback (most recent call last)
  line 1
    let z = Complex {re = 1; im = 2}; let f = fn(x: Complex<Num>): Complex<Num> { z / x }; f(z - z), at top level`)

test('Arith and Complex: type errors', (t) => {
  for (const [source, message] of [
    ['let f = fn(x: Arith): Num { 1 }', 'Trait Arith cannot be used as a type'],
    ['impl Arith for Num { neg: fn(self) { self } }', 'Type Num already implements Arith'],
    ['let f = fn<T: Arith>(x: T): T { x % x }', 'type parameter T has only the methods of Arith'],
    ['Complex {re = "a"; im = "b"}', 'Str does not implement Arith, the bound of T'],
    [`${z}z.abs()`, 'Num does not implement Float'],
    [`${z}${w}z + w`, 'Expecting Complex<Num> found Complex<Float>'],
    [`${z}z < z`, 'Invalid method `lt\''],
  ]) {
    const error = t.throws(() => compile(source))
    t.true(error.message.includes(message), error.message)
  }
})

test('Complex: printing', async (t) => {
  const {stdout} = await run(['eval', `${z}print(z, [z]); { struct Complex { re: Num; x: Num }; print(Complex {re = 1; x = 2}.x) }`], {})
  t.is(stdout, '1 + 2i [ 1 + 2i ]\n2')
})
