// Tests of the trait Arith, and of complex numbers.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import test from 'ava'

import {run, testRuntimeError, testUrsaGroup as testGroup} from '../testutil.js'
import {
  ArkBooleanTraitType, ArkFloatTraitType, ArkNumberTraitType, ArkStringTraitType, intTypes,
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

// The result is shown as a string, whose form does not depend on the type of
// the parts, so check that too.
const show = (exp: string, expected: string): [string, unknown, typeof Str] => [`(${exp}).toString()`, expected, Str]

testGroup('Imaginary literals', [
  ['3i.im', 3, Num],
  ['1.5e1i.im', 15, Num],
  ['{ let w: Complex<Float> = 3i; w }.im', 3, Float],
  show('3 + 4i', '3 + 4i'),
  show('-2i', '0 - 2i'),
  show('1i * 1i', '-1 + 0i'),
  show('1 / 2 + 2 * 3i - 4 / 2i', '0.5 + 8i'),
  show('{ let a = 1; 3 } + 2i', '3 + 2i'),
  show('{ let a = 1; 3 } / 2 + 2i', '1.5 + 2i'),
  ['3 == 3 + 0i', true, Bool],
  ['3 + 0i == 3', true, Bool],
  // Literals take their type from the other operand.
  [`${w}(2 * w).im`, -8, Float],
  [`${w}(w / 2).im`, -2, Float],
  [`${w}(1 / 3 + 2i + w).re`, 3 + (1 / 3), Float],
  [`${w}((1 + 2i) * w).re`, 11, Float],
  [`${w}w == 3 - 4i`, true, Bool],
  [`${w}3 - 4i == w`, true, Bool],
  ['(1i * Complex {re = sqrt(1); im = 0}).im', 1, Float],
  // From their context.
  ['let f = fn(z: Complex<Float>): Float { z.re }; f(2) + f(3 + 1i)', 5, Float],
  ['let f = fn(): Complex<Num> { 1 }; f().re', 1, Num],
  ['let z: Complex<Num> = 1; let f = fn(): Complex<Num> { z + 1 }; f().re', 2, Num],
  ['struct S { z: Complex<Float> = 1 }; S {}.z.re + S {z = 2i}.z.im', 3, Float],
  ['let f = fn<T: Float>(z: Complex<T>): Complex<T> { z + 1 }; f(2i).re', 1, Float],
  // In lists.
  ['[1, 2i].get(0).re', 1, Num],
  [`${w}[2i, w, 1].get(0).im`, 2, Float],
  ['let l: List<Complex<Float>> = [1, 2i]; l.get(0).re', 1, Float],
])

testGroup('Complex: toString', [
  ['Complex {re = 1/3; im = -1/3}.toString()', '1/3 - 1/3*1i', Str],
  ['Complex {re = 0.5; im = 2 ** 100}.toString()', '0.5 + 1267650600228229401496703205376i', Str],
  ['Complex {re = infinity; im = -infinity}.toString()', 'Infinity - Infinity*1i', Str],
  ['Complex {re = 1e-9.toFloat(); im = 1e30}.toString()', '1e-9 + 1e+30i', Str],
])

// The parts may be sized numbers.
const i = 'let i: Complex<Int32> = 3 + 4i; '
testGroup('Complex: sized numbers', [
  [`${i}(i * i).im`, 24, intTypes.Int32],
  [`${i}(2 * i + 1).re`, 7, intTypes.Int32],
  [`${i}[1, i, 2i].get(2).im`, 2, intTypes.Int32],
  [`${i}i == 3 + 4i`, true, ArkBooleanTraitType],
  ['let u: Complex<UInt64> = 2 ** 64 - 1 + 0i; u.toString()', '18446744073709551615 + 0i', Str],
  ['let z: Complex<Float32> = 0.1 + 1i; (1 - z).toString()', '0.9 - 1i', Str],
  ['let sq = fn<T: Arith>(x: T): T { x * x }; let x: Int8 = 5; sq(x)', 25, intTypes.Int8],
])

test('Complex: sized numbers that do not fit', (t) => {
  for (const [source, message] of [
    ['let z: Complex<Int8> = 300 + 4i', '300 does not fit in Int8'],
    ['let z: Complex<Int8> = 1.5i', '1.5 is not a whole number'],
    [`${i}i + Complex {re = i.re.toNum(); im = 1}`, 'should be Int32, but is Num'],
    [`${i}i.abs()`, 'Int32 does not implement Float'],
  ]) {
    const error = t.throws(() => compile(source))
    t.true(error.message.includes(message), error.message)
  }
})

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
    ['let x = 1; x + 2i', 'Expecting Num found Complex<Num>'],
    ['let f = fn<T: Arith>(z: Complex<T>): Complex<T> { z + 1 }', 'Expecting Complex<T> found Num'],
    ['struct Complex { x: Num }; 2i', 'An imaginary number cannot be used here: Complex is hidden'],
    ['4in', 'Expected'],
  ]) {
    const error = t.throws(() => compile(source))
    t.true(error.message.includes(message), error.message)
  }
})

test('Complex: printing', async (t) => {
  const {stdout} = await run(['eval', `${z}print(z, [z]); { struct Complex { re: Num; x: Num }; print(Complex {re = 1; x = 2}.x) }`], {})
  t.is(stdout, '1 + 2i [ 1 + 2i ]\n2')
})
