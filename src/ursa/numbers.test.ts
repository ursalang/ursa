// Tests of the types of numbers.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import test from 'ava'

import {testRuntimeError, testUrsaGroup as testGroup, testUrsaRelaxedGroup as testRelaxedGroup} from '../testutil.js'
import {
  ArkBooleanTraitType, ArkFloatTraitType, ArkListTraitType, ArkMapTraitType, ArkNumberTraitType, ArkStringTraitType,
} from '../ark/data.js'
import {ArkAnyType, type ArkType, ArkInstantiatedType} from '../ark/type.js'
import {compile} from './compiler.js'

const Bool = ArkBooleanTraitType
const Float = ArkFloatTraitType
const Num = ArkNumberTraitType
const Str = ArkStringTraitType
const listOf = (ty: ArkType) => new ArkInstantiatedType(ArkListTraitType, [ty])

// The variables are Floats: `x' is 2, and `nan' a NaN.
const x = 'let x = 2.toFloat(); '
const nan = 'let nan = infinity - infinity; '

testGroup('Float: arithmetic', [
  [`${x}x + x`, 4, Float],
  [`${x}x - x * x`, -2, Float],
  [`${x}x / (x + x)`, 0.5, Float],
  [`${x}(x + x + x) % (x + x)`, 2, Float],
  [`${x}x ** x`, 4, Float],
  [`${x}x ** -0.5`, Math.SQRT1_2, Float],
  [`${x}-x`, -2, Float],
  [`${x}+x`, 2, Float],
  [`${x}x / 0`, Infinity, Float],
  [`${x}0 / (x / 0)`, 0, Float],
  [`${nan}nan`, NaN, Float],
])

testGroup('Float: comparison', [
  [`${x}[x < x, x <= x, x > x, x >= x, x == x, x != x]`, [false, true, false, true, true, false], listOf(Bool)],
  [`${x}[x < 3, x <= 1, x > 1, x >= 3, x == 3, x != 3]`, [true, false, true, false, false, true], listOf(Bool)],
  [`${x}[3 < x, 1 <= x, 1 > x, 3 >= x, 2 == x, 2 != x]`, [false, true, false, true, true, false], listOf(Bool)],
  ['infinity == infinity', true, Bool],
  [`${nan}[nan.isNan(), infinity.isNan(), pi.isNan()]`, [true, false, false], listOf(Bool)],
  [`${nan}[nan.isFinite(), (-infinity).isFinite(), pi.isFinite()]`, [false, false, true], listOf(Bool)],
])

testGroup('Num and Float: rounding', [
  ['[2.5.floor(), (-2.5).floor(), 2.5.ceil(), (-2.5).ceil()]', [2, -3, 3, -2], listOf(Num)],
  ['[2.5.round(), (-2.5).round(), 2.4.round(), (-2.6).round(), 3.round()]', [3, -3, 2, -3, 3], listOf(Num)],
  ['[2.5.trunc(), (-2.5).trunc()]', [2, -2], listOf(Num)],
  ['let y = 2.5.toFloat(); [y.floor(), y.ceil(), y.round(), (-y).round(), (-y).trunc()]', [2, 3, 3, -3, -2], listOf(Float)],
  // The closest number to 0.5 that is less than it.
  ['let y = 0.49999999999999994.toFloat(); y.round()', 0, Float],
  ['[2.isWhole(), 2.5.isWhole()]', [true, false], listOf(Bool)],
])

testGroup('Num and Float: conversions', [
  ['2.5.toFloat()', 2.5, Float],
  ['2.5.toFloat().toNum()', 2.5, Num],
  [`${x}x.toString() + x.toFixed(2)`, '22.00', Str],
])

testGroup('A literal has the type wanted', [
  ['let y: Float = 1; y', 1, Float],
  ['let y: Float = -(1 + 3) / 8; y', -0.5, Float],
  [`${x}1 / x`, 0.5, Float],
  [`${x}(1 + 2) * x`, 6, Float],
  [`${x}x * (1 / 4)`, 0.5, Float],
  ['sqrt(16)', 4, Float],
  ['sqrt({ 16 })', 4, Float],
  ['var y: Float = 0; y := 2; y := y + 1; y', 3, Float],
  ['let l: List<Float> = [1, 2]; l', [1, 2], listOf(Float)],
  [`${x}[1, x, 3]`, [1, 2, 3], listOf(Float)],
  [`${x}let m = {x: 1, 3: x}; m`, new Map([[2, 1], [3, 2]]), new ArkInstantiatedType(ArkMapTraitType, [Float, Float])],
  [`${x}if x > 1 { 1 } else { x }`, 1, Float],
  [`${x}if x > 2 { x } else { 3 }`, 3, Float],
  [`${x}match Option.Some {value = x} { Some { value } => 1; None => x }`, 1, Float],
  ['let o: Option<Float> = Some {value = 1}; o.unwrapOr(0)', 1, Float],
  ['struct P { a: Float; b: Float = 3 }; let p = P {a = 1}; p.a + p.b', 4, Float],
  ['let f = fn(n: Float): Float { if n < 1 { return 1 }; n * f(n - 1) }; f(5)', 120, Float],
  ['let f = fn<T>(a: T, b: T): T { b }; f(pi, 1)', 1, Float],
  ['let f = fn<T: Float>(a: T): T { a }; f(1)', 1, Float],
])

