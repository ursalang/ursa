// Tests of the types of numbers.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import fs from 'fs'
import test from 'ava'
import tmp from 'tmp'

import {
  run, testRuntimeError, testUrsaGroup as testGroup, testUrsaRelaxedGroup as testRelaxedGroup,
} from '../testutil.js'
import {
  ArkBooleanTraitType, ArkFloatTraitType, ArkListTraitType, ArkMapTraitType, ArkNumberTraitType, ArkStringTraitType, type ArkStringVal,
} from '../ark/data.js'
import {ArkAnyType, type ArkType, ArkInstantiatedType} from '../ark/type.js'
import {arkToWasm} from '../ark/wasm/compiler.js'
import {runWasm} from '../ark/wasm/run.js'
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
  ['2.5.toFloat().toNum()', '2.5', Num],
  [`${x}x.toString() + x.toFixed(2)`, '22.00', Str],
])

testGroup('A literal has the type wanted', [
  ['let y: Float = 1; y', 1, Float],
  ['let y: Float = -(1 + 3) / 8; y', -0.5, Float],
  [`${x}1 / x`, 0.5, Float],
  [`${x}(1 + 2) * x`, 6, Float],
  [`${x}x * (1 / 4)`, 0.5, Float],
  ['sqrt(16)', 4, Float],
  ['var y: Float = 1; let f = fn(): Float { y := y / 2; y }; f()', 0.5, Float],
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
  [`${x}let m = {x: "a"}; m.set(0, "b"); [m.has(2), m.has(3), m.has(-0 * x)]`, [true, false, true], listOf(Bool)],
  [`${x}let m = {x: "a"}; var t: Float = 0; for k in m.keys() { t := t + k }; t`, 2, Float],
])

testRelaxedGroup('Num and Float: values whose type is not known', [
  // A Num and a Float are not equal.
  ['let f = fn(a: Any, b: Any): Bool { a == b }; [f(1, 1), f(1, 1.toFloat()), f(1.toFloat(), 1.toFloat())]', [true, false, true], listOf(Bool)],
  ['let f = fn(a: Any): Any { a * a }; [f(3), f(1.5.toFloat())]', [9, 2.25], listOf(ArkAnyType)],
  [`${x}let m: Map<Any, Str> = {}; m.set(2, "a"); m.set(x, "b"); [m.get(2).unwrapOr(""), m.get(x).unwrapOr("")]`, ['a', 'b'], listOf(Str)],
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
    // This operator is for types with a limited number of bits.
    ['34 >>> 4', /Invalid method `shiftRightLogical'/],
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

// Test all the operators on whole numbers around the limits of each way in which
// Nums are stored, against JavaScript's BigInts.
test('Num: whole numbers of all sizes', async (t) => {
  const limits = [0n, 2n ** 30n, 2n ** 31n, 2n ** 62n, 2n ** 63n, 2n ** 64n, 2n ** 100n]
  const vals = [...new Set(limits.flatMap((n) => [n, -n]).flatMap((n) => [-4n, -3n, -2n, -1n, 0n, 1n, 2n].map((d) => n + d)))]
  const operators: [string, string, (x: bigint, y: bigint) => unknown][] = [
    ['+', 'Num', (x, y) => x + y],
    ['-', 'Num', (x, y) => x - y],
    ['*', 'Num', (x, y) => x * y],
    ['&', 'Num', (x, y) => x & y],
    ['|', 'Num', (x, y) => x | y],
    ['^', 'Num', (x, y) => x ^ y],
    ['==', 'Bool', (x, y) => x === y],
    ['!=', 'Bool', (x, y) => x !== y],
    ['<', 'Bool', (x, y) => x < y],
    ['<=', 'Bool', (x, y) => x <= y],
    ['>', 'Bool', (x, y) => x > y],
    ['>=', 'Bool', (x, y) => x >= y],
  ]
  const program = (body: string) => `
    let vals: List<Num> = [${vals.join(', ')}]
    let res: List<Str> = []
    let show = fn(b: Bool): Str { if b { "true" } else { "false" } }
    for x in vals.iter() {
        for y in vals.iter() { ${body} }
    }
    res.join(" ")`
  const results = async (body: string) => ((await runWasm(arkToWasm(compile(program(body))))) as ArkStringVal).val.split(' ')
  const pairs = vals.flatMap((x) => vals.map((y) => [x, y]))
  const check = async (name: string, body: string, expected: string[]) => {
    const found = await results(body)
    t.is(found.length, expected.length, name)
    const wrong = found.findIndex((val, i) => val !== expected[i])
    t.is(wrong, -1, `${pairs[wrong]} ${name}: found ${found[wrong]}, not ${expected[wrong]}`)
  }
  await Promise.all([
    ...operators.map(async ([name, type, fn]) => check(
      name,
      `res.push(${type === 'Num' ? `(x ${name} y).toString()` : `show(x ${name} y)`})`,
      pairs.map(([x, y]) => String(fn(x, y))),
    )),
    // Division, whose result may not be whole.
    check('/', 'res.push(if y == 0 { "none" } else { let q = x / y; if q.isWhole() { q.toString() } else { "none" } })', (pairs.map(([x, y]) => (y !== 0n && x % y === 0n ? String(x / y) : 'none'))
    )),
    check('%', 'res.push(if y == 0 { "none" } else { (x % y).toString() })', pairs.map(([x, y]) => (y === 0n ? 'none' : String(x % y)))),
    check('<<', 'let n = y & 127; res.push((x << n).toString())', pairs.map(([x, y]) => String(x << (y & 127n)))),
    check('>>', 'let n = y & 127; res.push((x >> n).toString())', pairs.map(([x, y]) => String(x >> (y & 127n)))),
    check('unary', 'res.push([-x, ~x, x.floor(), x.toFloat().toNum()].join(","))', pairs.map(([x]) => (
      [-x, ~x, x, BigInt(Number(x))].join(',')
    ))),
  ])
})

testGroup('Num: fractions', [
  ['1 / 3', '1/3', Num],
  ['1 / 3 + 1 / 6', '0.5', Num],
  ['0.1 + 0.2 == 0.3', true, Bool],
  ['[1 / 3 < 0.3, 1 / 3 >= 0.3, 1 / 3 != 2 / 6]', [false, true, false], listOf(Bool)],
  ['1 / 3 * 3', 1, Num],
  ['(2 / 3) ** -2', '2.25', Num],
  ['2 ** 100', '1267650600228229401496703205376', Num],
  ['-(1 / 3)', '-1/3', Num],
  ['+(1 / 3)', '1/3', Num],
  ['~(2 ** 70)', '-1180591620717411303425', Num],
  ['(1 / 3).toFloat()', 1 / 3, Float],
  ['(2 ** 70).toFloat()', 2 ** 70, Float],
  ['(1 / 3).toString() + (2 / 3).toFixed(3) + (2 ** 40).toFixed(1)', '1/30.6671099511627776.0', Str],
  ['[(2 ** 70).isWhole(), (1 / 3).isWhole()]', [true, false], listOf(Bool)],
  ['[(2 ** 70 + 0.5).floor(), (-7 / 2).round()]', ['1180591620717411303424', -4], listOf(Num)],
  ['1e300.toFloat().toNum() == 1e300', false, Bool],
])

testGroup('Num: literals', [
  ['[0xff, 0xFF, 0b101, 1e3, 2.5e-1, 1.5e+2]', [255, 255, 5, 1000, '0.25', 150], listOf(Num)],
  ['12345678901234567890123', '12345678901234567890123', Num],
  ['let f = fn(): Num { 12345678901234567890123 }; f() - f()', 0, Num],
  ['let y: Float = 1e-9; y', 1e-9, Float],
  ['let y: Float = 0x10; y', 16, Float],
])

testGroup('Num: in lists and maps', [
  ['[3, 1 / 2, 2 ** 80, -5, 2 ** 40].sorted()', [-5, '0.5', 3, 2 ** 40, '1208925819614629174706176'], listOf(Num)],
  ['[1 / 3, 2 ** 70, 1].join(" ")', '1/3 1180591620717411303424 1', Str],
  ['[1, 2, 3, 4].slice(2.5, 2 ** 70)', [3, 4], listOf(Num)],
  ['[1, 2, 3, 4].slice(-(2 ** 70), -1.5)', [1, 2, 3], listOf(Num)],
  [
    'let m = {1: "a", 1 / 3: "b", 2 ** 40: "c", 2 ** 70: "d"}; [m.get(1).unwrapOr(""), m.get(2 / 6).unwrapOr(""), m.get(2 ** 39 * 2).unwrapOr(""), m.get(2 ** 69 * 2).unwrapOr(""), m.get(2).unwrapOr("")]',
    ['a', 'b', 'c', 'd', ''],
    listOf(Str),
  ],
  ['let m = {1: "a", 1 / 3: "b", 2 ** 40: "c", 2 ** 70: "d"}; let ks: List<Num> = []; for k in m.keys() { ks.push(k) }; ks', [1, '1/3', 2 ** 40, '1180591620717411303424'], listOf(Num)],
  ['{1 / 3: 2 ** 70}', new Map([['1/3', '1180591620717411303424']]), new ArkInstantiatedType(ArkMapTraitType, [Num, Num])],
])

testRelaxedGroup('Num: values whose type is not known', [
  ['let f = fn(a: Any, b: Any): Bool { a == b }; [f(1 / 3, 2 / 6), f(2 ** 70, 2 ** 70), f(1, 2 ** 70), f(1 / 3, true), f(0, false)]', [true, true, false, false, false], listOf(Bool)],
  ['let f = fn(a: Any): Any { -a }; [f(1 / 3), f(2 ** 40)]', ['-1/3', -(2 ** 40)], listOf(ArkAnyType)],
  // Whole numbers that JavaScript can represent are passed to it, and come back as
  // Floats. BigInts come back as Nums.
  ['use js.Math; Math.max(3, 2 ** 60)', 2 ** 60, ArkAnyType],
  ['use js.BigInt; [BigInt(3) * 2, BigInt("1180591620717411303424") + 1]', [6, '1180591620717411303425'], listOf(ArkAnyType)],
  ['use js.structuredClone; structuredClone(3).isNan()', false, ArkAnyType],
  [
    'use jslib.vm; let m = vm.runInThisContext("new Map([[1n, 2n], [2n ** 70n, 3n]])"); [m.get(1).unwrapOr(0), m.get(2 ** 70).unwrapOr(0)]',
    [2, 3],
    listOf(ArkAnyType),
  ],
  // A literal has the type of the other operand.
  ['use js.Math; let x = Math.max(2, 3); [x + 1, 1 + x, x * -2, -2 * x, x ** 0.5]', [4, 4, -6, -6, Math.sqrt(3)], listOf(ArkAnyType)],
  ['use js.Math; let x = Math.max(2, 3); [x == 3, 3 == x, x != 3, x < 4, 4 < x]', [true, true, false, true, false], listOf(ArkAnyType)],
  ['let f = fn(x: Any): Any { [x + 1, 1 - x, x == 2] }; f(2)', [3, -1, true], ArkAnyType],
])

test('Num: printing', async (t) => {
  const tempFile = tmp.fileSync({postfix: '.ursa'})
  t.teardown(() => tempFile.removeCallback())
  fs.writeFileSync(tempFile.name, 'print(1 / 3, 2 ** 70, 0.5, 3, [1 / 3, 2 ** 70], {1 / 3: 0.5})')
  const {stdout} = await run(['run', tempFile.name], {})
  t.is(stdout, '1/3 1180591620717411303424 0.5 3 [ 1/3, 1180591620717411303424 ] Map(1) { 1/3 => 0.5 }')
})

for (const [source, message] of [
  ['1 / 0', 'Division by zero'],
  ['2 ** 40 % 0', 'Division by zero'],
  ['2 ** 0.5', '**: 0.5 is not a whole number: use Floats to get an inexact result'],
  ['6 & 1.5', '&: 1.5 is not a whole number'],
  ['1 << -1', '<<: -1 is less than 0'],
  ['~0.5', '~: 0.5 is not a whole number'],
  ['[1, 2].get(1 / 2)', 'get: no element at index 0.5'],
  ['[1, 2].get(2 ** 70)', 'get: no element at index 1180591620717411303424'],
  ['1.toFixed(0.5)', 'toFixed: 0.5 is not a whole number from 0 to 100'],
  ['"a".padStart(2 ** 70)', 'padStart: 1180591620717411303424 is not a possible width'],
  ['bytes([0.5])', 'bytes: 0.5 is not a whole number from 0 to 255'],
  ...[['1 / 3', '1/3'], ['2 ** 53 + 1', '9007199254740993'], ['10 ** 400', `1${'0'.repeat(400)}`]].map(([num, shown]) => [
    `use js.structuredClone; structuredClone(${num})`,
    `JavaScript cannot represent ${shown} exactly: use \`toFloat' or \`toString'`,
  ]),
]) {
  test(`Num: error: ${source}`, async (t) => {
    const exp = compile(source, undefined, undefined, {relaxed: true})
    const error = await t.throwsAsync(runWasm(arkToWasm(exp)))
    t.is(error.message.split('\n\n').slice(1).join('\n\n'), message)
  })
}