testGroup('The type of a number is inferred from its uses', [
  ['let f = fn(y) { y * 2 + sqrt(y) }; f(4)', 10, Float],
  ['let f = fn(y) { 2 * y + sqrt(y) }; f(4)', 10, Float],
  ['let f = fn(y) { let z = y * 2; z + sqrt(y) }; f(4)', 10, Float],
  ['let f = fn(y) { y.isNan() }; f(4)', false, Bool],
  // Otherwise, it is a Num.
  ['let f = fn(y, z) { y * z - y }; f(4, 2)', 4, Num],
  ['let f = fn(y) { 1 + y }; f(4)', 5, Num],
  ['let f = fn(y) { 1 - y }; f(4)', -3, Num],
  ['let f = fn(y) { y.toString() }; f(4)', '4', Str],
  ['let f = fn(y) { 1 == y }; f(4)', false, Bool],
])

testGroup('Lists and maps of Floats', [
  [`${x}let l = [x]; l.push(1); l.set(0, 3); l.push(x); l.sorted()`, [1, 2, 3], listOf(Float)],
  [`${x}let m = {x: "a"}; [m.has(2), m.has(3), m.set(0, "b").has(-0 * x)]`, [true, false, true], listOf(Bool)],
  [`${x}let m = {x: "a"}; var t: Float = 0; for k in m.keys() { t := t + k }; t`, 2, Float],
])

testRelaxedGroup('Num and Float: values whose type is not known', [
  // A Num and a Float are not equal.
  ['let f = fn(a: Any, b: Any): Bool { a == b }; [f(1, 1), f(1, 1.toFloat()), f(1.toFloat(), 1.toFloat())]', [true, false, true], listOf(Bool)],
  ['let f = fn(a: Any): Any { a * a }; [f(3), f(1.5.toFloat())]', [9, 2.25], listOf(ArkAnyType)],
  [`${x}let m: Map<Any, Str> = {}; m.set(2, "a").set(x, "b"); [m.get(2).unwrapOr(""), m.get(x).unwrapOr("")]`, ['a', 'b'], listOf(Str)],
  ['let f = fn(a: Any): Any { a.toFloat() }; f(3)', 3, ArkAnyType],
  // A Float can be passed to JavaScript, in a list or map too.
  [`${x}use js.structuredClone; structuredClone({x: [x]})`, new Map([[2, [2]]]), ArkAnyType],
  ['let l = [sqrt, cos]; l.get(0)(9) + l.get(1)(0)', 4, ArkAnyType],
  // A value from the program is the same when JavaScript returns it.
  [`${x}toNullable(fromNullable(x))`, 2, ArkAnyType],
])

test('A Num and a Float cannot be mixed', (t) => {
  for (const [source, message] of [
    ['let n = 1; n + pi', /Expecting Num found Float/],
    ['let n = 1; pi + n', /Expecting Float found Num/],
    ['let n = 4; sqrt(n)', /Expecting Float found Num/],
    ['let n = 1; [n, pi]', /List elements have different types/],
    ['let y: Num = pi; y', /Expecting Num found Float/],
    ['pi & 1', /Invalid method `bitwiseAnd'/],
    ['[1].get(pi)', /Expecting Num found Float/],
  ] as const) {
    t.throws(() => compile(source), {message}, source)
  }
})

for (const comparison of ['nan == nan', 'nan < 1', '1 >= nan', '[nan].get(0) != 1']) {
  testRuntimeError(`Comparing a NaN: ${comparison}`, `${nan}\n${comparison}`, `Line 2, col 1:
  1 | ${nan}
> 2 | ${comparison}
      ^${'~'.repeat(comparison.length - 1)}

A NaN cannot be compared: use \`isNan' to test for one`)
}

testRuntimeError('Comparing NaNs whose type is not known', `let f = fn(a: Any): Any { a == a }
f(infinity - infinity)`, `Line 1, col 27:
> 1 | let f = fn(a: Any): Any { a == a }
                                ^~~~~~
  2 | f(infinity - infinity)

A NaN cannot be compared: use \`isNan' to test for one

Traceback (most recent call last)
  line 2
    f(infinity - infinity), at top level`)

testRuntimeError('Converting an infinity to Num', 'infinity.toNum()', `Line 1, col 1:
> 1 | infinity.toNum()
      ^~~~~~~~~~~~~~~~

toNum: only a finite Float can be converted to a Num`)
